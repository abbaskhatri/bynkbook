import { entryVersion } from "./lib/entryVersion";
import { createOperationId, duplicateWrite } from "./lib/createOperation";
import { isCalendarDay } from "./lib/dateOnly";
import { canReadFeatures } from "./lib/authz";
import { getPrisma } from "./lib/db";
import { logActivity } from "./lib/activityLog";
import { authorizeWrite } from "./lib/authz";
import { assertNotClosedPeriod, normalizeToYmd } from "./lib/closedPeriods";
import { assertEntryNotActiveMatchedForDelete } from "./lib/entryDeleteSafety";
import { writeCategoryMemoryFeedback } from "./lib/categoryMemoryWriteback";
import { computeCategorySuggestionsForItems } from "./aiCategorySuggestions";
import { isBulkSafeCategorySuggestion } from "./lib/categorySuggestionScoring";
import { randomUUID } from "node:crypto";

const ENTRY_TYPES = ["EXPENSE", "INCOME", "TRANSFER", "ADJUSTMENT"] as const;
const ENTRY_STATUS = ["EXPECTED", "CLEARED"] as const;

function json(statusCode: number, body: any) {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function getClaims(event: any) {
  const auth = event?.requestContext?.authorizer ?? {};
  return auth?.jwt?.claims ?? auth?.claims ?? {};
}

function pp(event: any) {
  return event?.pathParameters ?? {};
}

function qs(event: any) {
  return event?.queryStringParameters ?? {};
}

function centsToString(value: any): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  const s = String(value).trim();
  return s || null;
}

function isOpeningLikePayee(payee: any): boolean {
  const x = String(payee ?? "").trim().toLowerCase();
  return x === "opening balance" || x === "opening balance (estimated)" || x.startsWith("opening balance");
}

function parseEntriesCursor(raw: any): { date: Date; created_at: Date; id: string } | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;

  try {
    const jsonText = Buffer.from(s, "base64url").toString("utf8");
    const obj = JSON.parse(jsonText);
    const date = new Date(String(obj?.date ?? ""));
    const created_at = new Date(String(obj?.created_at ?? ""));
    const id = String(obj?.id ?? "").trim();
    if (!id || Number.isNaN(date.getTime()) || Number.isNaN(created_at.getTime())) return null;
    return { date, created_at, id };
  } catch {
    return null;
  }
}

function encodeEntriesCursor(row: any): string | null {
  const id = String(row?.id ?? "").trim();
  if (!id) return null;
  return Buffer.from(
    JSON.stringify({
      date: new Date(row.date).toISOString(),
      created_at: new Date(row.created_at).toISOString(),
      id,
    })
  ).toString("base64url");
}

function entrySortKey(row: any) {
  return [
    new Date(row?.date).getTime(),
    new Date(row?.created_at).getTime(),
    String(row?.id ?? ""),
  ] as const;
}

async function requireMembership(prisma: any, businessId: string, userId: string) {
  const row = await prisma.userBusinessRole.findFirst({
    where: { business_id: businessId, user_id: userId },
    select: { role: true },
  });
  return row?.role ?? null;
}

async function requireAccountInBusiness(prisma: any, businessId: string, accountId: string) {
  const acct = await prisma.account.findFirst({
    where: { id: accountId, business_id: businessId },
    select: { id: true },
  });
  return !!acct;
}

// Phase 6A: deny-by-default write permissions
function canWrite(role: string | null) {
  const r = (role ?? "").toString().trim().toUpperCase();
  return r === "OWNER" || r === "ADMIN" || r === "BOOKKEEPER" || r === "ACCOUNTANT";
}

async function requireEntryPolicy(prisma: any, args: {
  businessId: string;
  accountId: string;
  userId: string;
  role: string;
  actionKey: "ledger.entry.create" | "ledger.entry.delete" | "ledger.entry.restore";
  endpoint: string;
}) {
  const az = await authorizeWrite(prisma, {
    businessId: args.businessId,
    scopeAccountId: args.accountId,
    actorUserId: args.userId,
    actorRole: args.role,
    actionKey: args.actionKey,
    requiredLevel: "FULL",
    endpointForLog: args.endpoint,
  });
  return az.allowed;
}

