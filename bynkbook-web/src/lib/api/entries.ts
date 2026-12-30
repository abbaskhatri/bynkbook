import { apiFetch } from "@/lib/api/client";
import { notifyEntryCategoriesChanged } from "@/lib/categoryRefreshEvent";

/**
 * We normalize the API response because implementations may vary slightly.
 */
export type Entry = {
  id: string;
  business_id: string;
  account_id: string;
  date: string; // YYYY-MM-DD
  payee: string | null;
  memo: string | null;
  amount_cents: string; // integer string (safe for BigInt)
  type: string;
  method: string | null;
  check_id?: string | null;
  ref?: string | null;
  status: string;

  category_id?: string | null;
  category_name?: string | null;
  suggested_category_id?: string | null;
  suggested_category_name?: string | null;
  suggested_category_confidence?: string | null;
  suggested_category_source?: string | null;
  suggested_category_reason?: string | null;

  vendor_id?: string | null;
  vendor_name?: string | null;

  transfer_id?: string | null;
  transfer_other_account_id?: string | null;
  transfer_other_account_name?: string | null;
  transfer_direction?: "IN" | "OUT" | null;

  is_adjustment?: boolean;
  running_balance_cents?: string | null;

  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ListEntriesMeta = {
  loadedPages?: number;
  totalCount?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  limit: number;
};

export type EntryList = Entry[] & { meta?: ListEntriesMeta };

function pick(obj: any, keys: string[]) {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined) return v;
  }
  return undefined;
}

function asString(v: any): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "object") {
    const inner =
      v.$bigint ?? v.bigint ?? v.value ?? v.amount_cents ?? v.amountCents ?? v.amount;
    if (inner !== undefined) return asString(inner);
  }
  try {
    return String(v);
  } catch {
    return null;
  }
}

function asCentsString(v: any): string {
  const s = asString(v);
  if (!s) return "0";
  const trimmed = s.trim();
  if (/^-?\d+$/.test(trimmed)) return trimmed;
  const m = trimmed.match(/^-?\d+/);
  if (m) return m[0];
  return "0";
}

function normalizeEntry(raw: any): Entry {
  const id = asString(pick(raw, ["id", "entry_id", "entryId"])) ?? "";
  const business_id = asString(pick(raw, ["business_id", "businessId"])) ?? "";
  const account_id = asString(pick(raw, ["account_id", "accountId"])) ?? "";

  const date = (asString(pick(raw, ["date"])) ?? "").slice(0, 10);

  const payee =
    asString(pick(raw, ["payee", "payee_name", "payeeName", "description", "merchant"])) ?? null;

  const memo = asString(pick(raw, ["memo", "note", "notes"])) ?? null;

  const amount_cents = asCentsString(pick(raw, ["amount_cents", "amountCents", "amount"]));

  const type = asString(pick(raw, ["type", "entry_type", "entryType"])) ?? "";
  const method = asString(pick(raw, ["method", "entry_method", "entryMethod"])) ?? null;
  const status = asString(pick(raw, ["status"])) ?? "";

  const category_id = asString(pick(raw, ["category_id", "categoryId"])) ?? null;
  const category_name = asString(pick(raw, ["category_name", "categoryName"])) ?? null;
  const suggested_category_id =
    asString(pick(raw, ["suggested_category_id", "suggestedCategoryId"])) ?? null;
  const suggested_category_name =
    asString(pick(raw, ["suggested_category_name", "suggestedCategoryName"])) ?? null;
  const suggested_category_confidence =
    asString(
      pick(raw, [
        "suggested_category_confidence",
        "suggestedCategoryConfidence",
        "suggestion_confidence",
        "suggestionConfidence",
      ])
    ) ?? null;
  const suggested_category_source =
    asString(
      pick(raw, [
        "suggested_category_source",
        "suggestedCategorySource",
        "suggestion_source",
        "suggestionSource",
      ])
    ) ?? null;
  const suggested_category_reason =
    asString(
      pick(raw, [
        "suggested_category_reason",
        "suggestedCategoryReason",
        "suggestion_reason",
        "suggestionReason",
      ])
    ) ?? null;

  const vendor_id = asString(pick(raw, ["vendor_id", "vendorId"])) ?? null;
  const vendor_name = asString(pick(raw, ["vendor_name", "vendorName"])) ?? null;

  const transfer_id = asString(pick(raw, ["transfer_id", "transferId"])) ?? null;
  const transfer_other_account_id =
    asString(pick(raw, ["transfer_other_account_id", "transferOtherAccountId"])) ?? null;
  const transfer_other_account_name =
    asString(pick(raw, ["transfer_other_account_name", "transferOtherAccountName"])) ?? null;

  const transfer_direction_raw = asString(pick(raw, ["transfer_direction", "transferDirection"])) ?? null;
  const transfer_direction =
    transfer_direction_raw && (transfer_direction_raw.toUpperCase() === "IN" || transfer_direction_raw.toUpperCase() === "OUT")
      ? (transfer_direction_raw.toUpperCase() as "IN" | "OUT")
      : null;

  const is_adjustment_raw = pick(raw, ["is_adjustment", "isAdjustment"]);
  const is_adjustment = !!(
    is_adjustment_raw === true ||
    is_adjustment_raw === 1 ||
    String(is_adjustment_raw ?? "").toLowerCase() === "true"
  );

  const running_balance_cents =
    asString(pick(raw, ["running_balance_cents", "runningBalanceCents"])) ?? null;

  const deleted_at = asString(pick(raw, ["deleted_at", "deletedAt"])) ?? null;
  const created_at = asString(pick(raw, ["created_at", "createdAt"])) ?? new Date().toISOString();
  const updated_at = asString(pick(raw, ["updated_at", "updatedAt"])) ?? created_at;

  return {
    id,
    business_id,
    account_id,
    date,
    payee,
    memo,
    amount_cents,
    type,
    method,
    check_id: asString(pick(raw, ["check_id", "checkId"])) ?? null,
    ref: asString(pick(raw, ["ref", "reference", "reference_number", "referenceNumber"]))?.trim() || null,
    status,
    category_id,
    category_name,
    suggested_category_id,
    suggested_category_name,
    suggested_category_confidence,
    suggested_category_source,
    suggested_category_reason,
    vendor_id,
    vendor_name,
    transfer_id,
    transfer_other_account_id,
    transfer_other_account_name,
    transfer_direction,
    is_adjustment,
    running_balance_cents,
    deleted_at,
    created_at,
    updated_at,
  };
}

