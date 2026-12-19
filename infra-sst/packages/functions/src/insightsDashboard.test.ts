import { beforeEach, expect, it, vi } from "vitest";
import { handler } from "./insightsDashboard";

const mocks = vi.hoisted(() => ({ aggregate: vi.fn(), groupBy: vi.fn(), allowed: vi.fn() }));
vi.mock("./lib/authz", () => ({ canReadFeatures: mocks.allowed }));
vi.mock("./lib/db", () => ({ getPrisma: async () => ({
  userBusinessRole: { findFirst: async () => ({ role: "OWNER" }) },
  entry: { aggregate: mocks.aggregate, groupBy: mocks.groupBy },
}) }));
const run = (from: string, to: string) => handler({
  requestContext: { authorizer: { jwt: { claims: { sub: "user" } } } },
  pathParameters: { businessId: "test" }, queryStringParameters: { from, to },
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.allowed.mockResolvedValue(true);
  mocks.groupBy.mockResolvedValue([]);
});
it("compares a single day to one day and reports increased spending as positive", async () => {
  for (const amount of [200n, 100n, -150n, -100n]) mocks.aggregate.mockResolvedValueOnce({ _sum: { amount_cents: amount } });
  const res = await run("2024-03-01", "2024-03-01");
  expect(JSON.parse(res.body).insights.map((i: {value:number}) => i.value)).toEqual([50, 100]);
  expect(mocks.aggregate).toHaveBeenCalledTimes(4);
  expect(mocks.aggregate.mock.calls[1][0].where.date).toEqual({ gte: new Date("2024-02-29"), lt: new Date("2024-03-01") });
  for (const [args] of [...mocks.aggregate.mock.calls, ...mocks.groupBy.mock.calls]) {
    expect(args.where.status.notIn).toContain("VOIDED");
    expect(args.where.AND).toBeDefined();
  }
});
it("rejects invalid periods before computing totals", async () => {
  expect((await run("2026-02-29", "2026-03-01")).statusCode).toBe(400);
  expect((await run("2026-03-02", "2026-03-01")).statusCode).toBe(400);
  expect(mocks.aggregate).not.toHaveBeenCalled();
});
it("requires access to dashboard and ledger", async () => {
  mocks.allowed.mockResolvedValue(false);
  expect((await run("2026-01-01", "2026-01-31")).statusCode).toBe(403);
  expect(mocks.aggregate).not.toHaveBeenCalled();
});
