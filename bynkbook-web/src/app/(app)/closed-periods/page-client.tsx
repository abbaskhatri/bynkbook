"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

import { PageHeader } from "@/components/app/page-header";
import { AppDialog } from "@/components/primitives/AppDialog";
import { DialogFooter } from "@/components/primitives/DialogFooter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Lock } from "lucide-react";

import { InlineBanner } from "@/components/app/inline-banner";
import { EmptyStateCard } from "@/components/app/empty-state";
import { appErrorMessageOrNull } from "@/lib/errors/app-error";

import { useBusinesses } from "@/lib/queries/useBusinesses";
import { listClosedPeriods, reopenPeriod } from "@/lib/api/closedPeriods";
import { getActivity } from "@/lib/api/activity";

import { CloseThroughControl } from "./close-through-control";

export default function ClosedPeriodsPageClient() {
  const sp = useSearchParams();
  const businessesQ = useBusinesses();

  const bizIdFromUrl = sp.get("businessId") ?? sp.get("businessesId") ?? null;
  const businessId = bizIdFromUrl ?? (businessesQ.data?.[0]?.id ?? null);

  return <BusinessCloseWorkspace key={businessId ?? ""} businessId={businessId} businessesQ={businessesQ} focus={(sp.get("focus") ?? "").toLowerCase()} />;
}

