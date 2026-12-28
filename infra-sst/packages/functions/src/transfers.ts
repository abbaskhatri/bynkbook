import { createOperationId, duplicateWrite } from "./lib/createOperation";
import { randomUUID } from "crypto";
import { getPrisma } from "./lib/db";
import { logActivity } from "./lib/activityLog";
import { authorizeWrite } from "./lib/authz";
import { assertNotClosedPeriod } from "./lib/closedPeriods";

function json(statusCode: number, body: any) {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function pp(event: any) {
  const p = event?.pathParameters ?? {};
  return {
    businessId: p.businessId,
    accountId: p.accountId,
    transferId: p.transferId,
  };
}

function getClaims(event: any) {
  const claims =
    event?.requestContext?.authorizer?.jwt?.claims ??
    event?.requestContext?.authorizer?.claims ??
    {};
  return claims as any;
}

async function requireRole(prisma: any, userId: string, businessId: string) {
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
  return role === "OWNER" || role === "ADMIN" || role === "BOOKKEEPER" || role === "ACCOUNTANT";
}

function parseYmd(dateStr: any) {
  const s = String(dateStr ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  // Keep consistent with existing Entry @db.Date usage in the codebase
  const day = new Date(s + "T00:00:00.000Z");
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === s ? day : null;
}

function parseBigIntAbs(val: any) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!/^-?\d+$/.test(s)) return null;
  try {
    const bi = BigInt(s);
    return bi < 0n ? -bi : bi;
  } catch {
    return null;
  }
}

// Signed integer parser (used for transfers to determine direction relative to current account)
function parseBigIntSigned(val: any) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!/^-?\d+$/.test(s)) return null;
  try {
    return BigInt(s);
  } catch {
    return null;
  }
}

async function loadTransferLegs(prisma: any, businessId: string, transferId: string) {
  const transfer = await prisma.transfer.findFirst({
    where: { id: transferId, business_id: businessId },
    select: { id: true, business_id: true, from_account_id: true, to_account_id: true },
  });
  if (!transfer) return { ok: false as const, error: "Transfer not found" };

  const legs = await prisma.entry.findMany({
    where: { business_id: businessId, transfer_id: transferId },
    select: {
      id: true, account_id: true, amount_cents: true, date: true, updated_at: true, deleted_at: true,
      bankMatches: { where: { voided_at: null }, select: { id: true }, take: 1 },
      matchGroupEntries: { where: { matchGroup: { status: "ACTIVE" } }, select: { id: true }, take: 1 },
    },
  });

  if (legs.some((leg: any) => leg.bankMatches?.length || leg.matchGroupEntries?.length)) {
    return { ok: false as const, status: 409, error: "Unmatch the transfer on both accounts before changing it." };
  }
  if (legs.length !== 2 || transfer.from_account_id === transfer.to_account_id ||
      !legs.some((leg: any) => leg.account_id === transfer.from_account_id && leg.amount_cents < 0n) ||
      !legs.some((leg: any) => leg.account_id === transfer.to_account_id && leg.amount_cents > 0n) ||
      BigInt(legs[0].amount_cents) + BigInt(legs[1].amount_cents) !== 0n) {
    return { ok: false as const, status: 409, error: "Transfer requires two balanced entries in separate accounts." };
  }
  return { ok: true as const, transfer, legs };
}

class TransferConflict extends Error {}

// Apply the balance and match checks again at write time. A missing row must roll back both sides.
function unchangedLeg(leg: any) {
  return {
    id: leg.id, account_id: leg.account_id, updated_at: leg.updated_at, date: leg.date, amount_cents: leg.amount_cents,
    bankMatches: { none: { voided_at: null } },
    matchGroupEntries: { none: { matchGroup: { status: "ACTIVE" } } },
  };
}

