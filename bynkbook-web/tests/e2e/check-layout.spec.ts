import { expect, test } from "@playwright/test";
import { buildSslt104Html } from "../../src/lib/checks/sslt104";

const sample = {
  businessName: "Sample Company",
  calibration: true,
  setting: { account_id: "a", template_code: "SSLT104", next_check_number: "101", offset_x_mils: 0, offset_y_mils: 0 },
  check: {
    id: "c", business_id: "b", account_id: "a", check_number: "VOID", issued_date: "2026-12-19",
    payee_name: "Sample payee", payee_address: "123 Sample Street\nYour City, ST 00000", memo: "Alignment only",
    amount_cents: "123456", purpose: "GENERAL", bill_allocations: [],
    template_code: "SSLT104", status: "DRAFT", stored_status: "DRAFT", print_count: 0, created_at: "", updated_at: "",
  },
} satisfies Parameters<typeof buildSslt104Html>[0];

test("SSLT104 sample fits Letter and both perforations at print scale", async ({ page }) => {
  await page.emulateMedia({ media: "print" });
  await page.setContent(buildSslt104Html(sample));
  const boxes = await page.locator(".sheet, .check, .voucher").evaluateAll(nodes =>
    nodes.map(node => {
      const { y, width, height } = node.getBoundingClientRect();
      return [y / 96, width / 96, height / 96];
    }));
  expect(boxes).toEqual([[0, 8.5, 11], [0, 8.5, 3.5], [3.5, 8.5, 3.5], [7, 8.5, 4]]);
  await expect(page.locator(".calibration")).toContainText("VOID");
  expect(await page.locator(".check > div").evaluateAll(nodes =>
    nodes.every(n => n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight))).toBe(true);
});
