import { entryVersion } from "./lib/entryVersion";
import { isCalendarDay } from "./lib/dateOnly";
  import { getPrisma } from "./lib/db";
  import { assertNotClosedPeriod } from "./lib/closedPeriods";
  import { writeCategoryMemoryFeedback } from "./lib/categoryMemoryWriteback";
  import { authorizeWrite } from "./lib/authz";

  const ENTRY_TYPES = ["EXPENSE", "INCOME", "TRANSFER", "ADJUSTMENT"] as const;
  const ENTRY_STATUS = ["EXPECTED", "CLEARED"] as const;
  const ENTRY_KIND = ["GENERAL", "VENDOR_PAYMENT"] as const;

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

  function canWrite(role: string | null) {
    const r = (role ?? "").toString().trim().toUpperCase();
    return r === "OWNER" || r === "ADMIN" || r === "BOOKKEEPER" || r === "ACCOUNTANT";
  }

  function toIso(d: any) {
    if (!d) return null;
    try {
      return typeof d === "string" ? d : d.toISOString();
    } catch {
      return String(d);
    }
  }

  function serializeEntry(e: any) {
    return {
      id: e.id,
      business_id: e.business_id,
      account_id: e.account_id,
      date: e.date ? e.date.toISOString().slice(0, 10) : null,
      payee: e.payee ?? null,
      memo: e.memo ?? null,
      amount_cents: e.amount_cents?.toString?.() ?? String(e.amount_cents),
      type: e.type,
      method: e.method ?? null,
      status: e.status,
      entry_kind: (e as any).entry_kind ?? "GENERAL",
      deleted_at: e.deleted_at ? toIso(e.deleted_at) : null,
      created_at: toIso(e.created_at),
      updated_at: toIso(e.updated_at),
    };
  }

  function parseDateYmd(dateStr: string) {
    const s = (dateStr || "").trim();
  if (!isCalendarDay(s)) return null;
    return new Date(s + "T00:00:00.000Z");
  }

  function parseBigInt(val: any) {
    if (val === undefined) return { ok: true as const, value: undefined as any };
    try {
      return { ok: true as const, value: BigInt(val) };
    } catch {
      return { ok: false as const, value: undefined };
    }
  }

  export async function handler(event: any) {
    const method = event?.requestContext?.http?.method;
    const path = event?.requestContext?.http?.path;

    // This function is only for the update routes.
    if (method !== "PUT" && method !== "PATCH") {
      return json(404, { ok: false, error: "Not Found", method, path });
    }

    try {
      const claims = getClaims(event);
      const sub = (claims.sub as string | undefined) ?? "";
      if (!sub) return json(401, { ok: false, error: "Unauthorized" });

      const { businessId = "", accountId = "", entryId = "" } = pp(event);
      const biz = businessId.toString().trim();
      const acct = accountId.toString().trim();
      const ent = entryId.toString().trim();

      if (!biz || !acct || !ent) {
        return json(400, { ok: false, error: "Missing businessId/accountId/entryId" });
      }

      let body: any = {};
      try {
        body = event?.body ? JSON.parse(event.body) : {};
      } catch {
        return json(400, { ok: false, error: "Invalid JSON body" });
      }

      const suggestedCategoryRaw = body?.suggested_category_id ?? body?.suggestedCategoryId ?? null;
      const suggested_category_id = suggestedCategoryRaw ? String(suggestedCategoryRaw).trim() : null;
      const prisma = await getPrisma();

      // Permission checks consistent with entries.handler
      const role = await requireMembership(prisma, biz, sub);
      if (!role) return json(403, { ok: false, error: "Forbidden (not a member of this business)" });
      if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });

      const az = await authorizeWrite(prisma, {
        businessId: biz,
        scopeAccountId: acct,
        actorUserId: sub,
        actorRole: role,
        actionKey: "ledger.entry.update",
        requiredLevel: "FULL",
        endpointForLog: `${method} /v1/businesses/{businessId}/accounts/{accountId}/entries/{entryId}`,
      });
      if (!az.allowed) return json(403, { ok: false, error: "Policy denied", code: az.code ?? "POLICY_DENIED" });

      const acctOk = await requireAccountInBusiness(prisma, biz, acct);
      if (!acctOk) return json(404, { ok: false, error: "Account not found in this business" });

      // Stage 2A: closed period enforcement (409 CLOSED_PERIOD).
      const existingForCp = await prisma.entry.findFirst({
          where: { id: ent, business_id: biz, account_id: acct },
          select: { date: true, updated_at: true },
        });
        if (!existingForCp) return json(404, { ok: false, error: "Entry not found" });

        // Block if the entry's current date is in a closed period
        if (body.expected_updated_at !== undefined && body.expected_updated_at !== toIso(existingForCp.updated_at)) {
      return json(409, { ok: false, code: "ENTRY_CHANGED", error: "This entry changed. Refresh and review it before saving." });
    }
    const cpExisting = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: existingForCp.date });
        if (!cpExisting.ok) return cpExisting.response;

        // If a new date is being provided, also block if the target date is closed
        if (body.date !== undefined) {
          const ymd = String(body.date ?? "").trim();
      if (!isCalendarDay(ymd)) return json(400, { ok: false, error: "Enter a valid calendar date (YYYY-MM-DD)" });
          const cpNew = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: ymd });
          if (!cpNew.ok) return cpNew.response;
        }

  // AP invariant: If this entry has ACTIVE bill applications, it becomes immutable for key fields.
      // Block editing: amount_cents, vendor_id, account_id, type, method.
      const hasActiveApps = await prisma.billPaymentApplication.count({
        where: { business_id: biz, entry_id: ent, is_active: true },
      });

      if (hasActiveApps > 0) {
        const touchesImmutable =
          body.amount_cents !== undefined ||
          body.vendor_id !== undefined ||
          body.account_id !== undefined ||
          body.type !== undefined ||
          body.method !== undefined;

        if (touchesImmutable) {
          return json(409, { ok: false, error: "APPLIED_PAYMENT_IMMUTABLE" });
        }
      }

      // Build update payload (PATCH-like behavior for both PUT and PATCH)
      const version = entryVersion(existingForCp.updated_at);
    const data: any = { updated_at: version.next };

      if (body.date !== undefined) {
        const d = parseDateYmd(String(body.date ?? ""));
        if (!d) return json(400, { ok: false, error: "date must be YYYY-MM-DD" });
        data.date = d;
      }

      if (body.payee !== undefined) {
        const p = String(body.payee ?? "").trim();
        data.payee = p ? p : null;
      }

      if (body.memo !== undefined) {
        const m = String(body.memo ?? "").trim();
        data.memo = m ? m : null;
      }

      if (body.amount_cents !== undefined) {
        const amt = parseBigInt(body.amount_cents);
        if (!amt.ok) return json(400, { ok: false, error: "amount_cents must be an integer" });
        data.amount_cents = amt.value;
      }

      if (body.type !== undefined) {
        const t = String(body.type ?? "").trim();
        if (!ENTRY_TYPES.includes(t as any)) {
          return json(400, { ok: false, error: `type must be one of ${ENTRY_TYPES.join(", ")}` });
        }
        data.type = t;
      }

      if (body.method !== undefined) {
        const m = String(body.method ?? "").trim();
        data.method = m ? m : null;
      }

      if (body.status !== undefined) {
        const s = String(body.status ?? "").trim();
        if (!ENTRY_STATUS.includes(s as any)) {
          return json(400, { ok: false, error: `status must be one of ${ENTRY_STATUS.join(", ")}` });
        }
        data.status = s;
      }

