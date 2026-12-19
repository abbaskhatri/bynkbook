import { expect, it } from "vitest";
import { dashboardScopeKey, readyForInsights } from "./dashboardScope";

it("keeps dashboard conversations separate across businesses, accounts and periods", () => {
  const range = { mode: "monthly", from: "2026-01-01", to: "2026-01-31" };
  const keys = [
    dashboardScopeKey("one", "all", range),
    dashboardScopeKey("two", "all", range),
    dashboardScopeKey("one", "checking", range),
    dashboardScopeKey("one", "card", range),
    dashboardScopeKey("one", "all", { ...range, to: "2026-01-30" }),
    dashboardScopeKey("one", "all", { ...range, mode: "custom" }),
  ];
  expect(new Set(keys).size).toBe(keys.length);
});
it("waits for every current report before summarizing", () => {
  const complete = { isSuccess: true, isFetching: false, isPlaceholderData: false, data: {} };
  expect(readyForInsights([complete, complete])).toBe(true);
  for (const change of [{isSuccess:false}, {isFetching:true}, {isPlaceholderData:true}, {data:null}]) {
    expect(readyForInsights([complete, { ...complete, ...change }])).toBe(false);
  }
});
