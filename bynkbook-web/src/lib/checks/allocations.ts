import { parsePlanningAmount } from "../money";

export function checkAllocations(values: Record<string, string>, outstanding: Map<string, bigint>, amount: number) {
  const rows = [];
  let total = 0n;
  for (const [bill_id, value] of Object.entries(values)) {
    const cents = parsePlanningAmount(value);
    if (!cents || BigInt(cents) > (outstanding.get(bill_id) ?? 0n)) return null;
    total += BigInt(cents);
    rows.push({ bill_id, applied_amount_cents: cents });
  }
  return total <= BigInt(amount) ? rows : null;
}