// Category System v2: allow category_id updates (nullable)
if (body.category_id !== undefined) {
      const catIdRaw = body.category_id;

      if (catIdRaw === null || catIdRaw === "") {
        data.category_id = null;
      } else {
        const catId = String(catIdRaw).trim();
        if (!catId) {
          data.category_id = null;
        } else {
          const hit = await prisma.category.findFirst({
            where: { id: catId, business_id: biz, archived_at: null },
            select: { id: true },
          });
          if (!hit) return json(400, { ok: false, error: "Invalid category" });
          data.category_id = catId;
        }
      }
    }

    // Payment marker: allow entry_kind updates (GENERAL | VENDOR_PAYMENT)
    if (body.entry_kind !== undefined) {
      const k = String(body.entry_kind ?? "").trim().toUpperCase();
      if (!(ENTRY_KIND as readonly string[]).includes(k)) {
        return json(400, { ok: false, error: `entry_kind must be one of ${ENTRY_KIND.join(", ")}` });
      }
      (data as any).entry_kind = k;

      // If marking as vendor payment, force category = Purchase (create if missing).
      if (k === "VENDOR_PAYMENT") {
        const purchase = await prisma.category.findFirst({
          where: { business_id: biz, name: { equals: "Purchase", mode: "insensitive" }, archived_at: null },
          select: { id: true },
        });

        let purchaseId = purchase?.id ?? null;

        if (!purchaseId) {
          const created = await prisma.category.create({
            data: { business_id: biz, name: "Purchase" },
            select: { id: true },
          });
          purchaseId = created.id;
        }

        (data as any).category_id = purchaseId;
      }
    }
    // Vendor link: allow vendor_id updates (nullable)
    if (body.vendor_id !== undefined) {
      const vendorRaw = body.vendor_id;

      if (vendorRaw === null || vendorRaw === "") {
        (data as any).vendor_id = null;
      } else {
        const vendorId = String(vendorRaw).trim();
        if (!vendorId) {
          (data as any).vendor_id = null;
        } else {
          const hit = await prisma.vendor.findFirst({
            where: { id: vendorId, business_id: biz },
            select: { id: true },
          });
          if (!hit) return json(400, { ok: false, error: "Invalid vendor" });
          (data as any).vendor_id = vendorId;
        }
      }
    }

      // Enforce entry-type rules & sign normalization (backend is source of truth)
      // - TRANSFER cannot be updated via generic entry update; use /transfers
      // - INCOME: +abs(amount)
      // - EXPENSE: -abs(amount)
      // - ADJUSTMENT: keep sign exactly as provided
      {
        // Load the latest version for normalization decisions
        const current = await prisma.entry.findFirst({
          where: { id: ent, business_id: biz, account_id: acct },
          select: {
            type: true,
            amount_cents: true,
            is_adjustment: true,
            payee: true,
            memo: true,
            category_id: true,
          },
        });
        if (!current) return json(404, { ok: false, error: "Entry not found" });

        const nextType = (data.type ?? current.type) as string;
        if (nextType === "TRANSFER") {
          return json(400, { ok: false, error: "Use /transfers for TRANSFER entries" });
        }

        const nextAmount = (data.amount_cents ?? current.amount_cents) as bigint;

        let normalizedAmount: bigint = nextAmount;

        if (nextType === "INCOME") normalizedAmount = nextAmount < 0n ? -nextAmount : nextAmount;
        if (nextType === "EXPENSE") normalizedAmount = nextAmount > 0n ? -nextAmount : nextAmount;
        // ADJUSTMENT keeps sign

        if (data.amount_cents !== undefined || data.type !== undefined) {
          data.amount_cents = normalizedAmount;
        }

        // Keep legacy adjustment flags in sync for backwards compatibility
        if (nextType === "ADJUSTMENT") {
          data.is_adjustment = true;
          // Only stamp audit fields when the type is actively being CHANGED to ADJUSTMENT
          if (data.type !== undefined) {
            data.adjusted_at = new Date();
            data.adjusted_by_user_id = sub;
            if (data.adjustment_reason === undefined) data.adjustment_reason = "Manual adjustment";
          }
        } else if (current.is_adjustment) {
          // if moving away from ADJUSTMENT, clear flags
          if (data.type !== undefined) {
            data.is_adjustment = false;
            data.adjusted_at = null;
            data.adjusted_by_user_id = null;
            data.adjustment_reason = null;
          }
        }
      }

      // Must have at least one real field besides updated_at
      if (Object.keys(data).length === 1) {
        return json(400, { ok: false, error: "No updatable fields provided" });
      }
      
      const res = await prisma.entry.updateMany({
        where: {
          id: ent,
          business_id: biz,
          account_id: acct,
          deleted_at: null,
        updated_at: version.where,
        },
        data,
      });

      if (!res?.count) {
        return json(409, { ok: false, code: "ENTRY_CHANGED", error: "Entry changed. Refresh before editing again." });
      }

      const updated = await prisma.entry.findFirst({
        where: { id: ent, business_id: biz, account_id: acct },
      });

      if (!updated) {
        return json(404, { ok: false, error: "Entry not found after update" });
      }

      let feedbackSaved = true;
    if (body.category_id !== undefined && updated.category_id) {
        await writeCategoryMemoryFeedback({
          prisma,
          business_id: biz,
          entry: {
            id: updated.id,
            payee: updated.payee,
            memo: updated.memo,
            amount_cents: updated.amount_cents,
            type: updated.type,
          },
          selected_category_id: updated.category_id,
          suggested_category_id,
        }).catch(() => { feedbackSaved = false; });
      }

      return json(200, { ok: true, feedbackSaved, entry: serializeEntry(updated) });
    } catch (err: any) {
      console.error("entryUpdate error:", err);
      return json(500, { ok: false, error: "Internal Server Error" });
    }
  }
