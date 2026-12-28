"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { listChecks } from "@/lib/api/checks";
import type { AccountsSummaryRow } from "@/lib/api/reports";
import { outstandingChecks, scenario30 } from "@/lib/monthReview";

export default function MonthReview({ business, account, asOf, monthly, links, counts, money }: {
  business: string;
  account: AccountsSummaryRow;
  asOf: string;
  monthly?: { month: string; net_cents: string }[];
  links: string[];
  counts: number[] | null;
  money: (value: string) => { text: string };
}) {
  const checks = useQuery({
    queryKey: ["checks", business, "review"],
    queryFn: () => listChecks(business),
    retry: false,
    staleTime: 0,
  });
  const pending = checks.data && !checks.isError && !checks.isFetching
    ? outstandingChecks(checks.data.checks, account.account_id, checks.data.has_more) : null;
  const projection = monthly && /^(CHECKING|CASH|SAVINGS|BANK)$/i.test(account.type)
    ? scenario30(asOf, account.ledger_balance_cents, monthly) : null;
  const labels = ["Reconcile bank rows", "Review categories", "Resolve issues"];
  const steps = labels.map((label, i) => label + " (" + (counts?.[i] ?? "unavailable") + ")");
  const outstanding = checks.isFetching ? "Checking outstanding payments..."
    : checks.isError ? "Outstanding payments unavailable"
    : pending ? "Outstanding checks today (" + pending.count + ") " + money(String(pending.cents)).text
    : "Check list incomplete. Total withheld.";
  const sync = "Bank status " + (account.bank_connection_status ?? "unavailable") +
    " / Last sync " + (account.bank_last_sync_at ?? "unknown");
  const query = "?businessId=" + encodeURIComponent(business);
  function download() {
    const body = ["Account review for " + account.name, "Ledger date " + asOf,
      "Current queues at " + new Date().toISOString(), sync, ...steps, outstanding,
      "Review statements and reports before closing the business period.", "Reviewer notes", ""].join("\n");
    const url = URL.createObjectURL(new Blob([body], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "account-review-" + asOf + ".txt";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="grid gap-3 py-3 text-sm">
    <p className="break-words">{account.name} | Current queues | {sync}</p>
    <ol className="grid list-decimal gap-2 pl-5 sm:grid-cols-3">
      {steps.map((step, i) => <li key={step}><Link className="underline" href={links[i]}>{step}</Link></li>)}
    </ol>
    <p>{outstanding} | <Link className="underline" href={"/checks" + query}>Review checks</Link></p>
    {checks.isError && <button className="w-fit underline" onClick={() => void checks.refetch()}>Retry checks</button>}
    {projection !== null ? <p>Illustrative balance 30 days after {asOf} <strong>{money(String(projection)).text}</strong>.
      Uses the ledger balance and average daily net flow over three prior full calendar months.
      Excludes future commitments. Checks already booked are counted once. Verify before planning payments.</p>
      : <p>For a 30-day scenario, select a cash account with three complete months of activity.</p>}
    <div className="flex flex-wrap items-center gap-4">
      <Link className="underline" href={"/reports" + query}>Verify reports</Link>
      <Link className="underline" href={"/closed-periods" + query}>Review business close</Link>
      <button className="underline" disabled={checks.isFetching} onClick={download}>Download accountant checklist (.txt)</button>
    </div>
  </section>;
}
