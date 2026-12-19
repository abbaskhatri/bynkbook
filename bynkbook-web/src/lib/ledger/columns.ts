import type { UiType } from "./helpers";
import { parsePlanningAmount } from "../money";

// A blank filter is off. A malformed amount must not silently match all rows.
export function filterCents(input: string) {
  const value = input.trim();
  if (!value) return null;
  const magnitude = value.replace(/^\((.*)\)$/, "$1").replace(/^[+-]/, "");
  return parsePlanningAmount(magnitude) ?? Number.NaN;
}

export const layouts = {
  simple: ["Money in", "Money out"],
  accounting: ["Debit", "Credit"],
  compact: ["Amount"],
} as const;
export type Layout = keyof typeof layouts;

export function readLayout(value: string | null): Layout {
  return value === "accounting" || value === "compact" ? value : "simple";
}

// The ledger stores a card debt as a negative balance. A payment reduces
// the liability (debit, positive delta), a purchase increases it (credit).
export function columnFor(cents: bigint, layout: Layout) {
  return layout !== "compact" && cents < 0n ? 1 : 0;
}

export function signedDecimal(cents: string) {
  const value = BigInt(cents);
  const abs = value < 0n ? -value : value;
  return (value < 0n ? "-" : "") + String(abs / 100n) + "." + String(abs % 100n).padStart(2, "0");
}

// Always send an existing transfer from its original source. Direction
// is relative to the URL account, including edits made on the receiving side.
export function transferEdit(account: string, other: string | null | undefined,
  direction: "IN" | "OUT" | null | undefined, signedCents: number) {
  if (!account || !other || other === account || !direction) return null;
  return direction === "IN"
    ? { scope: other, destination: account, cents: -signedCents }
    : { scope: account, destination: other, cents: signedCents };
}

export function amountChange(type: UiType, layout: Layout, column: number, text: string) {
  const raw = text.trim().replace(/^\+/, "").replace(/^\$/, "");
  if (layout !== "compact" && /^-/.test(raw)) return null;
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d{0,2})?$/.test(raw)) return null;
  const negative = layout === "compact" ? raw.startsWith("-") : column === 1;
  const digits = raw.replace(/^-/, "").replaceAll(",", "").replace(/^\./, "0.");
  const nextType: UiType = type === "TRANSFER" || type === "ADJUSTMENT"
    ? type : negative ? "EXPENSE" : "INCOME";
  return { type: nextType, amountStr: negative && raw ? "-" + digits : digits };
}

type Movement = {
  amountCents: string;
  isDeleted: boolean;
  isOpeningBalanceEntry: boolean;
  balanceStr: string;
  balanceNeg: boolean;
};

// Page movements include transfers and adjustments. Profit reports still
// use the original transaction types. Never sum running balances.
export function pageMovements(rows: readonly Movement[]) {
  let incoming = 0n;
  let outgoing = 0n;
  let ending: Movement | undefined;
  for (const row of rows) {
    if (row.isDeleted) continue;
    ending ??= row;
    if (row.isOpeningBalanceEntry) continue;
    const cents = BigInt(row.amountCents);
    if (cents < 0n) outgoing -= cents;
    else incoming += cents;
  }
  return { incoming, outgoing, net: incoming - outgoing,
    balanceStr: ending?.balanceStr ?? "-", balanceNeg: ending?.balanceNeg ?? false };
}
