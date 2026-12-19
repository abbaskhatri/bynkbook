import { expect, it } from "vitest";
import { yearToDateEnd } from "./reportDates";

it("compares the same elapsed period in each selected year", () => {
  expect(yearToDateEnd("2025", "2026-12-19")).toBe("2025-12-19");
  expect(yearToDateEnd("2023", "2024-02-29")).toBe("2023-02-28");
  expect(yearToDateEnd("2024", "2024-02-29")).toBe("2024-02-29");
});
