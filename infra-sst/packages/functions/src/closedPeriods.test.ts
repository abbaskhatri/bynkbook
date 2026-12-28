import { afterEach, describe, expect, test, vi } from "vitest";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";

function previewEvent(overrides: Record<string, any> = {}) {
  return {
    pathParameters: {
      businessId: overrides.businessId ?? BUSINESS_ID,
    },
    queryStringParameters: {
      from: overrides.from ?? "2026-01-01",
      to: overrides.to ?? "2026-01-31",
      accountId: overrides.accountId ?? ACCOUNT_ID,
    },
    requestContext: {
      authorizer: { jwt: { claims: { sub: overrides.userId ?? "user-1" } } },
      http: {
        method: "GET",
        path: `/v1/businesses/${overrides.businessId ?? BUSINESS_ID}/closed-periods/preview`,
      },
    },
  };
}

async function loadHandler(options: {
  role?: string | null;
  total?: number;
  reconciled?: number;
  reconciliationExempt?: number;
  issuesOpen?: number;
  uncategorized?: number;
} = {}) {
  vi.resetModules();

  const prisma = {
    userBusinessRole: {
      findFirst: vi.fn(async () =>
        options.role === undefined ? { role: "OWNER" } : options.role ? { role: options.role } : null
      ),
    },
    $queryRawUnsafe: vi.fn(async (query: string) => {
      if (query.includes("active_match_group_amounts")) return [{ n: options.reconciled ?? 0 }];
      if (query.includes('INNER JOIN "account" a')) return [{ n: options.reconciliationExempt ?? 0 }];
      if (query.includes("FROM \"entry_issues\"")) return [{ n: options.issuesOpen ?? 0 }];
      if (query.includes("e.category_id IS NULL")) return [{ n: options.uncategorized ?? 0 }];
      return [{ n: options.total ?? 0 }];
    }),
    closedPeriod: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  vi.doMock("./lib/db", () => ({
    getPrisma: vi.fn(async () => prisma),
  }));
  vi.doMock("./lib/activityLog", () => ({
    logActivity: vi.fn(),
  }));

  vi.doMock("./lib/authz", () => ({authorizeWrite: async () => ({allowed:true})}));
  const mod = await import("./closedPeriods");
  return { handler: mod.handler, prisma };
}

function rawQueryTexts(prisma: any): string[] {
  return (prisma.$queryRawUnsafe as any).mock.calls.map((call: any[]) => String(call[0]));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("closed period preview", () => {
  test("counts reconciled entries from active match groups separately from category completeness", async () => {
    const { handler, prisma } = await loadHandler({
      total: 3,
      reconciled: 2,
      issuesOpen: 1,
      uncategorized: 1,
    });

    const res = await handler(previewEvent());
    const body = JSON.parse(res.body);

    expect(res.statusCode).toBe(200);
    expect(body.stats).toMatchObject({
      entries_total: 3,
      entries_reconciled: 2,
      entries_unreconciled: 1,
      issues_open: 1,
      entries_uncategorized: 1,
      is_clean: false,
    });

    const reconciledQuery = rawQueryTexts(prisma).find((query) => query.includes("active_match_group_amounts"));
    expect(reconciledQuery).toBeTruthy();
    expect(reconciledQuery).toContain("FROM \"match_group_entry\" mge");
    expect(reconciledQuery).toContain("INNER JOIN \"match_group\" mg");
    expect(reconciledQuery).toContain("mg.status = 'ACTIVE'");
    expect(reconciledQuery).toContain("mg.voided_at IS NULL");
    expect(reconciledQuery).toContain("FROM \"match_group_bank\" mgb");
    expect(reconciledQuery).toContain("COALESCE(mgm.matched_abs_cents, 0) >= ABS(e.amount_cents)");
    expect(reconciledQuery).not.toContain("category_id IS NULL");
  });

  test("does not require exempt entries to be bank reconciled", async () => {
    const { handler, prisma } = await loadHandler({
      total: 4,
      reconciled: 1,
      reconciliationExempt: 3,
      issuesOpen: 0,
      uncategorized: 0,
    });

    const res = await handler(previewEvent());
    const body = JSON.parse(res.body);

    expect(res.statusCode).toBe(200);
    expect(body.stats).toMatchObject({
      entries_total: 4,
      entries_reconciled: 1,
      entries_reconciliation_exempt: 3,
      entries_unreconciled: 0,
      is_clean: true,
    });

    const exemptQuery = rawQueryTexts(prisma).find((query) => query.includes('INNER JOIN "account" a'));
    expect(exemptQuery).toContain("UPPER(COALESCE(a.type, '')) = 'CASH'");
    expect(exemptQuery).toContain("COALESCE(e.is_adjustment, false) = true");
    expect(exemptQuery).toContain("NOT IN ('INCOME', 'EXPENSE')");

    const reconciledQuery = rawQueryTexts(prisma).find((query) => query.includes("active_match_group_amounts"));
    expect(reconciledQuery).toContain("UPPER(COALESCE(a.type, '')) <> 'CASH'");
    expect(reconciledQuery).toContain("COALESCE(e.is_adjustment, false) = false");
    expect(reconciledQuery).toContain("IN ('INCOME', 'EXPENSE')");
  });

  test("excludes opening balance rows from period totals and issue counts", async () => {
    const { handler, prisma } = await loadHandler();

    const res = await handler(previewEvent());
    expect(res.statusCode).toBe(200);

    for (const queryText of rawQueryTexts(prisma).filter((query) => !query.includes("e.category_id IS NULL"))) {
      expect(queryText).toContain("UPPER(COALESCE(e.type, '')) <> 'OPENING'");
      expect(queryText).toContain("NOT LIKE 'opening balance%'");
    }

    const uncategorizedQuery = rawQueryTexts(prisma).find((query) => query.includes("e.category_id IS NULL"));
    expect(uncategorizedQuery).toContain("NOT LIKE 'opening balance%'");
    expect(uncategorizedQuery).toContain("NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')");
  });

  test("rejects non-member access before preview queries", async () => {
    const { handler, prisma } = await loadHandler({ role: null });

    const res = await handler(previewEvent());

    expect(res.statusCode).toBe(403);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  test("uses the same actionable issue scope as the Issues attention count", async () => {
    const { handler, prisma } = await loadHandler();

    const res = await handler(previewEvent());
    expect(res.statusCode).toBe(200);

    const issuesQuery = rawQueryTexts(prisma).find((query) => query.includes('FROM "entry_issues"'));
    expect(issuesQuery).toContain("ei.issue_type IN ('DUPLICATE', 'STALE_CHECK')");
    expect(issuesQuery).toContain("COUNT(*) FILTER (WHERE ei.issue_type = 'DUPLICATE')");
    expect(issuesQuery).toContain("NULLIF(TRIM(group_key), '') IS NOT NULL");
    expect(issuesQuery).toContain("duplicate_group_count >= 2");
    expect(issuesQuery).not.toContain("MISSING_CATEGORY");
  });

  test("excludes inactive entries from every close-readiness count", async () => {
    const { handler, prisma } = await loadHandler();

    const res = await handler(previewEvent());
    expect(res.statusCode).toBe(200);

    for (const queryText of rawQueryTexts(prisma)) {
      expect(queryText).toContain("NOT IN ('VOIDED', 'DELETED', 'SOFT_DELETED', 'REMOVED')");
    }
  });

  test("binds contiguous SQL parameters for an all-accounts preview", async () => {
    const { handler, prisma } = await loadHandler();

    const res = await handler(previewEvent({ accountId: "all" }));

    expect(res.statusCode).toBe(200);
    for (const call of (prisma.$queryRawUnsafe as any).mock.calls) {
      const [query, ...params] = call;
      expect(String(query)).not.toContain("$4::date");
      expect(String(query)).toContain("$2::date");
      expect(String(query)).toContain("$3::date");
      expect(params).toEqual([BUSINESS_ID, "2026-01-01", "2026-01-31"]);
    }
  });
});

test.each([["OWNER","2026-01",409],["OWNER","2026-02",200],["ADMIN","2026-02",403]] as const)(
  "%s reopen %s honors the latest boundary", async (role,month,status) => {
    const {handler,prisma} = await loadHandler({role});
    prisma.$transaction.mockImplementation(async run => run(prisma));
    prisma.closedPeriod.findFirst.mockResolvedValue({month:"2026-02"});
    prisma.closedPeriod.deleteMany.mockResolvedValue({count:1});
    const event = previewEvent();
    event.requestContext.http.method = "DELETE";
    const res = await handler({...event,pathParameters:{...event.pathParameters,month}});
    expect(res.statusCode).toBe(status);
    expect(prisma.closedPeriod.deleteMany).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  }
);
