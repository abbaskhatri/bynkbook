import { beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "./client";
import { confirmCheckPrint, type CheckPayment } from "./checks";
import { notifyFinancialWrite } from "@/lib/queries/financialFreshness";

vi.mock("./client", () => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/queries/financialFreshness", () => ({ notifyFinancialWrite: vi.fn() }));
const draft = { business_id: "biz", account_id: "acct", id: "check", stored_status: "DRAFT", print_count: 0 } as CheckPayment;
const posted = { ...draft, stored_status: "PRINTED", print_count: 1, confirmed_at: "2026-01-01", entry_id: "entry", entry_active: true };
const request = vi.mocked(apiFetch);
beforeEach(() => vi.resetAllMocks());

it("recovers a lost response by reading the same check without a second write", async () => {
  request.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ checks: [posted] });
  expect(await confirmCheckPrint("biz", draft)).toEqual(posted);
  expect(request.mock.calls).toEqual([
    ["/v1/businesses/biz/checks/check/confirm-print", { method: "POST", body: '{"expected_print_count":0}' }],
    ["/v1/businesses/biz/checks?checkId=check"],
  ]);
  expect(notifyFinancialWrite).toHaveBeenCalledOnce();
});

it.each([draft, { ...posted, account_id: "other" }, { ...posted, entry_active: false },
  { ...posted, business_id: "other" }, { ...posted, stored_status: "VOIDED" }])(
  "never reports success for an unverified payment %#", async row => {
    request.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ checks: [row] });
    await expect(confirmCheckPrint("biz", draft)).rejects.toThrow("timeout");
    expect(notifyFinancialWrite).not.toHaveBeenCalled();
  });