export async function handler(event: any) {
  const method = event?.requestContext?.http?.method;
  const path = event?.requestContext?.http?.path;

  // -------------------------
  // Phase F2: bulk apply category suggestions
  // POST /v1/businesses/{businessId}/accounts/{accountId}/entries/apply-category-batch
  // Revalidate each item before applying an approved category.
  // -------------------------
  const isApplyCategoryBatch =
    method === "POST" &&
    typeof path === "string" &&
    path.includes("/entries/apply-category-batch");

  if (isApplyCategoryBatch) {
    const claims = getClaims(event);
    const sub = claims.sub as string | undefined;
    if (!sub) return json(401, { ok: false, error: "Unauthorized" });

    const { businessId = "", accountId = "" } = pp(event);
    const biz = businessId.toString().trim();
    const acct = accountId.toString().trim();

    if (!biz || !acct) return json(400, { ok: false, error: "Missing businessId/accountId" });

    let body: any = {};
    try {
      body = event?.body ? JSON.parse(event.body) : {};
    } catch {
      body = {};
    }

    type ApplyItem = {
      entryId: string;
      category_id: string;
      suggested_category_id?: string;
    };

    const itemsIn: unknown[] = Array.isArray(body?.items) ? body.items : [];
    const items: ApplyItem[] = itemsIn
      .slice(0, 200)
      .map((x: any): ApplyItem => ({
        entryId: String(x?.entryId ?? "").trim(),
        category_id: String(x?.category_id ?? "").trim(),
        suggested_category_id: x?.suggested_category_id ? String(x.suggested_category_id).trim() : undefined,
      }))
      .filter((x: ApplyItem) => !!x.entryId);

    if (!items.length) return json(200, { ok: true, results: [], applied: 0, blocked: 0 });

    const prisma = await getPrisma();

    const role = await requireMembership(prisma, biz, sub);
    if (!role) return json(403, { ok: false, error: "Forbidden (not a member of this business)" });

    const acctOk = await requireAccountInBusiness(prisma, biz, acct);
    if (!acctOk) return json(404, { ok: false, error: "Account not found in this business" });

    if (!canWrite(role)) {
      return json(403, { ok: false, error: "Insufficient permissions" });
    }

    const az = await authorizeWrite(prisma, {
      businessId: biz,
      scopeAccountId: acct,
      actorUserId: sub,
      actorRole: role,
      actionKey: "category.review.bulk.apply",
      requiredLevel: "FULL",
      endpointForLog: "POST /v1/businesses/{businessId}/accounts/{accountId}/entries/apply-category-batch",
    });

    if (!az.allowed) {
      return json(403, {
        ok: false,
        error: "Policy denied",
        code: "POLICY_DENIED",
        actionKey: "category.review.bulk.apply",
        requiredLevel: az.requiredLevel,
        policyValue: az.policyValue,
        policyKey: az.policyKey,
      });
    }

    const entryIds: string[] = Array.from(new Set(items.map((x: ApplyItem) => x.entryId)));
    const suggestionApplyEntryIds = new Set(
      items
        .filter((x: ApplyItem) => !!String(x.suggested_category_id ?? "").trim())
        .map((x: ApplyItem) => x.entryId)
    );

    const rows = await prisma.entry.findMany({
      where: {
        business_id: biz,
        account_id: acct,
        id: { in: entryIds },
        deleted_at: null,
      },
      select: {
        id: true,
        date: true,
        payee: true,
        memo: true,
        amount_cents: true,
        type: true,
        category_id: true,
        updated_at: true,
      },
    });

    const entryById = new Map<string, any>();
    for (const r of rows) {
      const id = String(r?.id ?? "").trim();
      if (!id) continue;
      entryById.set(id, r);
    }

    // Validate categories exist (and not archived) for this business
    const isUuid = (s: string) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(s ?? "").trim());

    const catIdsRaw = Array.from(new Set(items.map((x) => x.category_id).filter(Boolean)));
    const catIds = catIdsRaw.filter((id) => isUuid(String(id)));

    const catRows = catIds.length
      ? await prisma.category.findMany({
          where: { business_id: biz, id: { in: catIds }, archived_at: null },
          select: { id: true, name: true },
        })
      : [];

    const validCat = new Set<string>(catRows.map((c: any) => String(c?.id ?? "").trim()).filter(Boolean));

    const suggestionItems = rows
      .filter((r: any) => suggestionApplyEntryIds.has(String(r?.id ?? "").trim()))
      .map((r: any) => ({
        kind: "ENTRY" as const,
        id: String(r?.id ?? "").trim(),
        date: normalizeToYmd(r?.date) ?? undefined,
        amount_cents: r?.amount_cents,
        payee_or_name: String(r?.payee ?? ""),
        memo: String(r?.memo ?? ""),
      }))
      .filter((r) => !!r.id);

    const currentSuggestions = suggestionItems.length
      ? await computeCategorySuggestionsForItems({
          prisma,
          businessId: biz,
          accountId: acct,
          items: suggestionItems,
          limitPerItem: 3,
          includeAiFallback: false,
        })
      : { suggestionsById: {} as Record<string, any[]> };

    const boundary = await prisma.closedPeriod.findFirst({
      where: { business_id: biz }, orderBy: { month: "desc" }, select: { month: true },
    });
    const seen = new Set<string>();
    const results: any[] = [];
    let applied = 0;
    let blocked = 0;

    for (const it of items) {
      const entryId = it.entryId;
      const categoryId = it.category_id;

      if (!entryById.has(entryId)) {
        results.push({ entryId, ok: false, code: "NOT_FOUND", error: "Entry not found" });
        blocked++;
        continue;
      }

      if (!categoryId || !isUuid(categoryId) || !validCat.has(categoryId)) {
        results.push({ entryId, ok: false, code: "INVALID_CATEGORY", error: "Invalid category" });
        blocked++;
        continue;
      }

      const suggestedCategoryId = String(it.suggested_category_id ?? "").trim();
      if (suggestedCategoryId) {
        const topSuggestion = (currentSuggestions.suggestionsById?.[entryId] ?? [])[0] ?? null;
        const topSuggestionAny: any = topSuggestion;
        const topCategoryId = String(topSuggestionAny?.category_id ?? topSuggestionAny?.categoryId ?? "").trim();

        if (!topSuggestion || !topCategoryId) {
          results.push({
            entryId,
            ok: false,
            code: "SUGGESTION_UNAVAILABLE",
            error: "No current category suggestion is available for this entry.",
          });
          blocked++;
          continue;
        }

        if (!isBulkSafeCategorySuggestion(topSuggestion, 0)) {
          results.push({
            entryId,
            ok: false,
            code: "UNSAFE_SUGGESTION",
            error: "This category suggestion needs manual review before applying.",
            suggested_category_id: topCategoryId,
            confidence: topSuggestion.confidence,
            confidence_tier: topSuggestion.confidence_tier,
          });
          blocked++;
          continue;
        }

        if (categoryId !== topCategoryId) {
          results.push({
            entryId,
            ok: false,
            code: "SUGGESTION_MISMATCH",
            error: "Requested category does not match the current top category suggestion.",
            suggested_category_id: topCategoryId,
            confidence: topSuggestion.confidence,
            confidence_tier: topSuggestion.confidence_tier,
          });
          blocked++;
          continue;
        }
      }

      const existingEntry = entryById.get(entryId);
      const day = normalizeToYmd(existingEntry.date);
      if (!day || !isCalendarDay(day) || (boundary && day.slice(0, 7) <= boundary.month)) {
        results.push({ entryId, ok: false, code: "CLOSED_PERIOD", error: "Check the date and closed period." });
        blocked++;
        continue;
      }
      if (seen.has(entryId)) {
        results.push({ entryId, ok: false, code: "DUPLICATE_REQUEST", error: "Already included in this batch." });
        blocked++;
        continue;
      }
      seen.add(entryId);
      try {
        const version = entryVersion(existingEntry.updated_at);
        const changed = await prisma.entry.updateMany({
          where: { id: entryId, business_id: biz, account_id: acct, deleted_at: null,
            category_id: existingEntry.category_id, updated_at: version.where },
          data: { category_id: categoryId, updated_at: version.next },
        });
        if (changed.count !== 1) {
          results.push({ entryId, ok: false, code: "ENTRY_CHANGED", error: "Entry changed. Refresh to review." });
          blocked++;
          continue;
        }
        let feedbackSaved = true;
        try {
          await writeCategoryMemoryFeedback({
            prisma,
            business_id: biz,
            entry: {
              id: existingEntry.id,
              payee: existingEntry.payee,
              memo: existingEntry.memo,
              amount_cents: existingEntry.amount_cents,
              type: existingEntry.type,
            },
            selected_category_id: categoryId,
            suggested_category_id: it.suggested_category_id ?? null,
          });
        } catch { feedbackSaved = false; }
        applied++;
        results.push({ entryId, ok: true, feedbackSaved });
      } catch (e: any) {
        results.push({ entryId, ok: false, code: "UPDATE_FAILED", error: e?.message ?? "Update failed" });
        blocked++;
      }
    }

    // Single activity log (bulk)
    try {
      await logActivity(prisma, {
        businessId: biz,
        actorUserId: sub,
        scopeAccountId: acct,
        eventType: "CATEGORY_REVIEW_BULK_APPLY" as any,
        payloadJson: { applied, blocked, count: items.length },
      });
    } catch {
      // non-fatal
    }

    const blockedByCode: Record<string, number> = {};
    for (const r of results) {
      if (r?.ok === true) continue;
      const code = String(r?.code ?? "BLOCKED").trim() || "BLOCKED";
      blockedByCode[code] = (blockedByCode[code] ?? 0) + 1;
    }

    return json(200, { ok: true, results, applied, blocked, blockedByCode });
  }

  const claims = getClaims(event);
  const sub = claims.sub as string | undefined;
  if (!sub) return json(401, { ok: false, error: "Unauthorized" });

  const { businessId = "", accountId = "", entryId = "" } = pp(event);
  const biz = businessId.toString().trim();
  const acct = accountId.toString().trim();
  const ent = entryId.toString().trim();

  if (!biz || !acct) return json(400, { ok: false, error: "Missing businessId/accountId" });

  const prisma = await getPrisma();
  const role = await requireMembership(prisma, biz, sub);
  if (!role) return json(403, { ok: false, error: "Forbidden (not a member of this business)" });

  const acctOk = await requireAccountInBusiness(prisma, biz, acct);
  if (!acctOk) return json(404, { ok: false, error: "Account not found in this business" });

  // -------------------------
  // Merge duplicate entries (CPA-safe)
  // POST /v1/businesses/{businessId}/accounts/{accountId}/entries/{entryId}/merge
  //
  // Rules:
  // - Survivor amount NEVER changes
  // - Duplicate is soft-deleted (deleted_at set)
  // - Preserve an active match on the survivor
  // - Permit an exact one-to-one matched bank replay by voiding only the
  //   duplicate match and hiding only the duplicate bank row
  // - Block ambiguous matches, active AP applications, transfers, and
  //   genuinely different source transactions
  // - Log MERGE_ENTRY activity event
  // -------------------------
  const isMergeEntry =
    event?.routeKey === "POST /v1/businesses/{businessId}/accounts/{accountId}/entries/{entryId}/merge";

  if (isMergeEntry) {
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });

    let body: any = {};
    try {
      body = event?.body ? JSON.parse(event.body) : {};
    } catch {
      body = {};
    }

    const duplicate_entry_id = String(body?.duplicate_entry_id ?? body?.duplicateEntryId ?? "").trim();
    const reason = String(body?.reason ?? "").trim() || null;

    if (!ent || !duplicate_entry_id) return json(400, { ok: false, error: "duplicate_entry_id is required" });
    if (duplicate_entry_id === ent) return json(400, { ok: false, error: "Cannot merge an entry into itself" });

    // Load both entries (must exist, same scope, not deleted)
    const [survivor, dup] = await Promise.all([
      prisma.entry.findFirst({
        where: { id: ent, business_id: biz, account_id: acct, deleted_at: null },
        select: {
          id: true,
          date: true,
          transfer_id: true,
          sourceUploadId: true,
          sourceBankTransactionId: true,
        },
      }),
      prisma.entry.findFirst({
        where: { id: duplicate_entry_id, business_id: biz, account_id: acct, deleted_at: null },
        select: {
          id: true,
          date: true,
          transfer_id: true,
          sourceUploadId: true,
          sourceBankTransactionId: true,
        },
      }),
    ]);

    if (!survivor || !dup) return json(404, { ok: false, error: "Entry not found" });

    // Closed period enforcement (both)
    const cp1 = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: survivor.date });
    if (!cp1.ok) return cp1.response;

    const cp2 = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: dup.date });
    if (!cp2.ok) return cp2.response;

    // Decide survivor/duplicate using source-linkage-aware rules.
    // Valid duplicate merge is allowed when only one entry has source linkage:
    // keep the linked entry, merge/delete the unlinked duplicate.
    const sUpload = survivor.sourceUploadId ?? null;
    const dUpload = dup.sourceUploadId ?? null;

    const sBank = survivor.sourceBankTransactionId ?? null;
    const dBank = dup.sourceBankTransactionId ?? null;

    const sTransfer = survivor.transfer_id ?? null;
    const dTransfer = dup.transfer_id ?? null;

    const hasSourceLinkage = (row: { sourceUploadId: string | null; sourceBankTransactionId: string | null }) =>
      !!(row.sourceUploadId ?? row.sourceBankTransactionId);

    const survivorHasSourceLinkage = hasSourceLinkage(survivor);
    const duplicateHasSourceLinkage = hasSourceLinkage(dup);

    let survivorEntryId = ent;
    let duplicateEntryId = duplicate_entry_id;

    if (sTransfer !== dTransfer) {
      return json(409, {
        ok: false,
        code: "MERGE_BLOCKED",
        error: "Entries differ in transfer linkage; merge blocked.",
        reason: "SOURCE_MISMATCH",
      });
    }

    if (!survivorHasSourceLinkage && duplicateHasSourceLinkage) {
      survivorEntryId = duplicate_entry_id;
      duplicateEntryId = ent;
    }

    const effectiveSurvivor = survivorEntryId === ent ? survivor : dup;
    const effectiveDuplicate = duplicateEntryId === ent ? survivor : dup;
    const survivorBankId = effectiveSurvivor.sourceBankTransactionId ?? null;
    const duplicateBankId = effectiveDuplicate.sourceBankTransactionId ?? null;
    const survivorUploadId = effectiveSurvivor.sourceUploadId ?? null;
    const duplicateUploadId = effectiveDuplicate.sourceUploadId ?? null;

    const bothHaveSourceLinkage = hasSourceLinkage(effectiveSurvivor) && hasSourceLinkage(effectiveDuplicate);
    const sameSourceLinkage =
      survivorUploadId === duplicateUploadId && survivorBankId === duplicateBankId;

    let exactBankReplay = false;
    if (bothHaveSourceLinkage && !sameSourceLinkage && survivorBankId && duplicateBankId) {
      const bankRows = await prisma.bankTransaction.findMany({
        where: {
          id: { in: [survivorBankId, duplicateBankId] },
          business_id: biz,
          account_id: acct,
        },
        select: {
          id: true,
          posted_date: true,
          amount_cents: true,
          name: true,
          iso_currency_code: true,
        },
      });
      const survivorBank = bankRows.find((row: any) => String(row.id) === String(survivorBankId));
      const duplicateBank = bankRows.find((row: any) => String(row.id) === String(duplicateBankId));
      const normalizeBankName = (value: any) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
      const sameCurrency =
        !survivorBank?.iso_currency_code ||
        !duplicateBank?.iso_currency_code ||
        String(survivorBank.iso_currency_code) === String(duplicateBank.iso_currency_code);
      exactBankReplay = !!survivorBank && !!duplicateBank
        && normalizeToYmd(survivorBank.posted_date) === normalizeToYmd(duplicateBank.posted_date)
        && String(survivorBank.amount_cents) === String(duplicateBank.amount_cents)
        && normalizeBankName(survivorBank.name) === normalizeBankName(duplicateBank.name)
        && sameCurrency;
    }

    if (bothHaveSourceLinkage && !sameSourceLinkage && !exactBankReplay) {
      return json(409, {
        ok: false,
        code: "MERGE_BLOCKED",
        error: "Entries have competing source linkage; merge blocked.",
        reason: "SOURCE_MISMATCH",
      });
    }

    const activeMatchLinks = await prisma.matchGroupEntry.findMany({
      where: {
        business_id: biz,
        account_id: acct,
        entry_id: { in: [survivorEntryId, duplicateEntryId] },
        matchGroup: { status: "ACTIVE", voided_at: null },
      },
      select: { entry_id: true, match_group_id: true },
    });

    const duplicateMatchLinks = activeMatchLinks.filter(
      (row: any) => String(row.entry_id) === String(duplicateEntryId),
    );
    let duplicateMatchGroupId: string | null = null;
    let duplicateMatchedBankId: string | null = null;

    if (duplicateMatchLinks.length > 0) {
      if (!exactBankReplay || duplicateMatchLinks.length !== 1 || !duplicateBankId) {
        return json(409, {
          ok: false,
          code: "MERGE_BLOCKED",
          error: "The duplicate entry has an active reconciliation that cannot be merged safely.",
          reason: "RECONCILED",
        });
      }

      duplicateMatchGroupId = String(duplicateMatchLinks[0].match_group_id);
      const [groupEntries, groupBanks] = await Promise.all([
        prisma.matchGroupEntry.findMany({
          where: { business_id: biz, account_id: acct, match_group_id: duplicateMatchGroupId },
          select: { entry_id: true },
        }),
        prisma.matchGroupBank.findMany({
          where: { business_id: biz, account_id: acct, match_group_id: duplicateMatchGroupId },
          select: { bank_transaction_id: true },
        }),
      ]);
      duplicateMatchedBankId = String(groupBanks[0]?.bank_transaction_id ?? "").trim() || null;
      const simpleDuplicateMatch =
        groupEntries.length === 1
        && String(groupEntries[0]?.entry_id ?? "") === String(duplicateEntryId)
        && groupBanks.length === 1
        && duplicateMatchedBankId === String(duplicateBankId);
      if (!simpleDuplicateMatch) {
        return json(409, {
          ok: false,
          code: "MERGE_BLOCKED",
          error: "The duplicate entry belongs to a multi-row or mismatched reconciliation.",
          reason: "RECONCILED",
        });
      }
    }

    const duplicateBankToRemoveId = exactBankReplay ? duplicateBankId : null;

    // Block if either entry has active AP applications
    const activeApps = await prisma.billPaymentApplication.count({
      where: {
        business_id: biz,
        account_id: acct,
        entry_id: { in: [survivorEntryId, duplicateEntryId] },
        is_active: true,
      },
    });

    if (activeApps > 0) {
      return json(409, {
        ok: false,
        code: "MERGE_BLOCKED",
        error: "Entry has active AP applications; merge blocked.",
        reason: "AP_APPLIED",
      });
    }

    // Transaction: record merge + soft delete duplicate + activity log
    const mergeId = randomUUID();
    await prisma.$transaction(async (tx: any) => {
      const now = new Date();

      if (duplicateMatchGroupId) {
        const voided = await tx.matchGroup.updateMany({
          where: {
            id: duplicateMatchGroupId,
            business_id: biz,
            account_id: acct,
            status: "ACTIVE",
            voided_at: null,
          },
          data: {
            status: "VOIDED",
            voided_at: now,
            voided_by_user_id: sub,
            void_reason: reason ?? "Duplicate bank replay merged",
          },
        });
        if (Number(voided?.count ?? 0) !== 1) {
          throw new Error("The duplicate reconciliation changed before the merge completed.");
        }

      }

      await tx.bankMatch.updateMany({
        where: { business_id: biz, entry_id: duplicateEntryId, voided_at: null },
        data: { voided_at: now, voided_by_user_id: sub },
      });

      if (duplicateBankToRemoveId) {
        const removedBank = await tx.bankTransaction.updateMany({
          where: {
            id: duplicateBankToRemoveId,
            business_id: biz,
            account_id: acct,
          },
          data: {
            is_removed: true,
            removed_at: now,
            source_removed_at: now,
            source_removal_code: "DUPLICATE_ENTRY_MERGE",
            updated_at: now,
          },
        });
        if (Number(removedBank?.count ?? 0) !== 1) {
          throw new Error("The duplicate bank transaction changed before the merge completed.");
        }
      }

      await tx.entryMerge.create({
        data: {
          id: mergeId,
          business_id: biz,
          account_id: acct,
          survivor_entry_id: survivorEntryId,
          merged_entry_id: duplicateEntryId,
          reason,
          actor_user_id: sub,
        },
      });

      // Soft-delete ONLY the duplicate. Survivor remains unchanged.
      const deleted = await tx.entry.updateMany({
        where: { id: duplicateEntryId, business_id: biz, account_id: acct, deleted_at: null },
        data: { deleted_at: now, updated_at: now },
      });
      if (Number(deleted?.count ?? 0) !== 1) {
        throw new Error("The duplicate entry changed before the merge completed.");
      }

      // Resolve duplicate issues for both entries (so Issues UI clears immediately)
      await tx.entryIssue.updateMany({
        where: {
          business_id: biz,
          account_id: acct,
          entry_id: { in: [survivorEntryId, duplicateEntryId] },
          issue_type: "DUPLICATE",
          status: "OPEN",
        },
        data: { status: "RESOLVED", resolved_at: now, updated_at: now },
      });

      await logActivity(tx, {
        businessId: biz,
        actorUserId: sub,
        scopeAccountId: acct,
        eventType: "MERGE_ENTRY",
        payloadJson: {
          account_id: acct,
          survivor_entry_id: survivorEntryId,
          merged_entry_id: duplicateEntryId,
          reason,
          duplicate_match_group_id: duplicateMatchGroupId,
          duplicate_bank_transaction_id: duplicateBankToRemoveId,
        },
      });
    });

    return json(200, {
      ok: true,
      merge_id: mergeId,
      survivor_entry_id: survivorEntryId,
      deleted_entry_id: duplicateEntryId,
      voided_match_group_id: duplicateMatchGroupId,
      removed_bank_transaction_id: duplicateBankToRemoveId,
    });
  }

  // POST /entries/{entryId}/unmatch-and-delete
  // Guided matched-entry delete: void a single active match group, then soft-delete the entry.
  if (method === "POST" && ent && path?.endsWith("/unmatch-and-delete")) {
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });

    let body: any = {};
    try {
      body = event?.body ? JSON.parse(event.body) : {};
    } catch {
      return json(400, { ok: false, error: "Invalid JSON body" });
    }

    if (body?.hardDelete === true || body?.permanent === true) {
      return json(400, {
        ok: false,
        code: "HARD_DELETE_NOT_ALLOWED",
        error: "Hard delete is not allowed for matched entries.",
      });
    }

    if (body?.confirmUnmatchAndDelete !== true) {
      return json(400, {
        ok: false,
        code: "CONFIRMATION_REQUIRED",
        error: "Explicit confirmation is required to unmatch and delete this entry.",
      });
    }

    const az = await authorizeWrite(prisma, {
      businessId: biz,
      scopeAccountId: acct,
      actorUserId: sub,
      actorRole: role,
      actionKey: "reconcile.matchGroup.void",
      requiredLevel: "FULL",
      endpointForLog:
        "POST /v1/businesses/{businessId}/accounts/{accountId}/entries/{entryId}/unmatch-and-delete",
    });

    if (!az.allowed) {
      return json(403, {
        ok: false,
        error: "Policy denied",
        code: "POLICY_DENIED",
        actionKey: "reconcile.matchGroup.void",
        requiredLevel: az.requiredLevel,
        policyValue: az.policyValue,
        policyKey: az.policyKey,
      });
    }

    const activeApps = await prisma.billPaymentApplication.count({
      where: { business_id: biz, account_id: acct, entry_id: ent, is_active: true },
    });
    if (activeApps > 0) {
      return json(409, { ok: false, error: "APPLIED_PAYMENT_IMMUTABLE" });
    }

    const existing = await prisma.entry.findFirst({
      where: { id: ent, business_id: biz, account_id: acct, deleted_at: null },
      select: {
        id: true,
        date: true,
        payee: true,
        amount_cents: true,
        method: true,
        category_id: true,
      },
    });
    if (!existing) return json(404, { ok: false, error: "Entry not found" });

    const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: existing.date });
    if (!cp.ok) return cp.response;

    const activeLinks = await prisma.matchGroupEntry.findMany({
      where: {
        business_id: biz,
        account_id: acct,
        entry_id: ent,
        matchGroup: { status: "ACTIVE", voided_at: null },
      },
      select: { match_group_id: true, matched_amount_cents: true },
    });

    const activeGroupIds = Array.from(
      new Set(activeLinks.map((row: any) => String(row?.match_group_id ?? "").trim()).filter(Boolean))
    );

    if (activeGroupIds.length === 0) {
      return json(409, {
        ok: false,
        code: "ENTRY_NOT_ACTIVE_MATCHED",
        error: "Entry is not actively matched.",
      });
    }

    if (activeGroupIds.length !== 1) {
      return json(409, {
        ok: false,
        code: "MATCHED_DELETE_AMBIGUOUS",
        error: "Entry has multiple active match groups. Review in Reconcile before deleting.",
      });
    }

    const matchGroupId = activeGroupIds[0];

    const [groupRow, groupEntries, groupBanks] = await Promise.all([
      prisma.matchGroup.findFirst({
        where: { id: matchGroupId, business_id: biz, account_id: acct, status: "ACTIVE", voided_at: null },
        select: { id: true, status: true },
      }),
      prisma.matchGroupEntry.findMany({
        where: { business_id: biz, account_id: acct, match_group_id: matchGroupId },
        select: { entry_id: true, matched_amount_cents: true },
      }),
      prisma.matchGroupBank.findMany({
        where: { business_id: biz, account_id: acct, match_group_id: matchGroupId },
        select: { bank_transaction_id: true, matched_amount_cents: true },
      }),
    ]);

    if (!groupRow) {
      return json(409, {
        ok: false,
        code: "MATCH_GROUP_NOT_ACTIVE",
        error: "The match group is no longer active.",
      });
    }

    if (
      groupEntries.length !== 1 ||
      String(groupEntries[0]?.entry_id ?? "") !== ent ||
      groupBanks.length !== 1
    ) {
      return json(409, {
        ok: false,
        code: "MATCHED_DELETE_AMBIGUOUS",
        error: "This match affects multiple rows. Review in Reconcile before deleting.",
      });
    }

    const bankTransactionId = String(groupBanks[0]?.bank_transaction_id ?? "").trim();
    const bankRow = bankTransactionId
      ? await prisma.bankTransaction.findFirst({
          where: { id: bankTransactionId, business_id: biz, account_id: acct },
          select: { id: true, posted_date: true, name: true, amount_cents: true },
        })
      : null;

    if (!bankRow) {
      return json(409, {
        ok: false,
        code: "MATCHED_BANK_TRANSACTION_NOT_FOUND",
        error: "Matched bank transaction could not be found.",
      });
    }

    const reason =
      String(body?.reason ?? "").trim() ||
      "Guided ledger delete: unmatch bank transaction and soft-delete ledger entry";

    try {
      await prisma.$transaction(async (tx: any) => {
        const now = new Date();

        const voided = await tx.matchGroup.updateMany({
          where: {
            id: matchGroupId,
            business_id: biz,
            account_id: acct,
            status: "ACTIVE",
            voided_at: null,
          },
          data: {
            status: "VOIDED",
            voided_at: now,
            voided_by_user_id: sub,
            void_reason: reason,
          },
        });

        if (Number(voided?.count ?? 0) !== 1) {
          throw new Error("The match group is no longer active.");
        }

        // The bank row must return to the unmatched queue after the entry is
        // deleted, even if an earlier Plaid removal/rekey had hidden it.
        await tx.bankTransaction.updateMany({
          where: {
            id: bankTransactionId,
            business_id: biz,
            account_id: acct,
          },
          data: {
            is_removed: false,
            removed_at: null,
            updated_at: now,
          },
        });

        await tx.bankMatch.updateMany({
          where: {
            business_id: biz,
            entry_id: ent,
            voided_at: null,
          },
          data: {
            voided_at: now,
            voided_by_user_id: sub,
          },
        });

        const deleted = await tx.entry.updateMany({
          where: {
            id: ent,
            business_id: biz,
            account_id: acct,
            deleted_at: null,
          },
          data: {
            deleted_at: now,
            updated_at: now,
          },
        });

        if (Number(deleted?.count ?? 0) !== 1) {
          throw new Error("Entry could not be deleted.");
        }

        await logActivity(tx, {
          businessId: biz,
          actorUserId: sub,
          scopeAccountId: acct,
          eventType: "RECONCILE_MATCH_GROUP_VOIDED" as any,
          payloadJson: { match_group_id: matchGroupId, reason, entry_id: ent, bank_transaction_id: bankTransactionId },
        });

        await logActivity(tx, {
          businessId: biz,
          actorUserId: sub,
          scopeAccountId: acct,
          eventType: "LEDGER_ENTRY_UNMATCH_AND_DELETE" as any,
          payloadJson: { account_id: acct, entry_id: ent, match_group_id: matchGroupId, bank_transaction_id: bankTransactionId },
        });
      });
    } catch (e: any) {
      return json(409, {
        ok: false,
        code: "MATCHED_DELETE_FAILED",
        error: e?.message ?? "Matched entry could not be unmatched and deleted.",
      });
    }

    return json(200, {
      ok: true,
      deleted: true,
      entry_id: ent,
      match_group_id: matchGroupId,
      voided_match_group_id: matchGroupId,
      bank_transaction_unmatched: true,
      entry: {
        id: existing.id,
        date: normalizeToYmd(existing.date),
        payee: existing.payee ?? null,
        amount_cents: centsToString(existing.amount_cents),
        method: existing.method ?? null,
        category_id: existing.category_id ?? null,
      },
      bank_transaction: {
        id: bankRow.id,
        date: normalizeToYmd(bankRow.posted_date),
        name: bankRow.name ?? null,
        amount_cents: centsToString(bankRow.amount_cents),
      },
    });
  }

  if (method === "GET" && !await canReadFeatures(prisma, biz, String(role), ["ledger"])) return json(403, { ok: false, error: "This role cannot view the ledger." });

  // GET /entries
  if (method === "GET" && path?.includes(`/v1/businesses/${biz}/accounts/${acct}/entries`)) {
    const q = qs(event);
    const includeDeleted = q.include_deleted === "true";
    const limitRaw = q.limit ?? "200";
    const limit = Math.max(1, Math.min(200, Number(limitRaw) || 200));
    const cursor = parseEntriesCursor(q.cursor);

    const dateFromStr = q.date_from ? String(q.date_from).trim() : "";
    const dateToStr = q.date_to ? String(q.date_to).trim() : "";
    if ((dateFromStr && !isCalendarDay(dateFromStr)) || (dateToStr && !isCalendarDay(dateToStr))) {
      return json(400, { ok: false, error: "Choose valid calendar dates for the ledger range." });
    }
    if (dateFromStr && dateToStr && dateFromStr > dateToStr) {
      return json(400, { ok: false, error: "date_from must not be after date_to" });
    }
    const dateWhere = {
      ...(dateFromStr ? { gte: new Date(dateFromStr + "T00:00:00Z") } : {}),
      ...(dateToStr ? { lte: new Date(dateToStr + "T00:00:00Z") } : {}),
    };

    const search = String(q.search ?? q.q ?? q.payee ?? "").trim();
    const categoryId = String(q.category_id ?? q.categoryId ?? "").trim();
    const uncategorizedOnly = ["true", "1", "yes"].includes(String(q.uncategorized ?? "").trim().toLowerCase());
    // Needs-Reconcile queue: return only entries that are NOT in an active match
    // group (i.e. still awaiting reconciliation). Lets the Ledger show the whole
    // unmatched queue in one query instead of paging through all history.
    const unmatchedOnly = ["true", "1", "yes"].includes(String(q.unmatched_only ?? q.unmatchedOnly ?? "").trim().toLowerCase());
    const excludeOpening = ["true", "1", "yes"].includes(String(q.exclude_opening ?? q.excludeOpening ?? "").trim().toLowerCase());
    const statusFilter = String(q.status ?? "").trim();
    const statusValues = statusFilter
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    const whereBase: any = {
      business_id: biz,
      ...(q.entryId ? { id: String(q.entryId) } : {}),
      account_id: acct,
      ...(includeDeleted ? {} : { deleted_at: null }),

      // Optional filters (used by Vendors/AP payment picker and Ledger; always scoped)
      ...(q.type
        ? { type: { in: String(q.type).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) } }
        : {}),
      ...(q.vendorId ? { vendor_id: String(q.vendorId).trim() } : {}),
      ...(uncategorizedOnly ? { category_id: null } : categoryId ? { category_id: categoryId } : {}),
      ...(unmatchedOnly
        ? { matchGroupEntries: { none: { matchGroup: { status: "ACTIVE" } } } }
        : {}),
      ...(statusValues.length
        ? { status: { in: statusValues } }
        : {}),
      ...(Object.keys(dateWhere).length ? { date: dateWhere } : {}),
      ...(excludeOpening
        ? {
            NOT: [
              { payee: { startsWith: "opening balance", mode: "insensitive" } },
            ],
          }
        : {}),
      ...(search
        ? {
            OR: [
              { payee: { contains: search, mode: "insensitive" } },
              { memo: { contains: search, mode: "insensitive" } },
              { checkPayment: { is: { confirmed_at: { not: null }, check_number: { contains: search } } } },
            ],
          }
        : {}),
    };

    const where = cursor
      ? {
          AND: [
            whereBase,
            {
              OR: [
                { date: { lt: cursor.date } },
                { date: cursor.date, created_at: { lt: cursor.created_at } },
                { date: cursor.date, created_at: cursor.created_at, id: { lt: cursor.id } },
              ],
            },
          ],
        }
      : whereBase;

    // PERF: previously this fetched ALL active entries for the account just
    // to compute running balance per row. For large accounts that's a 5k+
    // row scan on every page request. Replaced with:
    //   - one tiny findFirst to detect a "real" Opening Balance entry
    //     anywhere in the account (controls the seed)
    //   - one aggregate SUM scoped to entries strictly older than the
    //     oldest row on the page (the cumulative-before-page balance)
    // Walking the page itself supplies the rest. Same math, way less data.
    const [rowsPlusOne, totalCount, accountForBalance, realOpeningRow] = await Promise.all([
      prisma.entry.findMany({
        where,
        orderBy: [{ date: "desc" }, { created_at: "desc" }, { id: "desc" }],
        take: limit + 1,
        include: { checkPayment: { select: { id: true, confirmed_at: true, check_number: true } } },
      }),
      prisma.entry.count({ where: whereBase }),
      prisma.account.findFirst({
        where: { id: acct, business_id: biz },
        select: { opening_balance_cents: true },
      }),
      prisma.entry.findFirst({
        where: {
          business_id: biz,
          account_id: acct,
          deleted_at: null,
          // Matches isOpeningLikePayee: case-insensitive prefix "opening balance".
          payee: { startsWith: "Opening Balance", mode: "insensitive" },
        },
        select: { id: true },
      }),
    ]);

    const hasMore = rowsPlusOne.length > limit;
    const rows = hasMore ? rowsPlusOne.slice(0, limit) : rowsPlusOne;
    const nextCursor = hasMore && rows.length ? encodeEntriesCursor(rows[rows.length - 1]) : null;

    const hasRealOpening = !!realOpeningRow;
    const openingSeed = hasRealOpening
      ? 0n
      : BigInt(String(accountForBalance?.opening_balance_cents ?? 0));

    const runningBalanceByEntryId = new Map<string, bigint>();

    // Compute running balance only for rows on this page.
    // page-asc = page rows reversed to ascending order.
    const pageAsc = rows.slice().sort((a: any, b: any) => {
      const ak = entrySortKey(a);
      const bk = entrySortKey(b);
      if (ak[0] !== bk[0]) return ak[0] - bk[0];
      if (ak[1] !== bk[1]) return ak[1] - bk[1];
      return ak[2] < bk[2] ? -1 : ak[2] > bk[2] ? 1 : 0;
    });

    const oldestOnPage = pageAsc[0] ?? null;
    let beforePageSum = 0n;
    if (oldestOnPage) {
      // Sum non-deleted entries with sort key STRICTLY less than oldestOnPage.
      const agg = await prisma.entry.aggregate({
        where: {
          business_id: biz,
          account_id: acct,
          deleted_at: null,
          OR: [
            { date: { lt: oldestOnPage.date } },
            {
              AND: [
                { date: oldestOnPage.date },
                { created_at: { lt: oldestOnPage.created_at } },
              ],
            },
            {
              AND: [
                { date: oldestOnPage.date },
                { created_at: oldestOnPage.created_at },
                { id: { lt: String(oldestOnPage.id) } },
              ],
            },
          ],
        },
        _sum: { amount_cents: true },
      });
      const summed = agg._sum?.amount_cents ?? 0n;
      beforePageSum = typeof summed === "bigint" ? summed : BigInt(String(summed));
    }

    let running = openingSeed + beforePageSum;
    for (const row of pageAsc) {
      // Deleted rows must not contribute to running balance (matches the
      // previous algorithm, which iterated active-only rows). When the
      // user has include_deleted=true, deleted rows are present in the
      // page for audit display but their per-row running_balance_cents
      // is null in the response (see e.deleted_at check below).
      if ((row as any)?.deleted_at) continue;
      running += BigInt(String(row?.amount_cents ?? 0));
      runningBalanceByEntryId.set(String(row.id), running);
    }

    // Durable transfer display fields (no frontend session maps):
    // IMPORTANT: derive other account from the transfer record (not from entry legs),
    // so display remains correct even if one leg is missing in legacy data.
    const transferIds: string[] = Array.from(
      new Set<string>(
        rows
          .map((r: any) => r.transfer_id)
          .filter((x: any) => !!x)
          .map((x: any) => String(x))
      )
    );

    const transferDisplayById = new Map<
      string,
      { other_account_id: string; other_account_name: string; direction: "IN" | "OUT" }
    >();

    if (transferIds.length > 0) {
      const transfers = await prisma.transfer.findMany({
        where: { business_id: biz, id: { in: transferIds } },
        select: { id: true, from_account_id: true, to_account_id: true },
      });

      const transferById = new Map<string, { from: string; to: string }>();
      for (const t of transfers) {
        transferById.set(String(t.id), { from: String(t.from_account_id), to: String(t.to_account_id) });
      }

      const accountIds = Array.from(
        new Set(
          transfers.flatMap((t: any) => [String(t.from_account_id), String(t.to_account_id)])
        )
      );

      const acctRows = await prisma.account.findMany({
        where: { business_id: biz, id: { in: accountIds } },
        select: { id: true, name: true },
      });

      const acctNameById = new Map<string, string>();
      for (const a of acctRows) acctNameById.set(String(a.id), String(a.name));

      for (const tid of transferIds) {
        const tr = transferById.get(tid);
        if (!tr) continue;

        // other account is based on transfer endpoints
        const otherId = tr.from === acct ? tr.to : tr.from;

        // direction is relative to THIS account row (sign of amount in this account)
        const row = rows.find((r: any) => String(r.transfer_id) === tid);
        // If multiple rows share same transfer_id in this account list, direction is still correct for the row itself.
        // We'll compute direction per-row in response mapping too, but this gives a safe default.
        const amt = row ? BigInt(String(row.amount_cents)) : 0n;
        const direction: "IN" | "OUT" = amt < 0n ? "OUT" : "IN";

        transferDisplayById.set(tid, {
          other_account_id: otherId,
          other_account_name: acctNameById.get(otherId) ?? "Other account",
          direction,
        });
      }
    }

    // Category name map (include archived): map ids -> names
    const catIds = Array.from(
      new Set(
        rows
          .map((r: any) => r.category_id)
          .filter((x: any) => !!x)
          .map((x: any) => String(x))
      )
    );

    const categoryNameById = new Map<string, string>();
    if (catIds.length > 0) {
      const cats = await prisma.category.findMany({
        where: { business_id: biz, id: { in: catIds } },
        select: { id: true, name: true },
      });
      for (const c of cats) categoryNameById.set(String(c.id), String(c.name));
    }

    // Vendor name map: map vendor_ids -> names
    const vendorIds = Array.from(
      new Set(
        rows
          .map((r: any) => r.vendor_id)
          .filter((x: any) => !!x)
          .map((x: any) => String(x))
      )
    );

    const vendorNameById = new Map<string, string>();
    if (vendorIds.length > 0) {
      const vendors = await prisma.vendor.findMany({
        where: { business_id: biz, id: { in: vendorIds } },
        select: { id: true, name: true },
      });
      for (const v of vendors) vendorNameById.set(String(v.id), String(v.name));
    }

    const entriesOut = rows.map((e: any) => {
      const tid = e.transfer_id ? String(e.transfer_id) : null;
      const transferDisplay = tid ? transferDisplayById.get(tid) : null;

      return {
        id: e.id,
        business_id: e.business_id,
        account_id: e.account_id,
        date: e.date,
        payee: e.payee,
        memo: e.memo,
        amount_cents: String(e.amount_cents),
        type: e.type,
        method: e.method,
        status: e.status,

        check_id: e.checkPayment?.confirmed_at ? e.checkPayment.id : null,
        ref: e.checkPayment?.confirmed_at ? e.checkPayment.check_number : null,

        // Payment marker
        entry_kind: (e as any).entry_kind ?? "GENERAL",

        // Categories
        category_id: e.category_id,
        category_name: e.category_id
          ? categoryNameById.get(String(e.category_id)) ?? null
          : null,

        // Vendor link (persisted)
        vendor_id: (e as any).vendor_id ?? null,
        vendor_name: (e as any).vendor_id ? (vendorNameById.get(String((e as any).vendor_id)) ?? null) : null,

        // Transfers (DURABLE, BACKEND-DERIVED)
        transfer_id: e.transfer_id,
        transfer_other_account_name: transferDisplay?.other_account_name ?? null,
        transfer_other_account_id: transferDisplay?.other_account_id ?? null,
        transfer_direction:
          e.transfer_id
            ? (BigInt(String(e.amount_cents)) < 0n ? "OUT" : "IN")
            : null,

        is_adjustment: e.is_adjustment,
        created_at: e.created_at,
        updated_at: e.updated_at,
        deleted_at: e.deleted_at,
        running_balance_cents: e.deleted_at ? null : centsToString(runningBalanceByEntryId.get(String(e.id))),
      };
    });

    return json(200, {
      ok: true,
      entries: entriesOut,
      items: entriesOut,
      totalCount,
      hasMore,
      nextCursor,
      limit,
    });
  }

  // POST /entries/ap-totals (bulk AP totals for ledger badges)
  // body: { entry_ids: string[] }  (max 200)
  if (method === "POST" && path?.endsWith("/entries/ap-totals")) {
    let body: any = {};
    try {
      body = event?.body ? JSON.parse(event.body) : {};
    } catch {
      return json(400, { ok: false, error: "Invalid JSON body" });
    }

    const ids = Array.isArray(body?.entry_ids)
      ? body.entry_ids.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 200)
      : [];

    if (!ids.length) return json(400, { ok: false, error: "entry_ids required" });

    // Fetch entries (scoped) and applied sums in 2 queries (no per-row loops)
    const ents = await prisma.entry.findMany({
      where: { business_id: biz, account_id: acct, id: { in: ids } },
      select: { id: true, amount_cents: true, entry_kind: true, vendor_id: true, deleted_at: true },
    });

    const sums = await prisma.billPaymentApplication.groupBy({
      by: ["entry_id"],
      where: { business_id: biz, is_active: true, entry_id: { in: ids } },
      _sum: { applied_amount_cents: true },
    });

    const appliedByEntry = new Map<string, bigint>();
    for (const s of sums as any[]) {
      appliedByEntry.set(String(s.entry_id), BigInt(String(s._sum?.applied_amount_cents ?? 0)));
    }

    const out: Record<string, { applied_cents: string; unapplied_cents: string; amount_abs_cents: string }> = {};
    for (const e of ents as any[]) {
      const amt = BigInt(String(e.amount_cents ?? 0));
      const absAmt = amt < 0n ? -amt : amt;
      const applied = appliedByEntry.get(String(e.id)) ?? 0n;
      const unapplied = absAmt - applied;
      out[String(e.id)] = {
        amount_abs_cents: String(absAmt),
        applied_cents: String(applied),
        unapplied_cents: String(unapplied < 0n ? 0n : unapplied),
      };
    }

    return json(200, { ok: true, totals: out });
  }

  // POST /entries (create)
  if (method === "POST" && path?.endsWith("/entries")) {
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });
    if (!await requireEntryPolicy(prisma, {
      businessId: biz,
      accountId: acct,
      userId: sub,
      role,
      actionKey: "ledger.entry.create",
      endpoint: "POST /entries",
    })) {
      return json(403, { ok: false, error: "Policy denied", code: "POLICY_DENIED" });
    }

    let body: any = {};
    try {
      body = event?.body ? JSON.parse(event.body) : {};
    } catch {
      return json(400, { ok: false, error: "Invalid JSON body" });
    }

    const date = (body?.date ?? "").toString().trim(); // YYYY-MM-DD
    const payee = body?.payee ?? null;
    const memo = body?.memo ?? null;

    // Category (optional)
    const categoryIdRaw = body?.category_id ?? body?.categoryId ?? null;
    const category_id = categoryIdRaw ? categoryIdRaw.toString().trim() : null;

    // Vendor (optional)
    const vendorIdRaw = body?.vendor_id ?? body?.vendorId ?? null;
    const vendor_id = vendorIdRaw ? vendorIdRaw.toString().trim() : null;

    // Optional writeback metadata from suggestion surfaces
    const suggestedCategoryRaw = body?.suggested_category_id ?? body?.suggestedCategoryId ?? null;
    const suggested_category_id = suggestedCategoryRaw ? suggestedCategoryRaw.toString().trim() : null;

    const type = (body?.type ?? "").toString().trim();
    const methodField = body?.method ?? null;
    const status = (body?.status ?? "EXPECTED").toString().trim();
    const amountRaw = body?.amount_cents;

    if (!date) return json(400, { ok: false, error: "date is required (YYYY-MM-DD)" });
    if (!isCalendarDay(date)) return json(400, { ok: false, error: "Enter a valid calendar date (YYYY-MM-DD)" });

    // Stage 2A: closed period enforcement (409 CLOSED_PERIOD)
    const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: date });
    if (!cp.ok) return cp.response;

    if (!ENTRY_TYPES.includes(type as any)) return json(400, { ok: false, error: "Invalid type" });
    if (!ENTRY_STATUS.includes(status as any)) return json(400, { ok: false, error: "Invalid status" });

    if (type === "TRANSFER") {
      return json(400, { ok: false, error: "Use /transfers for TRANSFER entries" });
    }

    if (!Number.isFinite(Number(amountRaw))) return json(400, { ok: false, error: "amount_cents must be a number" });
    const amountIn = BigInt(Math.trunc(Number(amountRaw)));
    if (amountIn === 0n) return json(400, { ok: false, error: "amount_cents cannot be zero" });

    let amount: bigint = amountIn;

    // Enforce sign rules
    if (type === "INCOME") amount = amountIn < 0n ? -amountIn : amountIn; // +abs
    if (type === "EXPENSE") amount = amountIn > 0n ? -amountIn : amountIn; // -abs
    // ADJUSTMENT keeps sign exactly as provided (no normalization)

    // Category System v2: validate category_id (if provided) belongs to this business and is not archived.
    // This prevents bad IDs from being stored and keeps Ledger/Issues/Reports consistent.
    if (category_id) {
      const hit = await prisma.category.findFirst({
        where: { id: category_id, business_id: biz, archived_at: null },
        select: { id: true },
      });
      if (!hit) return json(400, { ok: false, error: "Invalid category" });
    }

    if (vendor_id) {
      const hit = await prisma.vendor.findFirst({
        where: { id: vendor_id, business_id: biz },
        select: { id: true },
      });
      if (!hit) return json(400, { ok: false, error: "Invalid vendor" });
    }

    const entryUuid = createOperationId("entry", biz, acct, sub, body.operation_id);
    if (!entryUuid) return json(400, { ok: false, error: "Invalid operation identifier" });
    let created;
    try {
      created = await prisma.entry.create({
        data: {
          id: entryUuid,
          business_id: biz,
          account_id: acct,
          date: new Date(date + "T00:00:00Z"),
          payee,
          memo,
          category_id,
          vendor_id,
          amount_cents: amount,
          type,
          method: methodField,
          status,
          is_adjustment: type === "ADJUSTMENT",
          adjusted_at: type === "ADJUSTMENT" ? new Date() : null,
          adjusted_by_user_id: type === "ADJUSTMENT" ? sub : null,
          deleted_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      });
    } catch (error: any) {
      if (error?.code === "P2002") return json(409, duplicateWrite);
      throw error;
    }

    let feedbackSaved = true;
    if (category_id) {
      try {
        await writeCategoryMemoryFeedback({
          prisma,
          business_id: biz,
          entry: {
            id: created.id,
            payee: created.payee,
            memo: created.memo,
            amount_cents: created.amount_cents,
            type: created.type,
          },
          selected_category_id: category_id,
          suggested_category_id,
        });
      } catch { feedbackSaved = false; }
    }

    return json(201, {
      ok: true, feedbackSaved,
      entry: {
        id: created.id,
        updated_at: created.updated_at,
        business_id: created.business_id,
        account_id: created.account_id,
        date,
        amount_cents: created.amount_cents.toString(),
        type: created.type,
        status: created.status,
        category_id: created.category_id,
      },
    });
  }

  // DELETE /entries/{entryId} (soft delete)
  if (method === "DELETE" && ent) {
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });
    if (!await requireEntryPolicy(prisma, {
      businessId: biz,
      accountId: acct,
      userId: sub,
      role,
      actionKey: "ledger.entry.delete",
      endpoint: "DELETE /entries/{entryId}",
    })) {
      return json(403, { ok: false, error: "Policy denied", code: "POLICY_DENIED" });
    }

    // AP invariant: block delete if this entry has ACTIVE bill applications.
    const activeApps = await prisma.billPaymentApplication.count({
      where: { business_id: biz, account_id: acct, entry_id: ent, is_active: true },
    });
    if (activeApps > 0) {
      return json(409, { ok: false, error: "APPLIED_PAYMENT_IMMUTABLE" });
    }

    const existing = await prisma.entry.findFirst({
      where: { id: ent, business_id: biz, account_id: acct, deleted_at: null },
      select: { date: true },
    });

    // Idempotent delete
    if (!existing) {
      const already = await prisma.entry.findFirst({
        where: { id: ent, business_id: biz, account_id: acct, deleted_at: { not: null } },
        select: { id: true },
      });
      if (already) return json(200, { ok: true, deleted: true, entry_id: ent, already_deleted: true });
      return json(404, { ok: false, error: "Entry not found" });
    }

    // Closed period enforcement
    const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: existing.date });
    if (!cp.ok) return cp.response;

    const matchSafety = await assertEntryNotActiveMatchedForDelete({
      prisma,
      businessId: biz,
      accountId: acct,
      entryId: ent,
    });
    if (!matchSafety.ok) return matchSafety.response;

    await prisma.$transaction(async (tx: any) => {
      // 1) Preserve legacy BankMatch cleanup for non-MatchGroup rows.
      await tx.bankMatch.updateMany({
        where: {
          business_id: biz,
          entry_id: ent,
          voided_at: null,
        },
        data: {
          voided_at: new Date(),
          voided_by_user_id: sub,
        },
      });

      // 2) Soft-delete the entry
      await tx.entry.updateMany({
        where: {
          id: ent,
          business_id: biz,
          account_id: acct,
          deleted_at: null,
        },
        data: {
          deleted_at: new Date(),
          updated_at: new Date(),
        },
      });
    });

    return json(200, { ok: true, deleted: true, entry_id: ent });
  }

  // POST /entries/{entryId}/restore
  if (method === "POST" && ent && path?.endsWith("/restore")) {
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });
    if (!await requireEntryPolicy(prisma, {
      businessId: biz,
      accountId: acct,
      userId: sub,
      role,
      actionKey: "ledger.entry.restore",
      endpoint: "POST /entries/{entryId}/restore",
    })) {
      return json(403, { ok: false, error: "Policy denied", code: "POLICY_DENIED" });
    }

    const existing = await prisma.entry.findFirst({
      where: { id: ent, business_id: biz, account_id: acct, deleted_at: { not: null } },
      select: { date: true },
    });
    if (!existing) return json(404, { ok: false, error: "Entry not found or not deleted" });

    // Stage 2A: closed period enforcement (409 CLOSED_PERIOD)
    const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: existing.date });
    if (!cp.ok) return cp.response;

    await prisma.entry.updateMany({
      where: {
        id: ent,
        business_id: biz,
        account_id: acct,
        deleted_at: { not: null },
      },
      data: {
        deleted_at: null,
        updated_at: new Date(),
      },
    });

    return json(200, { ok: true, restored: true, entry_id: ent });
  }

  // POST /entries/{entryId}/mark-adjustment (Phase 4D v1)
  if (method === "POST" && ent && path?.endsWith("/mark-adjustment")) {
    // Phase 6A: enforce write permission (deny-by-default)
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });

    const az = await authorizeWrite(prisma, {
      businessId: biz,
      scopeAccountId: acct,
      actorUserId: sub,
      actorRole: role,
      actionKey: "reconcile.adjustment.mark",
      requiredLevel: "FULL",
      endpointForLog: "POST /v1/businesses/{businessId}/accounts/{accountId}/entries/{entryId}/mark-adjustment",
    });

    if (!az.allowed) {
      return json(403, {
        ok: false,
        error: "Policy denied",
        code: "POLICY_DENIED",
        actionKey: "reconcile.adjustment.mark",
        requiredLevel: az.requiredLevel,
        policyValue: az.policyValue,
        policyKey: az.policyKey,
      });
    }

    let body: any = {};
    try {
      body = event?.body ? JSON.parse(event.body) : {};
    } catch {
      return json(400, { ok: false, error: "Invalid JSON body" });
    }

    const reason = (body?.reason ?? "").toString().trim();
    if (!reason) return json(400, { ok: false, error: "reason is required" });

    const existing = await prisma.entry.findFirst({
      where: { id: ent, business_id: biz, account_id: acct, deleted_at: null },
      select: { date: true },
    });
    if (!existing) return json(404, { ok: false, error: "Entry not found" });

    // Stage 2A: closed period enforcement (409 CLOSED_PERIOD)
    const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: existing.date });
    if (!cp.ok) return cp.response;

    const updated = await prisma.entry.updateMany({
      where: {
        id: ent,
        business_id: biz,
        account_id: acct,
        deleted_at: null,
      },
      data: {
        is_adjustment: true,
        type: "ADJUSTMENT",
        adjusted_at: new Date(),
        adjusted_by_user_id: sub,
        adjustment_reason: reason,
        updated_at: new Date(),
      },
    });

    if (updated.count === 0) return json(404, { ok: false, error: "Entry not found" });

    await logActivity(prisma, {
      businessId: biz,
      actorUserId: sub,
      scopeAccountId: acct,
      eventType: "RECONCILE_ENTRY_ADJUSTMENT_MARKED",
      payloadJson: { account_id: acct, entry_id: ent },
    });

    return json(200, { ok: true, entry_id: ent, isAdjustment: true });
  }

  // POST /entries/{entryId}/unmark-adjustment (Phase 6D)
  if (method === "POST" && ent && path?.endsWith("/unmark-adjustment")) {
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });

    const az = await authorizeWrite(prisma, {
      businessId: biz,
      scopeAccountId: acct,
      actorUserId: sub,
      actorRole: role,
      actionKey: "reconcile.adjustment.unmark",
      requiredLevel: "FULL",
      endpointForLog: "POST /v1/businesses/{businessId}/accounts/{accountId}/entries/{entryId}/unmark-adjustment",
    });

    if (!az.allowed) {
      return json(403, {
        ok: false,
        error: "Policy denied",
        code: "POLICY_DENIED",
        actionKey: "reconcile.adjustment.unmark",
        requiredLevel: az.requiredLevel,
        policyValue: az.policyValue,
        policyKey: az.policyKey,
      });
    }

    const existing = await prisma.entry.findFirst({
      where: { id: ent, business_id: biz, account_id: acct, deleted_at: null },
      select: { date: true, amount_cents: true },
    });
    if (!existing) return json(404, { ok: false, error: "Entry not found" });

    // Stage 2A: closed period enforcement (409 CLOSED_PERIOD)
    const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: existing.date });
    if (!cp.ok) return cp.response;

    const updated = await prisma.entry.updateMany({
      where: {
        id: ent,
        business_id: biz,
        account_id: acct,
        deleted_at: null,
      },
      data: {
        is_adjustment: false,
        type: existing.amount_cents >= 0n ? "INCOME" : "EXPENSE",
        adjusted_at: null,
        adjusted_by_user_id: null,
        adjustment_reason: null,
        updated_at: new Date(),
      },
    });

    if (updated.count === 0) return json(404, { ok: false, error: "Entry not found" });

    await logActivity(prisma, {
      businessId: biz,
      actorUserId: sub,
      scopeAccountId: acct,
      eventType: "RECONCILE_ENTRY_ADJUSTMENT_UNMARKED",
      payloadJson: { account_id: acct, entry_id: ent },
    });

    return json(200, { ok: true, entry_id: ent, isAdjustment: false });
  }

  return json(404, { ok: false, error: "Not Found", method, path });
}
