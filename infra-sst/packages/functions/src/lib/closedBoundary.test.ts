import { expect, test, vi } from "vitest";
import { assertNotClosedPeriod } from "./closedPeriods";

test.each([["2023-02-29",400],["2024-02-29",409],["2026-01-31",409],["2026-02-01",200]] as const)(
  "enforces calendar dates and close-through for %s", async (dateInput, status) => {
    const findFirst = vi.fn(async ({where}) => where.business_id === "biz" && where.month.gte <= "2026-01" ? {id:"marker"} : null);
    const result = await assertNotClosedPeriod({prisma:{closedPeriod:{findFirst}},businessId:"biz",dateInput});
    expect(result.ok ? 200 : result.response.statusCode).toBe(status);
    if (status === 400) expect(findFirst).not.toHaveBeenCalled();
  }
);
