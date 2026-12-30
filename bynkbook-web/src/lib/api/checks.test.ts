import { beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "./client";
import { confirmCheckPrint, listLedgerDrafts, type CheckPayment } from "./checks";
import { notifyFinancialWrite } from "@/lib/queries/financialFreshness";

vi.mock("./client", () => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/queries/financialFreshness", () => ({ notifyFinancialWrite: vi.fn() }));
const draft = { business_id: "biz", account_id: "acct", id: "check", stored_status: "DRAFT", print_count: 0 } as CheckPayment;
const posted = { ...draft, stored_status: "PRINTED", print_count: 1, confirmed_at: "2026-01-01", entry_id: "entry", entry_active: true };
const request = vi.mocked(apiFetch);
beforeEach(() => vi.resetAllMocks());

it("shows only the current account's unposted checks, with no write on review", async () => {
  const row = { ...draft, status: "DRAFT" };
  request.mockResolvedValueOnce({ can_write: false, drafts: [row, { ...row, business_id: "other" },
    { ...row, account_id: "other" }, { ...row, status: "VOIDED" }, { ...row, stored_status: "PRINTED" }] });
  expect(await listLedgerDrafts("biz", "acct")).toEqual({ canWrite: false, drafts: [row], more: false });
  expect(request.mock.calls).toEqual([["/v1/businesses/biz/checks?draftAccountId=acct"]]);
});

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
