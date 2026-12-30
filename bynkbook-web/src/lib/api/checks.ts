import { notifyFinancialWrite } from "@/lib/queries/financialFreshness";
import { apiFetch } from "./client";

export type CheckStatus = "DRAFT" | "OUTSTANDING" | "CLEARED" | "VOIDED";

export type CheckBillAllocation = {
  bill_id: string;
  invoice_date: string;
  due_date: string;
  memo?: string | null;
  bill_amount_cents: string;
  applied_amount_cents: string;
};

export type CheckPayment = {
  id: string;
  business_id: string;
  account_id: string;
  account_name?: string | null;
  entry_id?: string | null;
  entry_active?: boolean;
  vendor_id?: string | null;
  vendor_name?: string | null;
  category_id?: string | null;
  category_name?: string | null;
  check_number: string;
  issued_date: string;
  payee_name: string;
  payee_address?: string | null;
  amount_cents: string;
  memo?: string | null;
  purpose: "GENERAL" | "VENDOR_PAYMENT" | "BILL_PAYMENT";
  bill_allocations: CheckBillAllocation[];
  template_code: "SSLT104";
  status: CheckStatus;
  stored_status: "DRAFT" | "PRINTED" | "VOIDED";
  print_count: number;
  last_printed_at?: string | null;
  confirmed_at?: string | null;
  voided_at?: string | null;
  void_reason?: string | null;
  created_at: string;
  updated_at: string;
};

export type CheckPrintSetting = {
  account_id: string;
  template_code: "SSLT104";
  next_check_number: string;
  offset_x_mils: number;
  offset_y_mils: number;
};

export async function listChecks(businessId: string): Promise<{
  ok: true;
  checks: CheckPayment[];
  has_more?: boolean;
  can_write: boolean;
  settings: CheckPrintSetting[];
  template: { code: "SSLT104"; label: string; paper: "Letter"; check_position: "TOP" };
}> {
  return apiFetch(`/v1/businesses/${businessId}/checks`);
}

export async function saveCheckPrintSetting(args: {
  businessId: string;
  accountId: string;
  next_check_number: string;
  offset_x_mils: number;
  offset_y_mils: number;
}) {
  return apiFetch(`/v1/businesses/${args.businessId}/checks/settings/${args.accountId}`, {
    method: "PUT",
    body: JSON.stringify({
      next_check_number: args.next_check_number,
      offset_x_mils: args.offset_x_mils,
      offset_y_mils: args.offset_y_mils,
      template_code: "SSLT104",
    }),
  });
}

export async function createCheckDraft(args: {
  businessId: string;
  account_id: string;
  vendor_id?: string | null;
  category_id?: string | null;
  check_number: string;
  issued_date: string;
  payee_name: string;
  payee_address?: string | null;
  amount_cents: number;
  memo?: string | null;
  bill_allocations?: Array<{ bill_id: string; applied_amount_cents: number }>;
}): Promise<{ ok: true; check: CheckPayment }> {
  return apiFetch(`/v1/businesses/${args.businessId}/checks`, {
    method: "POST",
    body: JSON.stringify(args),
  });
}

type CheckIdentity = Pick<CheckPayment, "id" | "business_id" | "account_id" | "stored_status" | "print_count">;
export type LedgerDraft = CheckIdentity & Pick<CheckPayment, "status" | "check_number" | "issued_date" | "payee_name" | "amount_cents" | "memo" | "purpose">;

export async function listLedgerDrafts(businessId: string, accountId: string) {
  const result: { drafts: LedgerDraft[]; can_write: boolean; has_more: boolean } = await apiFetch(
    `/v1/businesses/${encodeURIComponent(businessId)}/checks?draftAccountId=${encodeURIComponent(accountId)}`
  );
  if (!Array.isArray(result.drafts)) throw new Error("Draft check list unavailable");
  return {
    canWrite: result.can_write === true,
    more: result.has_more === true,
    drafts: result.drafts.filter(row => row.business_id === businessId && row.account_id === accountId &&
      row.status === "DRAFT" && row.stored_status === "DRAFT"),
  };
}

export async function confirmCheckPrint(businessId: string, check: CheckIdentity): Promise<CheckPayment> {
  if (check.business_id !== businessId) throw new Error("The selected business changed.");
  const path = "/v1/businesses/" + encodeURIComponent(businessId) + "/checks";
  const expected = check.stored_status === "DRAFT" ? 0 : check.print_count;
  const recorded = (row?: CheckPayment): row is CheckPayment => !!row
    && row.id === check.id && row.business_id === businessId && row.account_id === check.account_id
    && row.stored_status === "PRINTED" && !!row.confirmed_at && !!row.entry_id
    && row.entry_active === true && row.print_count > expected;
  try {
    const result: { ok: true; check: CheckPayment } = await apiFetch(path + "/" + encodeURIComponent(check.id) + "/confirm-print", {
      method: "POST", body: JSON.stringify({ expected_print_count: expected }),
    });
    if (!recorded(result.check)) throw new Error("Unverified check confirmation");
    return result.check;
  } catch (error) {
    // Read only. A timeout may occur after the transaction has already committed.
    if (expected !== 0) throw error;
    const current: { checks: CheckPayment[] } | null = await apiFetch(path + "?checkId=" + encodeURIComponent(check.id))
      .catch(() => null);
    const saved = current?.checks?.find(recorded);
    if (!saved) throw error;
    notifyFinancialWrite(path, "POST");
    return saved;
  }
}

export async function voidCheck(businessId: string, checkId: string, reason: string): Promise<{ ok: true; check: CheckPayment }> {
  return apiFetch(`/v1/businesses/${businessId}/checks/${checkId}/void`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export type CheckCopy = {
  check_number: string;
  status: CheckStatus;
  saved_at: string | null;
  confirmed_at: string;
  issued_date: string;
  amount_cents: string;
  payee: string;
  pdf_base64: string;
};

export function getCheckCopy(businessId: string, checkId: string, signal: AbortSignal): Promise<CheckCopy> {
  return apiFetch("/v1/businesses/" + encodeURIComponent(businessId) + "/checks/" +
    encodeURIComponent(checkId) + "/archive", { signal, cache: "no-store" });
}