export async function listEntriesPage(params: {
  businessId: string;
  accountId: string;
  limit: number;
  signal?: AbortSignal;
  entryId?: string;
  cursor?: string | null;
  includeDeleted?: boolean;
  type?: string; // e.g. "EXPENSE" or "EXPENSE,INCOME"
  vendorId?: string;
  categoryId?: string;
  status?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  uncategorized?: boolean;
  excludeOpening?: boolean;
  unmatchedOnly?: boolean;
}): Promise<{ items: Entry[]; meta: ListEntriesMeta }> {
  const { businessId, accountId, limit, cursor, includeDeleted } = params;

  const qs = new URLSearchParams();
  qs.set("limit", String(Math.max(1, Math.min(200, limit))));
  if (cursor) qs.set("cursor", cursor);
  if (params.entryId) qs.set("entryId", params.entryId);
  if (includeDeleted) qs.set("include_deleted", "true");
  if (params.type) qs.set("type", params.type);
  if (params.vendorId) qs.set("vendorId", params.vendorId);
  if (params.categoryId) qs.set("categoryId", params.categoryId);
  if (params.status) qs.set("status", params.status);
  if (params.search) qs.set("search", params.search);
  if (params.date_from) qs.set("date_from", params.date_from);
  if (params.date_to) qs.set("date_to", params.date_to);
  if (params.uncategorized) qs.set("uncategorized", "true");
  if (params.excludeOpening) qs.set("exclude_opening", "true");
  if (params.unmatchedOnly) qs.set("unmatched_only", "true");

  const url = `/v1/businesses/${businessId}/accounts/${accountId}/entries?${qs.toString()}`;

  const res: any = await apiFetch(url, { signal: params.signal });

  const rows = res?.items ?? res?.entries ?? [];
  const items = Array.isArray(rows) ? rows.map(normalizeEntry) : [];

  return {
    items,
    meta: {
      totalCount: typeof res?.totalCount === "number" ? res.totalCount : undefined,
      hasMore: typeof res?.hasMore === "boolean" ? res.hasMore : undefined,
      nextCursor: typeof res?.nextCursor === "string" ? res.nextCursor : null,
      limit: Number(res?.limit ?? limit),
    },
  };
}

