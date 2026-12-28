import { beforeEach, describe, expect, it, vi } from "vitest";
import { handler } from "./transfers";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), insert: vi.fn(), legs: vi.fn(), update: vi.fn(), transfer: vi.fn(), closed: vi.fn(),
}));
vi.mock("./lib/db", () => ({
  getPrisma: async () => ({
    userBusinessRole: { findFirst: async () => ({ role: "OWNER" }) },
    account: { findFirst: async () => ({ id: "existing" }) },
    transfer: { findFirst: async () => ({ id: "t", from_account_id: "A", to_account_id: "B" }) },
    entry: { findMany: mocks.legs },
    $transaction: (run: (tx: unknown) => Promise<void>) => run({
      transfer: { create: mocks.create, updateMany: mocks.transfer }, entry: { create: mocks.insert, updateMany: mocks.update },
    }),
  }),
}));
vi.mock("./lib/activityLog", () => ({ logActivity: vi.fn() }));
vi.mock("./lib/authz", () => ({ authorizeWrite: async () => ({ allowed: true }) }));
vi.mock("./lib/closedPeriods", () => ({ assertNotClosedPeriod: mocks.closed }));

const legs = [
  { id: "1", account_id: "A", amount_cents: -1250n, date: new Date("2026-01-01") },
  { id: "2", account_id: "B", amount_cents: 1250n, date: new Date("2026-01-01") },
];

function edit(accountId: string, body: object) {
  return handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "owner" } } },
      http: { method: "PUT", path: "/transfers/t" } },
    pathParameters: { accountId, businessId: "biz", transferId: "t" },
    body: JSON.stringify(body),
  });
}

describe("transfer updates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.legs.mockResolvedValue(legs);
    mocks.update.mockResolvedValue({ count: 1 });
    mocks.closed.mockResolvedValue({ ok: true });
  });

  it.each([["A", -1500], ["B", 1500]] as const)("preserves both accounts from %s", async (id, amount) => {
    expect((await edit(id, { amount_cents: amount })).statusCode).toBe(200);
    expect(mocks.update.mock.calls.map(([{ data }]) => [data.account_id, data.amount_cents]))
      .toEqual([["A", -1500n], ["B", 1500n]]);
  });

  it.each(["bankMatches", "matchGroupEntries"])("blocks a match on the other side via %s", async key => {
    mocks.legs.mockResolvedValueOnce([legs[0], { ...legs[1], [key]: [{ id: "match" }] }]);
    expect((await edit("A", { amount_cents: "-90" })).statusCode).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("fails the transaction if one leg changed before the write", async () => {
    mocks.update.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    expect((await edit("A", { memo: "changed" })).statusCode).toBe(409);
    expect(mocks.update.mock.calls[1][0].where.bankMatches).toEqual({ none: { voided_at: null } });
  });

  it("rejects impossible dates", async () => {
    expect((await edit("B", { date: "2026-02-29" })).statusCode).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each(["DELETE", "POST"])("checks both dates on %s", async method => {
    mocks.legs.mockResolvedValueOnce([legs[0], { ...legs[1], date: new Date("2026-02-01") }]);
    mocks.closed.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, response: { statusCode: 409 } });
    const response = await handler({
      requestContext: { authorizer: { jwt: { claims: { sub: "owner" } } },
        http: { method, path: method === "DELETE" ? "/transfers/t" : "/transfers/t/restore" } },
      pathParameters: { accountId: "A", businessId: "biz", transferId: "t" },
      body: "{}",
    });
    expect(response.statusCode).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("keeps a receiving-side memo edit balanced without an amount", async () => {
    expect((await edit("B", { memo: "Reference" })).statusCode).toBe(200);
    expect(mocks.transfer.mock.calls[0][0].data).toMatchObject({ from_account_id: "A", to_account_id: "B" });
    expect(mocks.update.mock.calls.map(([{ data }]) => data.amount_cents)).toEqual([-1250n, 1250n]);
  });

  it("rejects same-account and malformed updates before any writes", async () => {
    expect((await edit("B", { to_account_id: "B" })).statusCode).toBe(400);
    expect((await edit("A", { amount_cents: "1.5" })).statusCode).toBe(400);
    mocks.legs.mockResolvedValueOnce([legs[0], { ...legs[1], amount_cents: 5n }]);
    expect((await edit("A", {})).statusCode).toBe(409);
    expect(mocks.transfer).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("checks the original period even when the new date is open", async () => {
    mocks.closed.mockImplementation(async ({ dateInput }) => dateInput === "2026-01-01"
      ? { ok: false, response: { statusCode: 409 } } : { ok: true });
    expect((await edit("B", { date: "2026-04-01" })).statusCode).toBe(409);
    expect(mocks.transfer).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

it("replaying a transfer cannot write two additional legs", async () => {
  mocks.closed.mockResolvedValue({ok:true});
  const keys = new Set<string>();
  mocks.create.mockImplementation(async ({data}) => {
    if (keys.has(data.id)) throw {code:"P2002"};
    keys.add(data.id);
    return {id:data.id};
  });
  mocks.insert.mockImplementation(async ({data}) => ({id:data.id}));
  const submit = () => handler({
    requestContext:{authorizer:{jwt:{claims:{sub:"owner"}}},http:{method:"POST",path:"/transfers"}},
    pathParameters:{businessId:"biz",accountId:"A"},
    body:JSON.stringify({operation_id:"4a86e483-12e7-4678-b120-2b8ef5b7a409",date:"2026-04-02",to_account_id:"B",amount_cents:-1200}),
  });
  expect((await submit()).statusCode).toBe(200);
  expect((await submit()).statusCode).toBe(409);
  expect(mocks.insert).toHaveBeenCalledTimes(2);
  expect(mocks.insert.mock.calls.map(([args]) => args.data.amount_cents)).toEqual([-1200n,1200n]);
});
