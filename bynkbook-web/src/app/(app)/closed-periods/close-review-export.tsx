import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getAccountsSummary } from "@/lib/api/reports";
import { listClosedPeriods, previewClosedPeriods } from "@/lib/api/closedPeriods";
import { downloadCsv } from "@/lib/csv";

export function CloseReviewExport({ businessId, from, to }: { businessId: string; from: string; to: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function download() {
    setBusy(true);
    setError(false);
    try {
      const previous = new Date(from + "T00:00:00Z");
      previous.setUTCDate(previous.getUTCDate() - 1);
      const summary = (asOf: string) => getAccountsSummary(businessId, { asOf, accountId: "all", includeArchived: true });
      const [opening, ending, review, periods] = await Promise.all([
        summary(previous.toISOString().slice(0, 10)), summary(to),
        previewClosedPeriods({ businessId, accountId: "all", from, to }), listClosedPeriods(businessId),
      ]);
      if (!active.current) return;
      const rows: string[][] = [["Scope", businessId, "Period start", from], ["Scope", businessId, "Period end", to],
        ["Scope", businessId, "Generated UTC", new Date().toISOString()]];
      for (const [label, report] of [["Opening", opening], ["Ending", ending]] as const) {
        for (const row of report.rows) rows.push([label + " ledger cents", row.account_id, row.name, row.ledger_balance_cents ?? row.balance_cents]);
      }
      for (const [label, value] of Object.entries(review.stats)) rows.push(["Readiness", businessId, label, String(value)]);
      for (const month of review.months_affected as string[]) {
        const signoff = periods.periods.find(period => period.month === month);
        rows.push(["Close status", month, "Status", signoff ? "Closed" : "Open"]);
        if (signoff) rows.push(["Close status", month, "Closed by", signoff.closed_by_user_id], ["Close status", month, "Closed at", signoff.closed_at]);
      }
      downloadCsv(`bynkbook-close-review-${businessId}-${from}-${to}.csv`, ["Section", "Record", "Field", "Value"], rows);
    } catch {
      if (active.current) setError(true);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  return <div className="flex flex-wrap items-center gap-2">
    {error && <span role="alert" className="text-xs text-bb-status-danger-fg">Couldn’t load the complete review. Try again.</span>}
    <Button variant="outline" disabled={busy} onClick={download}>{busy ? "Preparing CSV…" : "Download close review"}</Button>
  </div>;
}
