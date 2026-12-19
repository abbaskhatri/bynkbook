import { beforeEach, expect, it, vi } from "vitest";
import { handler, incrementCheckNumber } from "./checks";
import { parseDateOnlyToUtcDate } from "./lib/dateOnly";

const db = vi.hoisted(() => ({
  userBusinessRole: { findFirst: vi.fn() },
  businessRolePolicy: { findFirst: vi.fn() },
  checkPrintSetting: { findMany: vi.fn() },
  checkPayment: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("./lib/db", () => ({ getPrisma: async () => db }));
vi.mock("./lib/activityLog", () => ({ logActivity: vi.fn() }));
vi.mock("./lib/authz", async importOriginal => ({ ...await importOriginal<typeof import("./lib/authz")>(), authorizeWrite: async () => ({ allowed: true }) }));
vi.mock("./lib/closedPeriods", () => ({ assertNotClosedPeriod: async () => ({ ok: true }) }));

const businessId = "11111111-1111-4111-8111-111111111111";
const checkId = "22222222-2222-4222-8222-222222222222";
const draft = { id: checkId, status: "DRAFT", entry_id: null, account_id: "a" };
function submit(action: string) {
  return handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "POST", path: `/v1/businesses/${businessId}/checks/${checkId}/${action}` } },
    pathParameters: { businessId, checkId },
    body: JSON.stringify({ reason: "Spoiled" }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  db.userBusinessRole.findFirst.mockResolvedValue({ role: "OWNER" });
  db.checkPayment.findFirst.mockResolvedValue(draft);
  db.$transaction.mockImplementation(run => run(db));
});
it("does not void a draft confirmed in another tab", async () => {
  db.checkPayment.findFirst.mockResolvedValueOnce(draft).mockResolvedValueOnce({ ...draft, status: "PRINTED", entry_id: "e" });
  expect((await submit("void")).statusCode).toBe(409);
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});
it("checks again for clearance during void", async () => {
  const printed = { ...draft, status: "PRINTED", entry_id: "e", entry: { bankMatches: [], matchGroupEntries: [] } };
  db.checkPayment.findFirst.mockResolvedValueOnce(printed).mockResolvedValueOnce({ ...printed, entry: { bankMatches: [{}] } });
  expect((await submit("void")).statusCode).toBe(409);
  expect(db.checkPayment.update).not.toHaveBeenCalled();
});
it.each(["P2034", "P2025"])("reports a concurrent print conflict %s", async code => {
  db.$transaction.mockRejectedValueOnce({ code });
  expect((await submit("confirm-print")).statusCode).toBe(409);
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
});
it("blocks read-only roles", async () => {
  db.userBusinessRole.findFirst.mockResolvedValueOnce({ role: "VIEWER" });
  expect((await submit("confirm-print")).statusCode).toBe(403);
  expect(db.$transaction).not.toHaveBeenCalled();
});
it("rejects impossible calendar dates and overlong next numbers", () => {
  expect(parseDateOnlyToUtcDate("2026-02-29")).toBeNull();
  expect(parseDateOnlyToUtcDate("2024-02-29")?.getUTCDate()).toBe(29);
  expect(incrementCheckNumber("999999999999999999")).toBeNull();
});

it.each(["NONE", "VIEW", "FULL"])("respects %s ledger access for checks", async ledger => {
  db.businessRolePolicy.findFirst.mockResolvedValue({ policy_json: { ledger } });
  db.checkPayment.findMany.mockResolvedValue([]);
  db.checkPrintSetting.findMany.mockResolvedValue([]);
  const result = await handler({
    requestContext: { authorizer: { jwt: { claims: { sub: "user" } } },
      http: { method: "GET", path: `/v1/businesses/${businessId}/checks` } },
    pathParameters: { businessId },
  });
  if (ledger === "NONE") {
    expect(result.statusCode).toBe(403);
    expect(db.checkPayment.findMany).not.toHaveBeenCalled();
    expect(db.checkPrintSetting.findMany).not.toHaveBeenCalled();
  } else {
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).can_write).toBe(ledger === "FULL");
  }
});