export async function handler(event: any) {
  const method = event?.requestContext?.http?.method;
  const path = event?.requestContext?.http?.path;

  try {
    const claims = getClaims(event);
    const sub = (claims.sub as string | undefined) ?? "";
    if (!sub) return json(401, { ok: false, error: "Unauthorized" });

    const { businessId = "", accountId = "", transferId = "" } = pp(event);
    const biz = businessId.toString().trim();
    const acct = accountId.toString().trim();
    const tid = transferId?.toString?.().trim?.() ?? "";

    if (!biz || !acct) return json(400, { ok: false, error: "Missing businessId/accountId" });

    const prisma = await getPrisma();

    const role = await requireRole(prisma, sub, biz);
    if (!role) return json(403, { ok: false, error: "Forbidden (not a member of this business)" });
    if (!canWrite(role)) return json(403, { ok: false, error: "Insufficient permissions" });

    const acctOk = await requireAccountInBusiness(prisma, biz, acct);
    if (!acctOk) return json(404, { ok: false, error: "Account not found in this business" });

    const az = await authorizeWrite(prisma, {
      businessId: biz,
      scopeAccountId: acct,
      actorUserId: sub,
      actorRole: role,
      actionKey: "ledger.transfer.write",
      requiredLevel: "FULL",
      endpointForLog: `${method} /transfers${tid ? "/{transferId}" : ""}`,
    });
    if (!az.allowed) return json(403, { ok: false, error: "Policy denied", code: "POLICY_DENIED" });

    // POST /.../transfers
    if (method === "POST" && path?.endsWith("/transfers")) {
      let body: any = {};
      try {
        body = event?.body ? JSON.parse(event.body) : {};
      } catch {
        return json(400, { ok: false, error: "Invalid JSON body" });
      }

      const toAccountId = String(body?.to_account_id ?? "").trim();
      if (!toAccountId) return json(400, { ok: false, error: "to_account_id is required" });
      if (toAccountId === acct) return json(400, { ok: false, error: "to_account_id must be different from from account" });

      const toOk = await requireAccountInBusiness(prisma, biz, toAccountId);
      if (!toOk) return json(400, { ok: false, error: "Invalid to_account_id" });

      const date = parseYmd(body?.date);
      if (!date) return json(400, { ok: false, error: "date must be YYYY-MM-DD" });

      // Closed period is business-wide: block any transfer in a closed month (409 CLOSED_PERIOD)
      const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: date });
      if (!cp.ok) return cp.response;

      // Signed amount: direction is relative to the current account (acct in the route).
      // negative => money leaves current account to other account
      // positive => money enters current account from other account
      const amtSigned = parseBigIntSigned(body?.amount_cents);
      if (amtSigned === null) return json(400, { ok: false, error: "amount_cents must be an integer" });
      if (amtSigned === 0n) return json(400, { ok: false, error: "amount_cents must be non-zero" });

      const amtAbs = amtSigned < 0n ? -amtSigned : amtSigned;

      const direction = amtSigned < 0n ? "OUT" : "IN";
      const fromAccountId = direction === "OUT" ? acct : toAccountId;
      const toAccountFinalId = direction === "OUT" ? toAccountId : acct;

      const payee = body?.payee ?? null;
      const memo = body?.memo ?? null;
      const methodField = body?.method ?? null;
      const status = String(body?.status ?? "EXPECTED").trim();

      const transferIdForCreate = createOperationId("transfer", biz, acct, sub, body.operation_id);
      if (!transferIdForCreate) return json(400, { ok: false, error: "Invalid operation identifier" });
      const created = await prisma.$transaction(async (tx: any) => {
        const transfer = await tx.transfer.create({
          data: {
            business_id: biz,
            id: transferIdForCreate,
            from_account_id: fromAccountId,
            to_account_id: toAccountFinalId,
            created_at: new Date(),
            updated_at: new Date(),
          },
          select: { id: true },
        });

        // Leg for the current account (acct): sign matches the user input.
        const currentLegAmount = direction === "OUT" ? -amtAbs : amtAbs;
        const otherLegAmount = -currentLegAmount;

        const currentLeg = await tx.entry.create({
          data: {
            id: randomUUID(),
            business_id: biz,
            account_id: acct,
            date,
            payee,
            memo,
            amount_cents: currentLegAmount,
            type: "TRANSFER",
            method: methodField,
            status,
            transfer_id: transfer.id,
            deleted_at: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
          select: { id: true },
        });

        const otherLeg = await tx.entry.create({
          data: {
            id: randomUUID(),
            business_id: biz,
            account_id: toAccountId,
            date,
            payee,
            memo,
            amount_cents: otherLegAmount,
            type: "TRANSFER",
            method: methodField,
            status,
            transfer_id: transfer.id,
            deleted_at: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
          select: { id: true },
        });

        return { transfer_id: transfer.id, from_entry_id: currentLeg.id, to_entry_id: otherLeg.id };
      });

      await logActivity(prisma, {
        businessId: biz,
        scopeAccountId: acct,
        actorUserId: sub,
        eventType: "LEDGER_TRANSFER_CREATE",
        payloadJson: { account_id: acct, transfer_id: created.transfer_id },
      });

      return json(200, { ok: true, ...created });
    }

    // PUT/PATCH /.../transfers/{transferId}
    if ((method === "PUT" || method === "PATCH") && tid && path?.includes(`/transfers/${tid}`)) {
      let body: any = {};
      try {
        body = event?.body ? JSON.parse(event.body) : {};
      } catch {
        return json(400, { ok: false, error: "Invalid JSON body" });
      }

      const loaded = await loadTransferLegs(prisma, biz, tid);
      if (!loaded.ok) return json(loaded.status ?? 404, { ok: false, error: loaded.error });

      const { transfer, legs } = loaded;

      const isInvolved = transfer.from_account_id === acct || transfer.to_account_id === acct;
      if (!isInvolved) return json(403, { ok: false, error: "Forbidden (account not part of this transfer)" });

      const fromLeg = legs.find((l: any) => l.account_id === transfer.from_account_id);
      const toLeg = legs.find((l: any) => l.account_id === transfer.to_account_id);
      if (!fromLeg || !toLeg || fromLeg.id === toLeg.id || legs.length !== 2 ||
          fromLeg.deleted_at || toLeg.deleted_at || BigInt(fromLeg.amount_cents) >= 0n ||
          BigInt(fromLeg.amount_cents) !== -BigInt(toLeg.amount_cents)) {
        return json(409, { ok: false, error: "Transfer needs two active, balanced entries in different accounts." });
      }

      const nextDate = body?.date !== undefined ? parseYmd(body.date) : fromLeg.date;
      if (!nextDate) return json(400, { ok: false, error: "date must be YYYY-MM-DD" });

      // A new posting date must not move either original leg out of a closed period.
      for (const dateInput of new Set([fromLeg.date, toLeg.date, nextDate].map(d => new Date(d).toISOString().slice(0, 10)))) {
        const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput });
        if (!cp.ok) return cp.response;
      }

      const counterparty = acct === transfer.from_account_id ? transfer.to_account_id : transfer.from_account_id;
      const nextToAccountId = body?.to_account_id !== undefined ? String(body.to_account_id ?? "").trim() : counterparty;
      if (!nextToAccountId) return json(400, { ok: false, error: "to_account_id is required" });
      if (nextToAccountId === acct) return json(400, { ok: false, error: "Select a different transfer account." });

      const toOk = await requireAccountInBusiness(prisma, biz, nextToAccountId);
      if (!toOk) return json(400, { ok: false, error: "Invalid to_account_id" });

      // Signed amount is relative to the current account (acct in the route).
      const amtSigned =
        body?.amount_cents !== undefined
          ? parseBigIntSigned(body.amount_cents)
          : null;

      let nextSigned: bigint;
      if (amtSigned === null) {
        if (body?.amount_cents !== undefined) return json(400, { ok: false, error: "amount_cents must be an integer" });
        // Derive current account leg amount from existing legs:
        const legForAcct = legs.find((l: any) => l.account_id === acct);
        if (!legForAcct) return json(409, { ok: false, error: "Transfer leg for this account missing" });
        nextSigned = BigInt(legForAcct.amount_cents);
      } else {
        nextSigned = amtSigned;
      }

      if (nextSigned === 0n) return json(400, { ok: false, error: "amount_cents must be non-zero" });

      const amtAbs = nextSigned < 0n ? -nextSigned : nextSigned;
      const direction = nextSigned < 0n ? "OUT" : "IN";

      const payee = body?.payee !== undefined ? (body.payee ?? null) : undefined;
      const memo = body?.memo !== undefined ? (body.memo ?? null) : undefined;
      const methodField = body?.method !== undefined ? (body.method ?? null) : undefined;
      const status = body?.status !== undefined ? String(body.status ?? "EXPECTED").trim() : undefined;

      await prisma.$transaction(async (tx: any) => {
        // Interpret nextToAccountId as the "other account" (counterparty).
        const otherAccountId = nextToAccountId;

        const fromAccountId = direction === "OUT" ? acct : otherAccountId;
        const toAccountIdFinal = direction === "OUT" ? otherAccountId : acct;

        await tx.transfer.updateMany({
          where: { id: tid, business_id: biz },
          data: { from_account_id: fromAccountId, to_account_id: toAccountIdFinal, updated_at: new Date() },
        });

        // Reuse the two existing leg rows; set account_id + amount deterministically.
        // The source decreases and the destination increases.
        const debit = await tx.entry.updateMany({
          where: { ...unchangedLeg(fromLeg), business_id: biz, transfer_id: tid, deleted_at: null },
          data: {
            account_id: fromAccountId,
            date: nextDate,
            amount_cents: -amtAbs,
            ...(payee !== undefined ? { payee } : {}),
            ...(memo !== undefined ? { memo } : {}),
            ...(methodField !== undefined ? { method: methodField } : {}),
            ...(status !== undefined ? { status } : {}),
            updated_at: new Date(),
          },
        });

        const credit = await tx.entry.updateMany({
          where: { ...unchangedLeg(toLeg), business_id: biz, transfer_id: tid, deleted_at: null },
          data: {
            account_id: toAccountIdFinal,
            date: nextDate,
            amount_cents: amtAbs,
            ...(payee !== undefined ? { payee } : {}),
            ...(memo !== undefined ? { memo } : {}),
            ...(methodField !== undefined ? { method: methodField } : {}),
            ...(status !== undefined ? { status } : {}),
            updated_at: new Date(),
          },
        });
      if (debit.count !== 1 || credit.count !== 1) throw new TransferConflict();
      }, { isolationLevel: "Serializable" });

      await logActivity(prisma, {
        businessId: biz,
        scopeAccountId: acct,
        actorUserId: sub,
        eventType: "LEDGER_TRANSFER_UPDATE",
        payloadJson: { account_id: acct, transfer_id: tid },
      });

      return json(200, { ok: true, transfer_id: tid, updated: true });
    }

    // DELETE /.../transfers/{transferId} (soft delete both legs)
    if (method === "DELETE" && tid && path?.includes(`/transfers/${tid}`)) {
      const loaded = await loadTransferLegs(prisma, biz, tid);
      if (!loaded.ok) return json(loaded.status ?? 404, { ok: false, error: loaded.error });
      const { transfer, legs } = loaded;

      const isInvolved = transfer.from_account_id === acct || transfer.to_account_id === acct;
      if (!isInvolved) return json(403, { ok: false, error: "Forbidden (account not part of this transfer)" });

      for (const leg of legs) {
        const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: leg.date });
        if (!cp.ok) return cp.response;
      }

      await prisma.$transaction(async (tx: any) => {
        const changed = await tx.entry.updateMany({
          where: { OR: legs.map(unchangedLeg), business_id: biz, transfer_id: tid, deleted_at: null },
          data: { deleted_at: new Date(), updated_at: new Date() },
        });
      if (changed.count !== 2) throw new TransferConflict();
      }, { isolationLevel: "Serializable" });

      await logActivity(prisma, {
        businessId: biz,
        scopeAccountId: acct,
        actorUserId: sub,
        eventType: "LEDGER_TRANSFER_DELETE",
        payloadJson: { account_id: acct, transfer_id: tid },
      });

      return json(200, { ok: true, transfer_id: tid, deleted: true });
    }

    // POST /.../transfers/{transferId}/restore
    if (method === "POST" && tid && path?.endsWith(`/transfers/${tid}/restore`)) {
      const loaded = await loadTransferLegs(prisma, biz, tid);
      if (!loaded.ok) return json(loaded.status ?? 404, { ok: false, error: loaded.error });
      const { transfer, legs } = loaded;

      const isInvolved = transfer.from_account_id === acct || transfer.to_account_id === acct;
      if (!isInvolved) return json(403, { ok: false, error: "Forbidden (account not part of this transfer)" });

      for (const leg of legs) {
        const cp = await assertNotClosedPeriod({ prisma, businessId: biz, dateInput: leg.date });
        if (!cp.ok) return cp.response;
      }

      await prisma.$transaction(async (tx: any) => {
        const changed = await tx.entry.updateMany({
          where: { OR: legs.map(unchangedLeg), business_id: biz, transfer_id: tid, deleted_at: { not: null } },
          data: { deleted_at: null, updated_at: new Date() },
        });
      if (changed.count !== 2) throw new TransferConflict();
      }, { isolationLevel: "Serializable" });

      await logActivity(prisma, {
        businessId: biz,
        scopeAccountId: acct,
        actorUserId: sub,
        eventType: "LEDGER_TRANSFER_RESTORE",
        payloadJson: { account_id: acct, transfer_id: tid },
      });

      return json(200, { ok: true, transfer_id: tid, restored: true });
    }

    return json(404, { ok: false, error: "Not Found", method, path });
  } catch (err: any) {
    if (err?.code === "P2002") return json(409, duplicateWrite);
    if (err instanceof TransferConflict || err?.code === "P2034") {
      return json(409, { ok: false, error: "The transfer changed or was matched. Refresh both accounts before retrying." });
    }
    console.error("Transfer operation failed", err?.code ?? "unknown");
    return json(500, { ok: false, error: "The transfer could not be processed." });
  }
}
