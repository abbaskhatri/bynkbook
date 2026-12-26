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

test("SSLT104 text clears preprinted labels, security strip and bottom band", async ({ page }) => {
  await page.emulateMedia({ media: "print" });
  for (const calibration of [true, false]) {
    await page.setContent(buildSslt104Html({ ...sample, calibration, check: {
      ...sample.check, payee_name: "SAMPLE PAYEE — ALIGNMENT TEST", amount_cents: "12345678",
      payee_address: "Sample Company\n123 Sample Street\nSuite 100\nYour City, ST 00000",
    }}));
    // Letter inches measured from the top left. Check the text itself, not just the CSS boxes.
    const zones = {
      date: [6.5, .65, 8, 1.03], payee: [1, 1.24, 6.58, 1.53],
      amount: [6.87, 1.24, 8, 1.53], words: [.5, 1.59, 7.44, 1.9],
      address: [.95, 1.95, 6, 2.63], memo: [.85, 2.62, 4.2, 2.87],
    };
    for (const [name, [left, top, right, bottom]] of Object.entries(zones)) {
      const bounds = await page.locator(".check ." + name).evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        return [rect.left, rect.top, rect.right, rect.bottom].map(px => px / 96);
      });
      expect(bounds[0], name).toBeGreaterThanOrEqual(left);
      expect(bounds[1], name).toBeGreaterThanOrEqual(top);
      expect(bounds[2], name).toBeLessThanOrEqual(right);
      expect(bounds[3], name).toBeLessThanOrEqual(bottom);
    }
  }
});

test("printer offsets move the fields without moving calibration marks", async ({ page }) => {
  await page.emulateMedia({ media: "print" });
  const positions = () => page.locator(".check > div, .voucher header, .calibration .line").evaluateAll(nodes =>
    nodes.map(n => { const { x, y } = n.getBoundingClientRect(); return { x, y, fixed: n.classList.contains("line") }; }));
  await page.setContent(buildSslt104Html(sample));
  const zero = await positions();
  await page.setContent(buildSslt104Html({ ...sample, setting: { ...sample.setting, offset_x_mils: 250, offset_y_mils: -50 } }));
  const moved = await positions();
  expect(moved).toHaveLength(10);
  zero.forEach(({ x, y, fixed }, i) => {
    expect((moved[i].x - x) / 96).toBeCloseTo(fixed ? 0 : .25, 3);
    expect((moved[i].y - y) / 96).toBeCloseTo(fixed ? 0 : -.05, 3);
  });
});
