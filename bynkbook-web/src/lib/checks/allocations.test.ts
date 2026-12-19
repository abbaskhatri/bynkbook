import { expect, it } from "vitest";
import { checkAllocations } from "./allocations";
import { normalizeDateOnly } from "../dateOnly";

const balances = new Map([["a", 1250n], ["b", 800n]]);
it.each(["", "0", "-1", "1,2", "1.011", "12.51"])("never silently drops an invalid allocation %s", value => {
  expect(checkAllocations({ a: value }, balances, 2000)).toBeNull();
});
it("checks the vendor, total, and exact cents", () => {
  expect(checkAllocations({ stale: "1" }, balances, 2000)).toBeNull();
  expect(checkAllocations({ a: "12.50", b: "8" }, balances, 2000)).toBeNull();
  expect(checkAllocations({ a: "12.50", b: "7.50" }, balances, 2000)?.map(x => x.applied_amount_cents)).toEqual([1250, 750]);
});
it("keeps valid local date prefixes and rejects rollover", () => {
  expect(normalizeDateOnly("2024-02-29T22:00:00-05:00")).toBe("2024-02-29");
  expect(normalizeDateOnly("2026-02-29")).toBe("");
});