export async function listEntries(params: {
  businessId: string;
  accountId: string;
  limit: number;
  signal?: AbortSignal;
  pageCount?: number;
  includeDeleted?: boolean;
  type?: string; // e.g. "EXPENSE" or "EXPENSE,INCOME"
  vendorId?: string;
  categoryId?: string;
  status?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  uncategorized?: boolean;
  excludeOpening?: boolean;
  unmatchedOnly?: boolean;
}): Promise<EntryList> {
  const pageCount = Math.max(1, Math.floor(params.pageCount ?? 1));
  const perPageLimit = Math.max(1, Math.min(200, params.limit));
  const all: EntryList = [] as EntryList;
  let cursor: string | null = null;
  let meta: ListEntriesMeta = { limit: perPageLimit, hasMore: false, nextCursor: null };

  for (let page = 0; page < pageCount; page++) {
    const res = await listEntriesPage({ ...params, limit: perPageLimit, cursor });
    all.push(...res.items);
    meta = res.meta;
    cursor = res.meta.nextCursor ?? null;
    if (!res.meta.hasMore || !cursor) break;
  }

  all.meta = {
    ...meta,
    loadedPages: pageCount,
    hasMore: !!meta.hasMore,
    nextCursor: cursor,
    limit: perPageLimit,
  };

  return all;
}

/** Extends one scoped flat cache; invalidation revalidates every loaded page. */
export async function loadEntriesForQuery(params: Parameters<typeof listEntries>[0], cached?: EntryList, invalidated = false): Promise<EntryList> {
  const requestedPages = Math.max(1, cached ? params.pageCount ?? 1 : 1);
  const loadedPages = cached?.meta?.loadedPages ?? 1;
  if (cached?.meta?.hasMore && requestedPages > loadedPages && !invalidated) {
    const rows = [...cached] as EntryList;
    let meta = cached.meta;
    for (let page = loadedPages; page < requestedPages && meta.hasMore && meta.nextCursor; page++) {
      const next = await listEntriesPage({ ...params, cursor: meta.nextCursor });
      const seen = new Set(rows.map((row) => row.id));
      rows.push(...next.items.filter((row) => !seen.has(row.id)));
      meta = { ...next.meta, loadedPages: page + 1 };
    }
    rows.meta = meta;
    return rows;
  }
  return listEntries({ ...params, pageCount: Math.max(requestedPages, loadedPages) });
}

export async function listAllEntries(params: {
  businessId: string;
  accountId: string;
  includeDeleted?: boolean;
  type?: string;
  vendorId?: string;
  categoryId?: string;
  status?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  uncategorized?: boolean;
  excludeOpening?: boolean;
  unmatchedOnly?: boolean;
  maxPages?: number;
}): Promise<EntryList> {
  const perPageLimit = 200;
  const maxPages = Math.max(1, Math.floor(params.maxPages ?? 500));
  const all: EntryList = [] as EntryList;
  let cursor: string | null = null;
  let meta: ListEntriesMeta = { limit: perPageLimit, hasMore: false, nextCursor: null };

  for (let page = 0; page < maxPages; page++) {
    const res = await listEntriesPage({ ...params, limit: perPageLimit, cursor });
    all.push(...res.items);
    meta = res.meta;
    cursor = res.meta.nextCursor ?? null;
    if (!res.meta.hasMore || !cursor) break;
  }

  all.meta = {
    ...meta,
    hasMore: !!meta.hasMore && !!cursor,
    nextCursor: cursor,
    limit: perPageLimit,
  };

  return all;
}