function BusinessCloseWorkspace({ businessId, businessesQ, focus }: {
  businessId: string | null;
  businessesQ: ReturnType<typeof useBusinesses>;
  focus: string;
}) {
  const myRole = useMemo(() => {
    if (!businessId) return null;
    const b = (businessesQ.data ?? []).find((x: any) => x?.id === businessId);
    return String(b?.role ?? "").toUpperCase();
  }, [businessId, businessesQ.data]);

  const canReopen = myRole === "OWNER";
  const canClose = myRole === "OWNER" || myRole === "ADMIN";


  const reopenSectionRef = useRef<HTMLDivElement | null>(null);
  const [reopenPulse, setReopenPulse] = useState(false);

  // Deterministic reopen confirm
  const [reopenMonth, setReopenMonth] = useState<string>("");
  const [confirmReopenOpen, setConfirmReopenOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [errSource, setErrSource] = useState<"load" | "action">("load");

  const bannerMsg = err || appErrorMessageOrNull(businessesQ.error) || null;

  const [rows, setRows] = useState<any[]>([]);
  const [closedThroughDate, setClosedThroughDate] = useState<string | null>(null);

  // Recent close/reopen actions (real only; otherwise hidden)
  const [recentActions, setRecentActions] = useState<any[] | null>(null);

  useEffect(() => {
    if (focus !== "reopen") return;

    // Wait a tick for layout/render
    const t1 = window.setTimeout(() => {
      reopenSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      setReopenPulse(true);

      const t2 = window.setTimeout(() => setReopenPulse(false), 2000);
      return () => window.clearTimeout(t2);
    }, 50);

    return () => window.clearTimeout(t1);
  }, [focus]);

  async function refresh() {
    if (!businessId) return;
    setLoading(true);
    setErr(null);
    try {
      const res = await listClosedPeriods(businessId);
      setRows(res.periods ?? []);
      setClosedThroughDate(res.closed_through_date ?? null);

      // Load recent actions ONLY if Activity Log actually has real closed-period events
      try {
        const [a1, a2] = await Promise.all([
          getActivity(businessId, { limit: 10, eventType: "CLOSED_PERIOD_CLOSED" }),
          getActivity(businessId, { limit: 10, eventType: "CLOSED_PERIOD_REOPENED" }),
        ]);
        const merged = [...(a1.items ?? []), ...(a2.items ?? [])]
          .sort((x: any, y: any) => String(y.created_at).localeCompare(String(x.created_at)))
          .slice(0, 10);

        setRecentActions(merged.length ? merged : null); // hide section if empty
      } catch {
        setRecentActions(null); // hide (no placeholders)
      }

    } catch (e: any) {
      setErrSource("load");
      setErr(appErrorMessageOrNull(e) ?? "Something went wrong. Try again.");
    } finally {
      setLoading(false);
    }
  }

  async function onReopen(m: string) {
    if (!businessId) return;
    setLoading(true);
    setErr(null);
    try {
      await reopenPeriod(businessId, m);
      setConfirmReopenOpen(false);
      setReopenMonth("");
      await refresh();
    } catch (e: any) {
      setErrSource("action");
      setErr(appErrorMessageOrNull(e) ?? "Something went wrong. Try again.");
    } finally {
      setLoading(false);
    }
  }

  function todayYmdLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  const todayYmd = useMemo(() => todayYmdLocal(), []);

  // Auto-load once businessId is known (deterministic; avoids useState side-effects)
  useEffect(() => {
    if (!businessId) return;
    if (rows.length !== 0) return;
    if (loading) return;
    if (err) return;
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  return (
    <div className="flex flex-col gap-2 overflow-hidden max-w-6xl">
      <div className="bb-page-command-surface rounded-xl overflow-visible">
        <div className="px-3 pt-2">
          <PageHeader
            icon={<Lock className="h-4 w-4" />}
            title="Closed periods"
            subtitle="Close periods are enforced on all mutations across the app."
            right={
              <Button variant="outline" className="h-7 px-3 text-xs" onClick={refresh} disabled={loading || !businessId}>
                Refresh
              </Button>
            }
          />
        </div>

        <div className="mt-2 h-px bg-bb-border" />

        {bannerMsg ? (
          <div className="px-3 pb-2">
            <InlineBanner
              title={errSource === "action" ? "Couldn’t update closed periods" : "Can’t load closed periods"}
              message={bannerMsg}
              onRetry={errSource === "load" && businessId ? refresh : null}
            />
          </div>
        ) : null}

        {!businessId && !businessesQ.isLoading ? (
          <div className="px-3 pb-2">
            <EmptyStateCard
              title="No business yet"
              description="Create a business to start using BynkBook."
              primary={{ label: "Create business", href: "/settings?tab=business" }}
              secondary={{ label: "Reload", onClick: () => void businessesQ.refetch() }}
            />
          </div>
        ) : null}
      </div>

      <Card className="gap-2 py-3">
        <CardHeader className="px-3 pb-0">
          <CardTitle className="text-sm">Close period</CardTitle>
        </CardHeader>

        <CardContent className="space-y-3 px-3">
          {/* Current status */}
          <div className="rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2">
            <div className="text-[11px] font-semibold text-bb-text-muted">Closed through</div>
            <div className="mt-0.5 text-sm tabular-nums">
              {closedThroughDate ? (
                <span className="font-medium">{closedThroughDate}</span>
              ) : (
                <span className="text-bb-text-muted">Not closed</span>
              )}
            </div>
            <div className="mt-1 text-xs text-bb-text-muted">
              Ledger entries and category changes are locked through this date. Reopen the latest period first.
            </div>
          </div>

          {/* Close-through control (Month / Week / Custom) */}
          <div className="rounded-md border border-bb-border px-3 py-3">
            <CloseThroughControl
              businessId={businessId}
              todayYmd={todayYmd}
              loading={loading}
              canClose={canClose}
              canReopen={canReopen}
              onError={(message) => {
                setErr(message);
                if (message) setErrSource("action");
              }}
              onLoadingChange={setLoading}
              refresh={refresh}
            />
          </div>

          {/* Confirm reopen (OWNER only; deterministic month) */}
          <AppDialog
            open={confirmReopenOpen}
            onClose={() => {
              setConfirmReopenOpen(false);
              setReopenMonth("");
            }}
            title="Reopen month"
            size="sm"
            footer={
              <DialogFooter
                right={
                  <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={() => {
                      setConfirmReopenOpen(false);
                      setReopenMonth("");
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={loading || !canReopen || !reopenMonth}
                    title={!canReopen ? "Only OWNER can reopen" : "Confirm reopen"}
                    onClick={() => onReopen(reopenMonth)}
                  >
                    Confirm reopen
                  </Button>
                  </>
                }
              />
            }
          >
            <div className="space-y-2 text-xs text-bb-text-muted">
              <p>
                You are about to reopen{" "}
                <span className="font-medium tabular-nums text-bb-text">{reopenMonth || "—"}</span>.
              </p>
              <p>{rows[1]?.month ? "Entries after " + rows[1].month + " will become editable." : "This removes the last closing boundary. All earlier months will become editable."} Only the owner can reopen.</p>
            </div>
          </AppDialog>

          {/* Closed months table */}
          <div
            ref={reopenSectionRef}
            className={reopenPulse ? "rounded-xl ring-2 ring-primary/30 ring-offset-2 ring-offset-bb-app-bg" : ""}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="text-sm font-medium">Closed months</div>
            </div>

            {loading && rows.length === 0 ? (
              <div className="text-sm text-bb-text-muted">Loading…</div>
            ) : rows.length === 0 ? (
              <div className="text-sm text-bb-text-muted">No closed periods yet.</div>
            ) : (
              <div className="rounded-md border border-bb-border overflow-hidden">
                <div className="grid grid-cols-[140px_1fr_220px] bg-bb-surface-soft text-[11px] font-semibold text-bb-text-muted px-3 h-9 items-center border-b border-bb-border">
                  <div>Month</div>
                  <div>Closed by</div>
                  <div className="text-right">Actions</div>
                </div>

                {rows.map((r: any) => (
                  <div
                    key={r.month}
                    className="grid grid-cols-[140px_1fr_220px] px-3 h-9 items-center border-b border-bb-border-muted text-sm"
                  >
                    <div className="tabular-nums">{r.month}</div>
                    <div className="truncate text-bb-text-muted">
                      {r.closed_by_user_id ? "Closed by team member" : "System"}
                    </div>
                    <div className="flex justify-end">
                      <Button
                        variant="outline"
                        className="h-7 px-3 text-xs"
                        disabled={!canReopen || loading || !r?.month || r.month !== rows[0]?.month}
                        title={!canReopen ? "Only OWNER can reopen" : "Reopen month"}
                        onClick={() => {
                          setReopenMonth(String(r.month ?? ""));
                          setConfirmReopenOpen(true);
                        }}
                      >
                        Reopen
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Recent actions (ONLY if real events exist) */}
          {recentActions ? (
            <div className="rounded-md border border-bb-border overflow-hidden">
              <div className="bg-bb-surface-soft px-3 h-9 flex items-center text-[11px] font-semibold text-bb-text-muted border-b border-bb-border">
                Recent period actions
              </div>
              <div className="divide-y divide-bb-border-muted">
                {recentActions.map((a: any) => (
                  <div key={a.id ?? `${a.event_type}-${a.created_at}`} className="px-3 py-2 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-bb-text">
                        <span className="font-medium">{a.event_type}</span>
                        {a?.payload_json?.through_date ? (
                          <span className="text-bb-text-muted"> — through {String(a.payload_json.through_date)}</span>
                        ) : a?.payload_json?.month ? (
                          <span className="text-bb-text-muted"> — {String(a.payload_json.month)}</span>
                        ) : null}
                      </div>
                      <div className="text-xs text-bb-text-muted tabular-nums">{String(a.created_at ?? "")}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
