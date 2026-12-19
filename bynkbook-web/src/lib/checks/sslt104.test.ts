import { describe, expect, test } from "vitest";

import { amountInWords, buildSslt104Html } from "./sslt104";

describe("SSLT104 check formatting", () => {
  const sample = {
    businessName: "Sample Company",
    setting: { account_id: "a", template_code: "SSLT104", next_check_number: "", offset_x_mils: 125, offset_y_mils: -50 },
    check: {
      id: "sample", business_id: "b", account_id: "a", check_number: "VOID", issued_date: "2026-12-19",
      payee_name: "Sample", amount_cents: "123456", purpose: "GENERAL", bill_allocations: [],
      template_code: "SSLT104", status: "DRAFT", stored_status: "DRAFT", print_count: 0, created_at: "", updated_at: "",
    },
  } satisfies Parameters<typeof buildSslt104Html>[0];

  test("keeps the letter sheet and perforations fixed when fields move", () => {
    const html = buildSslt104Html({ ...sample, calibration: true });
    expect(html).toContain("width: 8.5in; height: 11in");
    expect(html).toContain(".fields { transform: translate(0.125in, -0.05in)");
    expect(html).toContain(".line.one { top: 3.5in;");
    expect(html).toContain(".line.two { top: 7in;");
    expect(html).toContain(".voucher.record { height: 4in;");
    expect(html).toMatch(/<\/section>\s*<\/div>\s*<div class="calibration">/);
    expect(html).toContain("1 inch");
  });

  test("uses the stock's currency labels and keeps full amounts on both vouchers", () => {
    const html = buildSslt104Html(sample);
    expect(html).toContain('class="amount">1,234.56</div>');
    expect(html).toContain('class="words">One Thousand Two Hundred Thirty-Four and 56/100</div>');
    expect(html.match(/\$1,234\.56/g)).toHaveLength(2);
    expect(html).not.toContain('<div class="calibration">');
  });

  test("writes common dollar amounts in check-safe words", () => {
    expect(amountInWords(0)).toBe("Zero and 00/100 Dollars");
    expect(amountInWords(12_345)).toBe("One Hundred Twenty-Three and 45/100 Dollars");
    expect(amountInWords(1_000_001)).toBe("Ten Thousand and 01/100 Dollars");
  });

  test("escapes user content in the print document", () => {
    const html = buildSslt104Html({
      businessName: "Bynk & Co",
      setting: { account_id: "a", template_code: "SSLT104", next_check_number: "101", offset_x_mils: 0, offset_y_mils: 0 },
      check: {
        id: "c", business_id: "b", account_id: "a", check_number: "100", issued_date: "2026-07-21",
        payee_name: "<script>alert(1)</script>", amount_cents: "1250", purpose: "GENERAL", bill_allocations: [],
        template_code: "SSLT104", status: "DRAFT", stored_status: "DRAFT", print_count: 0, created_at: "", updated_at: "",
      },
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("@page { size: letter; margin: 0; }");
  });
});
