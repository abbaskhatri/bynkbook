import { expect, it } from "vitest";
import { planningCents, planningMonth } from "./planningValues";

it("requires a real calendar month", () => {
  expect(planningMonth("2026-12")).toBe("2026-12");
  for (const month of ["2026-00", "2026-13", "not a month"]) expect(planningMonth(month)).toBeNull();
});

it("accepts whole cents within the database range and preserves large strings", () => {
  expect(planningCents(0)).toBe(0n);
  expect(planningCents("9223372036854775807")).toBe(9223372036854775807n);
  for (const value of [null, "", false, -1, 0.01, Number.MAX_SAFE_INTEGER + 1, "9223372036854775808"]) {
    expect(planningCents(value)).toBeNull();
  }
});
