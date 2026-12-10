import Link from "next/link";
import { ArrowRight, CalendarCheck2, Clock3 } from "lucide-react";
import type { OperationsOverview } from "@/lib/api/operations";

export function CloseChecklist({ overview, businessId }: { overview: OperationsOverview; businessId: string }) {
  const counts = overview.close_readiness.blockers;
  const query = new URLSearchParams({ businessId });
  const unmatched = overview.bank_health.accounts.filter((row) => row.unmatched_count > 0);
  const reconcileQuery = new URLSearchParams(query);
  if (unmatched.length === 1) reconcileQuery.set("accountId", unmatched[0].account_id);
  const tasks = [
    { count: counts.unhealthy_bank_connections, title: "Review bank connections", href: "#bank-health" },
    { count: counts.unmatched_bank_transactions, title: "Match posted transactions", href: unmatched.length === 1 ? `/reconcile?${reconcileQuery}` : "#bank-health" },
    { count: counts.uncategorized_entries, title: "Review transaction categories", href: `/category-review?${query}` },
    { count: counts.open_issues, title: "Resolve open issues", href: `/issues?${query}` },
  ].filter((task) => task.count > 0);

  return (
    <section aria-labelledby="close-checklist-title" className="rounded-xl border border-bb-border bg-bb-surface-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="close-checklist-title" className="flex items-center gap-2 text-base font-semibold">
          <CalendarCheck2 className="h-5 w-5 text-primary" />Close checklist
        </h2>
        <Link className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary hover:underline" href={`/closed-periods?${query}`}>
          Review periods <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
      {tasks.length > 0 && (
        <ul className="divide-y divide-bb-border rounded-lg border border-bb-border">
          {tasks.map((task) => (
            <li key={task.title}><Link href={task.href} className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-bb-surface-soft focus-visible:outline-primary">
              <span>{task.title}</span>
              <span className="flex items-center gap-3 font-semibold tabular-nums">{task.count}<ArrowRight aria-hidden="true" className="h-4 w-4 text-bb-text-muted" /></span>
            </Link></li>
          ))}
        </ul>
      )}
      {counts.pending_bank_transactions > 0 && <p className="mt-2 flex items-center gap-2 text-sm text-bb-text-muted">
        <Clock3 aria-hidden="true" className="h-4 w-4 shrink-0" />
        Waiting for the bank to post {counts.pending_bank_transactions} pending {counts.pending_bank_transactions === 1 ? "transaction" : "transactions"}.
      </p>}
      {overview.close_readiness.ready && <p className="text-sm text-bb-text-muted">All business-wide checks are clear. Choose a period to review its closing balance.</p>}
    </section>
  );
}
