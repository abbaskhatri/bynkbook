import { afterEach, describe, expect, test, vi } from "vitest";

const businessId = "biz-1";
const accountId = "acct-1";
const inactiveStatuses = ["DELETED", "SOFT_DELETED", "VOIDED", "REMOVED"];
const activeLedgerTypes = ["INCOME", "EXPENSE"];

function event(queryStringParameters: Record<string, string> = {}) {
  return {
    pathParameters: { businessId, accountId },
    queryStringParameters: {
      from: "2026-04-01",
      to: "2026-04-30",
      ...queryStringParameters,
    },
    requestContext: {
      authorizer: { jwt: { claims: { sub: "actor" } } },
      http: {
        method: "GET",
        path: `/v1/businesses/${businessId}/accounts/${accountId}/ledger-summary`,
      },
    },
  };
}

async function loadHandler() {
  vi.resetModules();

  const prisma = {
    userBusinessRole: {
      findFirst: vi.fn(async () => ({ role: "OWNER" })),
    },
    account: {
      findFirst: vi.fn(async () => ({
        opening_balance_cents: 1000n,
        opening_balance_date: new Date("2026-01-01T00:00:00.000Z"),
      })),
    },
    entry: {
      aggregate: vi.fn(async (args: any) => {
        const where = args?.where ?? {};
        expect(where).toMatchObject({
          business_id: businessId,
          account_id: accountId,
          deleted_at: null,
          status: { notIn: inactiveStatuses },
          AND: [{ OR: [{ payee: null }, { NOT: { payee: { startsWith: "Opening balance" } } }] }],
        });

        if (where.amount_cents?.gt === 0n) return { _sum: { amount_cents: 5000n } };
        if (where.amount_cents?.lt === 0n) return { _sum: { amount_cents: -1200n } };
        if (where.type?.not === "OPENING") return { _sum: { amount_cents: where.date.lte < where.date.gte ? 0n : 3300n } };
        return { _sum: { amount_cents: 3800n } };
      }),
    },
  };

  vi.doMock("./lib/db", () => ({
    getPrisma: vi.fn(async () => prisma),
  }));

  const mod = await import("./ledgerSummary");
  return { handler: mod.handler, prisma };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("ledger summary active accounting totals", () => {
  test("excludes future openings and rejects impossible or reversed ranges", async () => {
    const { handler } = await loadHandler();
    const before = await handler(event({ from: "2025-01-01", to: "2025-12-31" }));
    expect(JSON.parse(before.body).balance_cents).toBe("0");
    expect((await handler(event({ from: "2026-02-29" }))).statusCode).toBe(400);
    expect((await handler(event({ from: "2026-05-01" }))).statusCode).toBe(400);
  });

  test("limits totals to income and expense but includes transfers in the balance", async () => {
    const { handler, prisma } = await loadHandler();

    const res = await handler(event());
    const body = JSON.parse(res.body);

    expect(res.statusCode).toBe(200);
    expect(prisma.entry.aggregate).toHaveBeenCalledTimes(3);

    const aggregateWheres = prisma.entry.aggregate.mock.calls.map(([args]) => args.where);
    for (const where of aggregateWheres) {
      expect(where.status.notIn).toEqual(inactiveStatuses);
      if (where.amount_cents) expect(where.type.in).toEqual(activeLedgerTypes);
    }
    expect(aggregateWheres[0].amount_cents).toEqual({ gt: 0n });
    expect(aggregateWheres[1].amount_cents).toEqual({ lt: 0n });
    expect(aggregateWheres[2].amount_cents).toBeUndefined();
    expect(aggregateWheres[2].type).toEqual({ not: "OPENING" });
    expect(aggregateWheres[2].date).toEqual({ gte: new Date("2026-01-01T00:00:00Z"), lte: new Date("2026-04-30T00:00:00.000Z") });

    expect(body.totals).toEqual({
      income_cents: "5000",
      expense_cents: "1200",
      net_cents: "3800",
    });
    expect(body.balance_cents).toBe("4300");
  });
});