export async function createEntry(params: {
  businessId: string;
  accountId: string;
  operationId?: string;
  input: {
    date: string; // YYYY-MM-DD
    payee: string;
    memo?: string;
    category_id?: string | null;
    vendor_id?: string | null;
    amount_cents: number; // signed integer cents
    type: string; // EXPENSE | INCOME | ADJUSTMENT | ...
    method: string; // CARD | ...
    status: string; // EXPECTED | ...
  };
}): Promise<Entry> {
  const { businessId, accountId, input } = params;

  // Send both snake_case and camelCase aliases (compat safe)
  const payload: any = {
    operation_id: params.operationId ?? crypto.randomUUID(),
    date: input.date,

    payee: input.payee,
    payeeName: input.payee,

    memo: input.memo ?? null,
    notes: input.memo ?? null,

    category_id: input.category_id ?? null,
    categoryId: input.category_id ?? null,

    vendor_id: input.vendor_id ?? null,
    vendorId: input.vendor_id ?? null,

    amount_cents: input.amount_cents,
    amountCents: input.amount_cents,

    type: input.type,
    entry_type: input.type,
    entryType: input.type,

    method: input.method,
    entry_method: input.method,
    entryMethod: input.method,

    status: input.status,
  };

  const res: any = await apiFetch(`/v1/businesses/${businessId}/accounts/${accountId}/entries`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  const rawEntry = res?.entry ?? res?.data?.entry ?? null;

  if (rawEntry) {
    return normalizeEntry({
      ...payload,
      ...rawEntry,
      business_id: businessId,
      account_id: accountId,
    });
  }

  return normalizeEntry({
    ...payload,
    business_id: businessId,
    account_id: accountId,
    id: res?.id ?? "",
  });
}

export async function updateEntry(params: {
  businessId: string;
  accountId: string;
  entryId: string;
  updates: {
    expected_updated_at?: string;
    date?: string; // YYYY-MM-DD
    payee?: string;
    memo?: string;
    amount_cents?: number; // signed integer cents
    type?: string;
    method?: string;
    status?: string;
    category_id?: string | null;
    suggested_category_id?: string | null;
    vendor_id?: string | null;
  };
}): Promise<Entry> {
  const { businessId, accountId, entryId, updates } = params;

  const res: any = await apiFetch(
    `/v1/businesses/${businessId}/accounts/${accountId}/entries/${entryId}`,
    {
      method: "PUT",
      body: JSON.stringify(updates),
    }
  );

  if (Object.prototype.hasOwnProperty.call(updates, "category_id")) {
    notifyEntryCategoriesChanged({ businessId, accountId });
  }

  // Handler returns { ok: true, entry: {...} }
  const row = res?.entry ?? res;
  return normalizeEntry(row);
}

export async function hardDeleteEntry(params: {
  businessId: string;
  accountId: string;
  entryId: string;
}): Promise<{ hardDeleted: boolean }> {
  const { businessId, accountId, entryId } = params;

  const res: any = await apiFetch(
    `/v1/businesses/${businessId}/accounts/${accountId}/entries/${entryId}/hard`,
    { method: "DELETE" }
  );

  return { hardDeleted: !!res?.hard_deleted || res?.ok === true };
}

export async function deleteEntry(params: {
  businessId: string;
  accountId: string;
  entryId: string;
}): Promise<{ deleted: boolean }> {
  const { businessId, accountId, entryId } = params;
  const res: any = await apiFetch(
    `/v1/businesses/${businessId}/accounts/${accountId}/entries/${entryId}`,
    { method: "DELETE" }
  );
  return { deleted: !!res?.deleted || res?.ok === true };
}

export type UnmatchAndDeleteEntryResult = {
  ok: boolean;
  deleted: boolean;
  entry_id: string;
  match_group_id?: string | null;
  voided_match_group_id?: string | null;
  bank_transaction_unmatched?: boolean;
  bank_transaction?: {
    id?: string | null;
    date?: string | null;
    name?: string | null;
    amount_cents?: string | null;
  } | null;
};

export async function unmatchAndDeleteEntry(params: {
  businessId: string;
  accountId: string;
  entryId: string;
  reason?: string | null;
}): Promise<UnmatchAndDeleteEntryResult> {
  const { businessId, accountId, entryId, reason } = params;
  const res: any = await apiFetch(
    `/v1/businesses/${businessId}/accounts/${accountId}/entries/${entryId}/unmatch-and-delete`,
    {
      method: "POST",
      body: JSON.stringify({
        confirmUnmatchAndDelete: true,
        reason: reason ?? "Unmatch and delete from Ledger",
      }),
    }
  );

  return {
    ok: !!res?.ok,
    deleted: !!res?.deleted || res?.ok === true,
    entry_id: asString(pick(res, ["entry_id", "entryId"])) ?? entryId,
    match_group_id: asString(pick(res, ["match_group_id", "matchGroupId"])) ?? null,
    voided_match_group_id: asString(pick(res, ["voided_match_group_id", "voidedMatchGroupId"])) ?? null,
    bank_transaction_unmatched: !!res?.bank_transaction_unmatched,
    bank_transaction: res?.bank_transaction ?? res?.bankTransaction ?? null,
  };
}

export async function mergeEntry(params: {
  businessId: string;
  accountId: string;
  survivorEntryId: string;
  duplicateEntryId: string;
  reason?: string | null;
}): Promise<{ ok: boolean; merge_id?: string; survivor_entry_id?: string; deleted_entry_id?: string }> {
  const { businessId, accountId, survivorEntryId, duplicateEntryId, reason } = params;

  const res: any = await apiFetch(
    `/v1/businesses/${businessId}/accounts/${accountId}/entries/${survivorEntryId}/merge`,
    {
      method: "POST",
      body: JSON.stringify({
        duplicate_entry_id: duplicateEntryId,
        reason: reason ?? null,
      }),
    }
  );

  return {
    ok: !!res?.ok,
    merge_id: res?.merge_id,
    survivor_entry_id: res?.survivor_entry_id,
    deleted_entry_id: res?.deleted_entry_id,
  };
}

export async function restoreEntry(params: {
  businessId: string;
  accountId: string;
  entryId: string;
}): Promise<{ restored: boolean }> {
  const { businessId, accountId, entryId } = params;
  const res: any = await apiFetch(
    `/v1/businesses/${businessId}/accounts/${accountId}/entries/${entryId}/restore`,
    { method: "POST" }
  );
  return { restored: !!res?.restored || res?.ok === true };
}
