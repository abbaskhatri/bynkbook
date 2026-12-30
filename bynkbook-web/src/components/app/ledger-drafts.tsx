"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { AppDialog, DialogNotice } from "@/components/primitives/AppDialog";
import { Button } from "@/components/ui/button";
import { confirmCheckPrint, listLedgerDrafts, type LedgerDraft } from "@/lib/api/checks";
import { formatDateOnlyShort, isFutureDateOnly } from "@/lib/dateOnly";
import { formatUsd, toBigIntSafe } from "@/lib/money";
import { appErrorMessageOrNull } from "@/lib/errors/app-error";

type Props = { businessId: string; accountId: string; accountName: string };
type Result = Awaited<ReturnType<typeof listLedgerDrafts>>;

// Deliberately outside the posted row model, including its balances, exports and matching.
export function LedgerDrafts({ businessId, accountId, accountName }: Props) {
  const client = useQueryClient();
  const key = ["checks", businessId, "review", accountId] as const;
  const [selected, select] = useState<LedgerDraft | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const register = "/checks?businessId=" + encodeURIComponent(businessId);
  const query = useQuery({
    queryKey: key,
    queryFn: () => listLedgerDrafts(businessId, accountId),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const drafts = query.data?.drafts ?? [];
  const previousDrafts = useRef<LedgerDraft[]>([]);
  const canConfirm = !!selected && query.data?.canWrite && !query.isError && !query.isFetching &&
    drafts.some(row => row.id === selected.id && row.check_number === selected.check_number &&
      row.amount_cents === selected.amount_cents && row.payee_name === selected.payee_name &&
      row.issued_date === selected.issued_date);
  const confirm = useMutation({
    retry: false,
    mutationFn: (draft: LedgerDraft) => confirmCheckPrint(businessId, draft),
    onSuccess: async issued => {
      select(null);
      setReceipt("Check #" + issued.check_number + " recorded for " + formatDateOnlyShort(issued.issued_date) + ".");
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData<Result>(key, old => old && { ...old, drafts: old.drafts.filter(d => d.id !== issued.id) });
    },
    onSettled: async () => {
      // Also re-read after an ambiguous timeout. Never repeat the write automatically.
      await Promise.all([key, ...["entries", "ledgerSummary", "entryIssues", "matchPlacement"]
        .map(name => [name, businessId, accountId])].map(queryKey => client.invalidateQueries({ queryKey })));
    },
  });
  useEffect(() => {
    if (!query.data || query.isError) return;
    const current = new Set(query.data.drafts.map(row => row.id));
    const removed = previousDrafts.current.some(row => !current.has(row.id));
    previousDrafts.current = query.data.drafts;
    // A different tab may have confirmed or voided a check while Ledger was open.
    if (removed && !confirm.isPending) {
      for (const name of ["entries", "ledgerSummary", "entryIssues", "matchPlacement"]) {
        void client.invalidateQueries({ queryKey: [name, businessId, accountId] });
      }
    }
  }, [query.data, query.isError, confirm.isPending, client, businessId, accountId]);
  if (!drafts.length && !receipt && !selected && !query.isError) return null;
  return (
    <>
      {receipt && <div role="status" className="flex items-center justify-between gap-2 text-sm">
        {receipt}<Button variant="ghost" size="sm" onClick={() => setReceipt(null)}>Dismiss</Button>
      </div>}
      {query.isError ? (
        <div className="flex items-center gap-2 text-sm" role="alert">
          Couldn’t check for unposted checks.
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : drafts.length > 0 && (
        <section aria-label="Checks awaiting print confirmation" className="rounded-md border border-bb-status-warning-border bg-bb-status-warning-bg px-3 py-1 text-sm">
          <div className="flex flex-wrap items-center gap-x-2 py-1">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <strong>Needs attention · {drafts.length}{query.data?.more ? "+" : ""} unposted {drafts.length === 1 ? "check" : "checks"}</strong>
            <span>Excluded from balance</span>
            <Link className="ml-auto underline" href={register}>Open Checks</Link>
          </div>
          <ul className="max-h-28 overflow-y-auto">
            {drafts.map(d => <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-bb-status-warning-border py-1">
              <span>{formatDateOnlyShort(d.issued_date)}</span>
              <strong>#{d.check_number}</strong>
              <span className="min-w-24 flex-1 truncate" title={d.payee_name}>{d.payee_name}</span>
              <span className="font-semibold tabular-nums">{formatUsd(toBigIntSafe(d.amount_cents))}</span>
              <Button size="sm" variant="outline" aria-label={"Review check #" + d.check_number}
                disabled={confirm.isPending} onClick={() => { confirm.reset(); select(d); void query.refetch(); }}>Review</Button>
            </li>)}
          </ul>
        </section>
      )}
      {selected && <AppDialog open onClose={() => { if (!confirm.isPending) select(null); }}
        title={"Review check #" + selected.check_number} description={accountName} size="sm" disableOverlayClose
        footer={<div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={confirm.isPending} onClick={() => select(null)}>Decide later</Button>
          {query.data?.canWrite && <Button disabled={!canConfirm || confirm.isPending}
            onClick={() => confirm.mutate(selected)}>{confirm.isPending ? "Verifying…" : "Printed correctly"}</Button>}
        </div>}>
        <div className="space-y-3 break-words">
          <strong>{selected.payee_name} · {formatUsd(toBigIntSafe(selected.amount_cents))}</strong>
          <p>Check date {formatDateOnlyShort(selected.issued_date)}{isFutureDateOnly(selected.issued_date) ? " (post-dated)" : ""}</p>
          {selected.memo && <p>{selected.memo}</p>}
          {confirm.isError ? <p role="alert">{appErrorMessageOrNull(confirm.error) ?? "Confirmation could not be verified."} Check the register and ledger before retrying. Do not print again.</p>
            : !query.data?.canWrite ? <p>Ask someone with check permissions to confirm this payment.</p>
            : !canConfirm ? <p role="status">{query.isFetching ? "Checking status…" : "This draft is no longer available for confirmation. Check the register."}</p>
            : <DialogNotice tone="warning">Only confirm if the paper check printed correctly and the payment hasn’t already been entered. This records the payment on the check date and saves the PDF without printing again.</DialogNotice>}
          {!confirm.isPending && <Link href={register} className="inline-block underline">Open Checks to print or void</Link>}
        </div>
      </AppDialog>}
    </>
  );
}
