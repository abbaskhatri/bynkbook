import { isCalendarDay } from "./lib/dateOnly";
import { getPrisma } from "./lib/db";
import { logActivity } from "./lib/activityLog";
import { authorizeWrite } from "./lib/authz";

function json(statusCode: number, body: any) {
  return { statusCode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function getClaims(event: any) {
  const auth = event?.requestContext?.authorizer ?? {};
  return auth?.jwt?.claims ?? auth?.claims ?? {};
}

function pp(event: any) {
  return event?.pathParameters ?? {};
}

function qp(event: any) {
  return event?.queryStringParameters ?? {};
}

function getPath(event: any) {
  return String(event?.requestContext?.http?.path ?? "");
}

function readBody(event: any) {
  try {
    return event?.body ? JSON.parse(event.body) : {};
  } catch {
    return {};
  }
}

function isOwner(role: string | null | undefined) {
  return String(role ?? "").toUpperCase() === "OWNER";
}

function isOwnerOrAdmin(role: string | null | undefined) {
  const r = String(role ?? "").toUpperCase();
  return r === "OWNER" || r === "ADMIN";
}

function isValidMonth(m: string) {
  return isCalendarDay(m + "-01");
}

export async function handler(event: any) {
  const method = event?.requestContext?.http?.method ?? "GET";
  const claims = getClaims(event);
  const sub = claims.sub as string | undefined;
  if (!sub) return json(401, { ok: false, error: "Unauthorized" });

  const prisma = await getPrisma();
  const { businessId = "", month = "" } = pp(event);

  const biz = String(businessId ?? "").trim();
  if (!biz) return json(400, { ok: false, error: "Missing businessId" });

  const roleRow = await prisma.userBusinessRole.findFirst({
    where: { business_id: biz, user_id: sub },
    select: { role: true },
  });
  const myRole = roleRow?.role ?? null;
  if (!myRole) return json(403, { ok: false, error: "Forbidden" });

  const path = getPath(event);

  if (method === "POST" || method === "DELETE") {
    const az = await authorizeWrite(prisma, {
      businessId: biz,
      actorUserId: sub,
      actorRole: myRole,
      actionKey: "ledger.closedPeriods.write",
      requiredLevel: "FULL",
      endpointForLog: `${method} /closed-periods`,
    });
    if (!az.allowed) return json(403, { ok: false, error: "Policy denied", code: "POLICY_DENIED" });
  }

  if (method === "GET" && path.endsWith("/closed-periods/preview")) {
    const q = qp(event);
    const from = String(q.from ?? "").trim();
    const to = String(q.to ?? "").trim();
    const accountIdRaw = String(q.accountId ?? "all").trim();
    const accountId = !accountIdRaw || accountIdRaw.toLowerCase() === "all" ? null : accountIdRaw;

    if (!isCalendarDay(from)) return json(400, { ok: false, error: "from is required (YYYY-MM-DD)" });
    if (!isCalendarDay(to) || from > to) return json(400, { ok: false, error: "to is required (YYYY-MM-DD)" });

    // Months affected derived from normalized YYYY-MM-DD strings (no Date month math)
    function monthsBetween(a: string, b: string) {
      const ay = parseInt(a.slice(0, 4), 10);
      const am = parseInt(a.slice(5, 7), 10);
      const by = parseInt(b.slice(0, 4), 10);
      const bm = parseInt(b.slice(5, 7), 10);

      const out: string[] = [];
      let y = ay, m = am;
      while (y < by || (y === by && m <= bm)) {
        out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
        m += 1;
        if (m === 13) { m = 1; y += 1; }
      }
      return out;
    }

    const months_affected = monthsBetween(from, to);

    // Stats via SQL to avoid heavy client loops and avoid missing relations
    const whereAcctSql = accountId ? `AND e.account_id = $2::uuid` : "";
    const fromParam = accountId ? "$3" : "$2";
    const toParam = accountId ? "$4" : "$3";
    const queryParams = accountId ? [biz, accountId, from, to] : [biz, from, to];

    const totalRows: any[] = await prisma.$queryRawUnsafe(
      `
      SELECT COUNT(*)::int AS n
      FROM "entry" e
      WHERE e.business_id = $1::uuid
        ${whereAcctSql}
        AND e.deleted_at IS NULL
        AND UPPER(COALESCE(e.status, '')) NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')
        AND UPPER(COALESCE(e.type, '')) <> 'OPENING'
        AND COALESCE(LOWER(TRIM(e.payee)), '') NOT LIKE 'opening balance%'
        AND e.date >= ${fromParam}::date
        AND e.date <= ${toParam}::date
      `,
      ...queryParams
    );

    const reconciliationExemptRows: any[] = await prisma.$queryRawUnsafe(
      `
      SELECT COUNT(*)::int AS n
      FROM "entry" e
      INNER JOIN "account" a
        ON a.id = e.account_id
       AND a.business_id = e.business_id
      WHERE e.business_id = $1::uuid
        ${whereAcctSql}
        AND e.deleted_at IS NULL
        AND UPPER(COALESCE(e.status, '')) NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')
        AND UPPER(COALESCE(e.type, '')) <> 'OPENING'
        AND COALESCE(LOWER(TRIM(e.payee)), '') NOT LIKE 'opening balance%'
        AND e.date >= ${fromParam}::date
        AND e.date <= ${toParam}::date
        AND (
          UPPER(COALESCE(a.type, '')) = 'CASH'
          OR COALESCE(e.is_adjustment, false) = true
          OR UPPER(COALESCE(e.type, '')) NOT IN ('INCOME', 'EXPENSE')
        )
      `,
      ...queryParams
    );

    const reconciledRows: any[] = await prisma.$queryRawUnsafe(
      `
      WITH active_match_group_amounts AS (
        SELECT
          mge.entry_id,
          mge.business_id,
          mge.account_id,
          SUM(mge.matched_amount_cents)::bigint AS matched_abs_cents
        FROM "match_group_entry" mge
        INNER JOIN "match_group" mg
          ON mg.id = mge.match_group_id
         AND mg.business_id = mge.business_id
         AND mg.account_id = mge.account_id
         AND mg.status = 'ACTIVE'
         AND mg.voided_at IS NULL
        WHERE EXISTS (
          SELECT 1
          FROM "match_group_bank" mgb
          WHERE mgb.match_group_id = mge.match_group_id
            AND mgb.business_id = mge.business_id
            AND mgb.account_id = mge.account_id
        )
        GROUP BY mge.entry_id, mge.business_id, mge.account_id
      ),
      legacy_bank_match_amounts AS (
        SELECT
          bm.entry_id,
          bm.business_id,
          bm.account_id,
          SUM(ABS(bm.matched_amount_cents))::bigint AS matched_abs_cents
        FROM "bank_match" bm
        WHERE bm.voided_at IS NULL
        GROUP BY bm.entry_id, bm.business_id, bm.account_id
      )
      SELECT COUNT(DISTINCT e.id)::int AS n
      FROM "entry" e
      INNER JOIN "account" a
        ON a.id = e.account_id
       AND a.business_id = e.business_id
      LEFT JOIN active_match_group_amounts mgm
        ON mgm.entry_id = e.id
       AND mgm.business_id = e.business_id
       AND mgm.account_id = e.account_id
      LEFT JOIN legacy_bank_match_amounts lbm
        ON lbm.entry_id = e.id
       AND lbm.business_id = e.business_id
       AND lbm.account_id = e.account_id
      WHERE e.business_id = $1::uuid
        ${whereAcctSql}
        AND e.deleted_at IS NULL
        AND UPPER(COALESCE(e.status, '')) NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')
        AND UPPER(COALESCE(e.type, '')) <> 'OPENING'
        AND COALESCE(LOWER(TRIM(e.payee)), '') NOT LIKE 'opening balance%'
        AND e.date >= ${fromParam}::date
        AND e.date <= ${toParam}::date
        AND UPPER(COALESCE(a.type, '')) <> 'CASH'
        AND COALESCE(e.is_adjustment, false) = false
        AND UPPER(COALESCE(e.type, '')) IN ('INCOME', 'EXPENSE')
        AND (
          COALESCE(mgm.matched_abs_cents, 0) >= ABS(e.amount_cents)
          OR COALESCE(lbm.matched_abs_cents, 0) >= ABS(e.amount_cents)
        )
      `,
      ...queryParams
    );

    const issuesRows: any[] = await prisma.$queryRawUnsafe(
      `
      WITH active_issue_rows AS (
        SELECT
          ei.id,
          ei.issue_type,
          ei.group_key,
          e.date,
          COUNT(*) FILTER (WHERE ei.issue_type = 'DUPLICATE') OVER (
            PARTITION BY ei.business_id, ei.account_id, COALESCE(ei.group_key, '')
          ) AS duplicate_group_count
        FROM "entry_issues" ei
        JOIN "entry" e
          ON e.id = ei.entry_id
         AND e.business_id = ei.business_id
         AND e.account_id = ei.account_id
        WHERE ei.business_id = $1::uuid
          ${accountId ? "AND ei.account_id = $2::uuid" : ""}
          AND ei.status = 'OPEN'
          AND ei.issue_type IN ('DUPLICATE', 'STALE_CHECK')
          AND e.deleted_at IS NULL
          AND UPPER(COALESCE(e.status, '')) NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')
          AND UPPER(COALESCE(e.type, '')) <> 'OPENING'
          AND COALESCE(LOWER(TRIM(e.payee)), '') NOT LIKE 'opening balance%'
      )
      SELECT COUNT(*)::int AS n
      FROM active_issue_rows
      WHERE date >= ${fromParam}::date
        AND date <= ${toParam}::date
        AND (
          issue_type <> 'DUPLICATE'
          OR (NULLIF(TRIM(group_key), '') IS NOT NULL AND duplicate_group_count >= 2)
        )
      `,
      ...queryParams
    );

    const uncategorizedRows: any[] = await prisma.$queryRawUnsafe(
      `
      SELECT COUNT(*)::int AS n
      FROM "entry" e
      WHERE e.business_id = $1::uuid
        ${whereAcctSql}
        AND e.deleted_at IS NULL
        AND UPPER(COALESCE(e.type, '')) IN ('INCOME', 'EXPENSE')
        AND UPPER(COALESCE(e.status, '')) NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')
        AND COALESCE(LOWER(TRIM(e.payee)), '') NOT LIKE 'opening balance%'
        AND e.category_id IS NULL
        AND e.date >= ${fromParam}::date
        AND e.date <= ${toParam}::date
      `,
      ...queryParams
    );

    const entries_total = Number(totalRows?.[0]?.n ?? 0);
    const entries_reconciled = Number(reconciledRows?.[0]?.n ?? 0);
    const entries_reconciliation_exempt = Number(reconciliationExemptRows?.[0]?.n ?? 0);
    const issues_open = Number(issuesRows?.[0]?.n ?? 0);
    const entries_uncategorized = Number(uncategorizedRows?.[0]?.n ?? 0);
    const entries_unreconciled = Math.max(0, entries_total - entries_reconciled - entries_reconciliation_exempt);

    const is_clean = entries_unreconciled === 0 && issues_open === 0 && entries_uncategorized === 0;

    return json(200, {
      ok: true,
      from,
      to,
      accountId: accountIdRaw || "all",
      months_affected,
      stats: {
        entries_total,
        entries_reconciled,
        entries_reconciliation_exempt,
        entries_unreconciled,
        issues_open,
        entries_uncategorized,
        is_clean,
      },
    });
  }

  // -------------------------
  // Helpers (string-based; UTC-safe)
  // -------------------------
  function todayYmd() {
    return new Date().toISOString().slice(0, 10);
  }

  function isLeapYear(y: number) {
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  }

  function monthEndYmd(month: string) {
    // month: YYYY-MM
    const y = parseInt(month.slice(0, 4), 10);
    const m = parseInt(month.slice(5, 7), 10);
    const days = [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const d = days[Math.max(1, Math.min(12, m)) - 1] ?? 30;
    return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  function addMonth(month: string, delta: number) {
    let y = parseInt(month.slice(0, 4), 10);
    let m = parseInt(month.slice(5, 7), 10);
    m += delta;
    while (m > 12) {
      m -= 12;
      y += 1;
    }
    while (m < 1) {
      m += 12;
      y -= 1;
    }
    return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
  }

  function monthsBetweenMonth(a: string, b: string) {
    // inclusive, a <= b
    const ay = parseInt(a.slice(0, 4), 10);
    const am = parseInt(a.slice(5, 7), 10);
    const by = parseInt(b.slice(0, 4), 10);
    const bm = parseInt(b.slice(5, 7), 10);

    const out: string[] = [];
    let y = ay, m = am;
    while (y < by || (y === by && m <= bm)) {
      out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
      m += 1;
      if (m === 13) { m = 1; y += 1; }
    }
    return out;
  }

  // -------------------------
  // POST close-through (strict “close through date”, no client loops)
  // -------------------------
  if (method === "POST" && path.endsWith("/closed-periods/close-through")) {
    if (!isOwnerOrAdmin(myRole)) return json(403, { ok: false, error: "Insufficient permissions" });

    const body = readBody(event);
    const through_date = String(body?.through_date ?? "").trim(); // YYYY-MM-DD
    if (!isCalendarDay(through_date)) {
      return json(400, { ok: false, error: "through_date is required (YYYY-MM-DD)" });
    }

    const targetMonth = through_date.slice(0, 7);
    const end = monthEndYmd(targetMonth);

    // Prevent closing beyond today (month-end must be <= today)
    const server_today = todayYmd();
    if (end > server_today) {
      return json(409, {
        ok: false,
        code: "CANNOT_CLOSE_BEYOND_TODAY",
        error: "Cannot close beyond today.",
        server_today,                 // YYYY-MM-DD (server basis)
        requested_through_date: through_date,
        requested_month_end: end,     // YYYY-MM-DD (computed month-end for the through month)
      });
    }

    // Determine current max closed month
    const existing = await prisma.closedPeriod.findMany({
      where: { business_id: biz },
      orderBy: [{ month: "desc" }],
      select: { month: true },
      take: 1,
    });
    const currentMax = existing?.[0]?.month ? String(existing[0].month) : null;

    // Close from (currentMax+1) through targetMonth; if target already closed, no-op
    const startMonth = currentMax ? addMonth(String(currentMax), 1) : targetMonth;
    const monthsToClose = startMonth <= targetMonth ? monthsBetweenMonth(startMonth, targetMonth) : [];

    if (monthsToClose.length) {
      await prisma.$transaction(async (tx: any) => {
        for (const m of monthsToClose) {
          const row = await tx.closedPeriod.findFirst({
            where: { business_id: biz, month: m },
            select: { month: true },
          });

          if (!row) {
            await tx.closedPeriod.create({
              data: { business_id: biz, month: m, closed_by_user_id: sub },
              select: { month: true },
            });
          }
        }

        await logActivity(tx, {
          businessId: biz,
          actorUserId: sub,
          eventType: "CLOSED_PERIOD_CLOSED",
          payloadJson: { through_date, through_month: targetMonth, months_closed: monthsToClose },
          scopeAccountId: null,
        });
      });
    }

    // Return current periods + derived closed_through_date
    const periods = await prisma.closedPeriod.findMany({
      where: { business_id: biz },
      orderBy: [{ month: "desc" }],
      select: { month: true, closed_at: true, closed_by_user_id: true },
    });
    const closed_through_month = periods?.[0]?.month ? String(periods[0].month) : null;
    const closed_through_date = closed_through_month ? monthEndYmd(closed_through_month) : null;

    return json(200, {
      ok: true,
      through_date,
      closed_through_month,
      closed_through_date,
      periods,
    });
  }

  if (method === "GET") {
    const rows = await prisma.closedPeriod.findMany({
      where: { business_id: biz },
      orderBy: [{ month: "desc" }],
      select: { month: true, closed_at: true, closed_by_user_id: true },
    });

    const closed_through_month = rows?.[0]?.month ? String(rows[0].month) : null;
    const closed_through_date = closed_through_month ? monthEndYmd(closed_through_month) : null;

    return json(200, { ok: true, periods: rows, closed_through_month, closed_through_date });
  }

  if (method === "POST") {
    if (!isOwnerOrAdmin(myRole)) return json(403, { ok: false, error: "Insufficient permissions" });

    const body = readBody(event);
    const m = String(body?.month ?? "").trim();
    if (!isValidMonth(m)) return json(400, { ok: false, error: "month is required (YYYY-MM)" });

    if (monthEndYmd(m) > todayYmd()) return json(409, { ok: false, code: "CANNOT_CLOSE_BEYOND_TODAY", error: "Choose a completed month." });
    const existing = await prisma.closedPeriod.findFirst({
      where: { business_id: biz, month: m },
      select: { month: true, closed_at: true, closed_by_user_id: true },
    });

    const created = existing
      ? existing
      : await prisma.closedPeriod.create({
          data: { business_id: biz, month: m, closed_by_user_id: sub },
          select: { month: true, closed_at: true, closed_by_user_id: true },
        });

    await logActivity(prisma, {
      businessId: biz,
      actorUserId: sub,
      eventType: "CLOSED_PERIOD_CLOSED",
      payloadJson: { month: m },
      scopeAccountId: null,
    });

    return json(200, { ok: true, period: created });
  }

  if (method === "DELETE") {
    // Reopen: OWNER only (v1 guardrail)
    if (!isOwner(myRole)) return json(403, { ok: false, error: "Insufficient permissions" });

    const m = String(month ?? "").trim();
    if (!isValidMonth(m)) return json(400, { ok: false, error: "month path param is required (YYYY-MM)" });

    const reopened = await prisma.$transaction(async (tx: any) => {
      const last = await tx.closedPeriod.findFirst({
        where: { business_id: biz }, orderBy: { month: "desc" }, select: { month: true },
      });
      if (last?.month !== m) return false;
      const removed = await tx.closedPeriod.deleteMany({ where: { business_id: biz, month: m } });
      if (!removed.count) return false;
      await logActivity(tx, { businessId: biz, actorUserId: sub, eventType: "CLOSED_PERIOD_REOPENED",
        payloadJson: { month: m }, scopeAccountId: null });
      return true;
    }, { isolationLevel: "Serializable" });
    if (!reopened) return json(409, { ok: false, error: "Reopen the latest closed period first. Refresh and try again." });

    return json(200, { ok: true });
  }

  return json(405, { ok: false, error: "Method not allowed" });
}
