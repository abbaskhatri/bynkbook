import { expect, it } from "vitest";
import { parsePlanningAmount } from "./money";

it("accepts exact cents including pasted currency and fractional dollars", () => {
  expect(parsePlanningAmount("$1,234.56")).toBe(123456);
  expect(parsePlanningAmount(".05")).toBe(5);
  expect(parsePlanningAmount("0")).toBe(0);
  expect(parsePlanningAmount("90071992547409.91")).toBe(Number.MAX_SAFE_INTEGER);
});

it("distinguishes invalid budget drafts from a deliberate zero", () => {
  for (const draft of ["", "-12", "12x3", "1.005", "1,2", "1e3", "90071992547409.92"]) {
    expect(parsePlanningAmount(draft)).toBeNull();
  }
});
