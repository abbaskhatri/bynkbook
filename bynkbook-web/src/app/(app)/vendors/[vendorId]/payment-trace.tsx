import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AppDialog } from "@/components/primitives/AppDialog";
import { Button } from "@/components/ui/button";
import { listMatchGroups, type MatchGroupItem } from "@/lib/api/match-groups";
import { formatUsdSafe } from "@/lib/money";

type Payment = {
  entry_id: string;
  account_id?: string;
  date: string;
  payee: string;
  check_number?: string;
  amount_cents: string;
  applied_cents: string;
  unapplied_cents: string;
  applied_bills: Array<{ bill_id: string; memo?: string; invoice_date: string; applied_amount_cents: string }>;
};

export function PaymentTrace({ businessId, payment, onClose, onApply, canApply }: {
  businessId: string;
  payment: Payment;
  onClose: () => void;
  onApply: (accountId: string) => void;
  canApply: boolean;
}) {
  const accountId = payment.account_id ?? "";
  const groups = useQuery({
    queryKey: ["paymentTrace", businessId, accountId, payment.entry_id],
    enabled: !!accountId,
    queryFn: async ({ signal }) => {
      const result = await listMatchGroups({ businessId, accountId, entryId: payment.entry_id, signal });
      // Older servers may ignore the entry filter. Verify membership before displaying links.
      return (result.items as MatchGroupItem[]).filter(group => group.status === "ACTIVE" && group.entries.some(entry => entry.entry_id === payment.entry_id));
    },
  });
  const banks = groups.data?.flatMap(group => group.banks) ?? [];
  return <AppDialog open onClose={onClose} size="md" title={payment.check_number ? `Check #${payment.check_number}` : "Payment details"}
    footer={<div className="flex justify-end gap-2"><Button variant="outline" onClick={onClose}>Close</Button>
      {canApply && accountId && <Button onClick={() => onApply(accountId)}>Manage allocations</Button>}</div>}>
    <div className="space-y-4">
      <div><p className="text-xs text-bb-text-muted">{payment.date} · {payment.payee}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{formatUsdSafe(payment.amount_cents)}</p></div>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-bb-surface-soft p-3">
        {[["Applied", payment.applied_cents], ["Unapplied", payment.unapplied_cents]].map(([label, cents]) =>
          <div key={label}><dt className="text-xs text-bb-text-muted">{label}</dt><dd className="font-semibold tabular-nums">{formatUsdSafe(cents)}</dd></div>)}
      </dl>
      <section><h3 className="text-sm font-semibold">Invoice allocations</h3>
        {payment.applied_bills?.length ? <ul className="divide-y divide-bb-border">{payment.applied_bills.map(bill =>
          <li key={bill.bill_id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span className="min-w-0 break-words">{bill.memo || `Invoice · ${bill.bill_id.slice(-8)}`}<small className="block text-bb-text-muted">{bill.invoice_date}</small></span>
            <span className="tabular-nums">{formatUsdSafe(bill.applied_amount_cents)}</span></li>)}</ul> : <p className="text-sm text-bb-text-muted">No invoices allocated.</p>}
      </section>
      <section><h3 className="text-sm font-semibold">Bank transactions in active matches</h3>
        {!accountId ? <p className="text-sm text-bb-text-muted">Account information unavailable.</p>
          : groups.isError ? <button className="text-sm text-primary underline" onClick={() => void groups.refetch()}>Couldn’t load matches. Retry</button>
          : groups.isLoading ? <p role="status" className="text-sm text-bb-text-muted">Loading matches…</p>
          : banks.length ? <ul>{banks.map(bank => <li key={bank.match_group_id + bank.bank_transaction_id}>
            <Link className="flex min-h-11 items-center justify-between gap-3 text-sm text-primary hover:underline"
              href={`/reconcile?${new URLSearchParams({ businessId, accountId, focusBankTxnId: bank.bank_transaction_id })}`}>
              <span>View bank record · {bank.bank_transaction_id.slice(-8)}</span><span className="tabular-nums">{formatUsdSafe(bank.matched_amount_cents)}</span>
            </Link></li>)}</ul> : <p className="text-sm text-bb-text-muted">No active bank match for this payment.</p>}
      </section>
    </div>
  </AppDialog>;
}
