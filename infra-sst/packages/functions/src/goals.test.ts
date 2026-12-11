import { expect, it, vi } from "vitest";
import { handler } from "./goals";
import { getPrisma } from "./lib/db";

vi.mock("./lib/db", () => ({ getPrisma: vi.fn() }));

it("shares expense reads across goals with the same window and keeps other windows separate", async () => {
  const goal = { category_id: "supplies", month_start: "2026-01", month_end: null, target_cents: 10000n };
  const groupBy = vi.fn()
    .mockResolvedValueOnce([{ category_id: "supplies", _sum: { amount_cents: -150n } }])
    .mockResolvedValueOnce([{ category_id: "supplies", _sum: { amount_cents: -900n } }]);
  vi.mocked(getPrisma).mockResolvedValue({
    userBusinessRole: { findFirst: async () => ({ role: "OWNER" }) },
    category: { findMany: async () => [{ id: "supplies", name: "Supplies" }] },
    goal: { findMany: async () => [
      { ...goal, id: "one" }, { ...goal, id: "two", category_id: "other" },
      { ...goal, id: "three", month_end: "2026-02" },
    ] },
    entry: { groupBy },
  } as unknown as Awaited<ReturnType<typeof getPrisma>>);
  const response = await handler({
    pathParameters: { businessId: "demo" },
    requestContext: { authorizer: { claims: { sub: "user" } }, http: { method: "GET", path: "/v1/businesses/demo/goals" } },
  });
  expect(JSON.parse(response.body).rows.map((row: { progress_cents: string }) => row.progress_cents)).toEqual(["150", "0", "900"]);
  expect(groupBy).toHaveBeenCalledTimes(2);
  expect(groupBy.mock.calls[0][0].where).toMatchObject({
    business_id: "demo", deleted_at: null, type: "EXPENSE",
    date: { gte: new Date("2026-01-01Z"), lt: new Date("2026-02-01Z") },
  });
});
