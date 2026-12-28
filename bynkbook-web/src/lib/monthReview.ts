import type { CheckPayment } from "./api/checks";

export function outstandingChecks(checks: CheckPayment[], account: string, more?: boolean) {
  if (more !== false) return null;
  const pending = checks.filter(row => row.account_id === account && row.status === "OUTSTANDING");
  return { count: pending.length, cents: pending.reduce((sum, row) => sum + BigInt(row.amount_cents), 0n) };
}

// Use three consecutive completed calendar months. Never substitute zero for missing data.
export function scenario30(asOf: string, balance: string, monthly: { month: string; net_cents: string }[]) {
  const [year, month] = asOf.split("-").map(Number);
  const end = Date.UTC(year, month - 1, 1);
  const start = Date.UTC(year, month - 4, 1);
  let total = 0n;
  for (let back = 1; back <= 3; back++) {
    const key = new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 7);
    const hits = monthly.filter(row => row.month === key);
    if (hits.length !== 1 || !/^-?[0-9]+$/.test(hits[0].net_cents)) return null;
    total += BigInt(hits[0].net_cents);
  }
  return BigInt(balance) + total * 30n / BigInt((end - start) / 86400000);
}
