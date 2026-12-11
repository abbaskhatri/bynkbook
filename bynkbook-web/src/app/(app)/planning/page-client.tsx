"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
// Auth is handled by AppShell

import { useBusinesses } from "@/lib/queries/useBusinesses";
import { getBudgets, putBudgets, type BudgetRow } from "@/lib/api/budgets";
import { listCategories, type CategoryRow } from "@/lib/api/categories";
import { listGoals, createGoal, type GoalRow } from "@/lib/api/goals";

import { PageHeader } from "@/components/app/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppDialog } from "@/components/primitives/AppDialog";
import { LedgerTableShell } from "@/components/ledger/ledger-table-shell";
import { inputH7, tabButtonClass } from "@/components/primitives/tokens";

import { InlineBanner } from "@/components/app/inline-banner";
import { EmptyStateCard } from "@/components/app/empty-state";
import { appErrorMessageOrNull } from "@/lib/errors/app-error";

import { PieChart, Target, ChevronLeft, ChevronRight } from "lucide-react";

type TabKey = "budgets" | "goals";

function ymNow(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function ymAdd(month: string, delta: number): string {
  const [yy, mm] = month.split("-").map((x) => Number(x));
  const d = new Date(Date.UTC(yy, mm - 1, 1));
  d.setUTCMonth(d.getUTCMonth() + delta);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

import { formatUsd, formatUsdSafe, parsePlanningAmount, toBigIntSafe } from "@/lib/money";

function centsToInput(raw: string) {
  return formatUsd(toBigIntSafe(raw), { dollarSign: false }).replaceAll(",", "");
}

export default function PlanningPageClient() {
  const router = useRouter();
  const sp = useSearchParams();

  // Auth is handled by AppShell

  const businessesQ = useBusinesses();
  const bizIdFromUrl = sp.get("businessId") ?? sp.get("businessesId");

  const selectedBusinessId = useMemo(() => {
    const list = businessesQ.data ?? [];
    if (bizIdFromUrl) return bizIdFromUrl;
    return list[0]?.id ?? null;
  }, [bizIdFromUrl, businessesQ.data]);

  const selectedBiz = useMemo(() => {
    const list: any[] = (businessesQ.data as any[]) ?? [];
    if (!selectedBusinessId) return null;
    return list.find((b) => String(b.id) === String(selectedBusinessId)) ?? null;
  }, [businessesQ.data, selectedBusinessId]);

  // Reuse existing effective canWrite logic (same role allowlist as the rest of the app)
  const canWrite = useMemo(() => {
    const roleRaw =
      (selectedBiz as any)?.role ??
      (selectedBiz as any)?.my_role ??
      (selectedBiz as any)?.user_role ??
      (selectedBiz as any)?.membership_role ??
      null;

    const r = String(roleRaw ?? "").trim().toUpperCase();
    return r === "OWNER" || r === "ADMIN" || r === "BOOKKEEPER" || r === "ACCOUNTANT";
  }, [selectedBiz]);

  const noWriteTitle = "You don’t have permission to edit. Ask an admin for access.";

  useEffect(() => {
    if (businessesQ.isLoading) return;
    if (!selectedBusinessId) return;
    if (!sp.get("businessId")) router.replace(`/planning?businessId=${selectedBusinessId}`);
  }, [businessesQ.isLoading, selectedBusinessId, router, sp]);

  return <PlanningWorkspace key={selectedBusinessId ?? ""} {...{ businessesQ, selectedBusinessId, canWrite, noWriteTitle }} />;
}

function PlanningWorkspace({ businessesQ, selectedBusinessId, canWrite, noWriteTitle }: {
  businessesQ: ReturnType<typeof useBusinesses>;
  selectedBusinessId: string | null;
  canWrite: boolean;
  noWriteTitle: string;
}) {
  const [tab, setTab] = useState<TabKey>("budgets");
  const [goalsRequested, setGoalsRequested] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  function retryPlanning() {
    void businessesQ.refetch();
    setReloadToken((value) => value + 1);
  }

  // ---------------- Budgets state ----------------
  const [month, setMonth] = useState<string>(ymNow());
  const [budgetRows, setBudgetRows] = useState<BudgetRow[]>([]);
  const [budgetsLoading, setBudgetsLoading] = useState(false);

  const [draftByCatId, setDraftByCatId] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [budgetsErr, setBudgetsErr] = useState<string | null>(null);

  const { budgetsDirty, invalidBudget } = useMemo(() => {
    let budgetsDirty = false;
    let invalidBudget = false;
    for (const row of budgetRows) {
      const draft = draftByCatId[row.category_id];
      if (draft == null || draft === centsToInput(row.budget_cents)) continue;
      const cents = parsePlanningAmount(draft);
      if (cents === null) invalidBudget = true;
      if (String(cents) !== row.budget_cents) budgetsDirty = true;
    }
    return { budgetsDirty, invalidBudget };
  }, [budgetRows, draftByCatId]);

  useEffect(() => {
    if (!selectedBusinessId) return;

    let alive = true;
    (async () => {
      setBudgetsLoading(true);
      setBudgetsErr(null);
      try {
        const res = await getBudgets(selectedBusinessId, month);
        if (!alive) return;
        setBudgetRows(res.rows ?? []);
        const nextDraft: Record<string, string> = {};
        for (const r of res.rows ?? []) nextDraft[r.category_id] = centsToInput(r.budget_cents);
        setDraftByCatId(nextDraft);
      } catch (e: any) {
        if (!alive) return;
        setBudgetRows([]);
        setDraftByCatId({});
        setBudgetsErr(appErrorMessageOrNull(e) ?? "Something went wrong. Try again.");
      } finally {
        if (alive) setBudgetsLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [selectedBusinessId, month, reloadToken]);

  async function onSaveBudgets() {
    if (!selectedBusinessId) return;
    setSaving(true);
    setBudgetsErr(null);

    try {
      const updates = budgetRows
        .map((r) => {
          const draft = draftByCatId[r.category_id] ?? centsToInput(r.budget_cents);
          if (draft === centsToInput(r.budget_cents)) return null;
          const cents = parsePlanningAmount(draft);
          if (cents === null) throw new Error(`Enter a valid USD budget for ${r.category_name}.`);
          if (String(cents) === String(r.budget_cents)) return null;
          return { category_id: r.category_id, budget_cents: cents };
        })
        .filter(Boolean) as Array<{ category_id: string; budget_cents: number }>;

      if (updates.length === 0) {
        setSaving(false);
        return;
      }

      const res = await putBudgets(selectedBusinessId, month, updates);
      const failed = (res.results ?? []).filter((r: any) => !r.ok);
      if (failed.length) setBudgetsErr(`Some rows failed to save (${failed.length}).`);

      const fresh = await getBudgets(selectedBusinessId, month);
      setBudgetRows(fresh.rows ?? []);
      const nextDraft: Record<string, string> = {};
      const failedIds = new Set(failed.map((r) => r.category_id));
      for (const r of fresh.rows ?? []) {
        nextDraft[r.category_id] = failedIds.has(r.category_id) ? draftByCatId[r.category_id] : centsToInput(r.budget_cents);
      }
      setDraftByCatId(nextDraft);
    } catch (e: any) {
      setBudgetsErr(appErrorMessageOrNull(e) ?? "Something went wrong. Try again.");
    } finally {
      setSaving(false);
    }
  }

  // ---------------- Goals state ----------------
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [goalRows, setGoalRows] = useState<GoalRow[]>([]);
  const [goalsLoading, setGoalsLoading] = useState(false);
  const [goalsErr, setGoalsErr] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createCategoryId, setCreateCategoryId] = useState("");
  const [createMonthStart, setCreateMonthStart] = useState(ymNow());
  const [createMonthEnd, setCreateMonthEnd] = useState<string>("");
  const [createTarget, setCreateTarget] = useState("0.00");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!selectedBusinessId || !goalsRequested) return;

    let alive = true;
    (async () => {
      setGoalsLoading(true);
      setGoalsErr(null);
      try {
        const [cats, goals] = await Promise.all([
          listCategories(selectedBusinessId, { includeArchived: false }),
          listGoals(selectedBusinessId),
        ]);
        if (!alive) return;
        setCategories(cats.rows ?? []);
        setGoalRows(goals.rows ?? []);
        setCreateCategoryId((id) => cats.rows?.some((c) => c.id === id) ? id : cats.rows?.[0]?.id ?? "");
      } catch (e: any) {
        if (!alive) return;
        setCategories([]);
        setGoalRows([]);
        setGoalsErr(appErrorMessageOrNull(e) ?? "Something went wrong. Try again.");
      } finally {
        if (alive) setGoalsLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [selectedBusinessId, reloadToken, goalsRequested]);

  const goalsKpi = useMemo(() => {
    const total = goalRows.length;
    const active = goalRows.filter((r) => String(r.status).toUpperCase() === "ACTIVE").length;
    const paused = goalRows.filter((r) => String(r.status).toUpperCase() === "PAUSED").length;
    const archived = goalRows.filter((r) => String(r.status).toUpperCase() === "ARCHIVED").length;
    return { total, active, paused, archived };
  }, [goalRows]);

  async function onCreateGoal() {
    if (!selectedBusinessId) return;
    setGoalsErr(null);

    const name = createName.trim();
    if (!name) return setGoalsErr("Name is required.");
    if (!createCategoryId) return setGoalsErr("Category is required.");
    if (!/^\d{4}-\d{2}$/.test(createMonthStart)) return setGoalsErr("Start month must be YYYY-MM.");
    if (createMonthEnd && !/^\d{4}-\d{2}$/.test(createMonthEnd)) return setGoalsErr("End month must be YYYY-MM.");
    const target_cents = parsePlanningAmount(createTarget);

    if (target_cents === null) return setGoalsErr("Enter a nonnegative USD target with up to two decimal places.");
    if (createMonthEnd && createMonthEnd < createMonthStart) return setGoalsErr("End month must be on or after the start month.");

    setCreating(true);
    try {
      await createGoal(selectedBusinessId, {
        name,
        category_id: createCategoryId,
        month_start: createMonthStart,
        month_end: createMonthEnd ? createMonthEnd : null,
        target_cents,
        status: "ACTIVE",
      });

      const fresh = await listGoals(selectedBusinessId);
      setGoalRows(fresh.rows ?? []);

      setCreateOpen(false);
      setCreateName("");
      setCreateTarget("0.00");
      setCreateMonthStart(ymNow());
      setCreateMonthEnd("");
    } catch (e: any) {
      setGoalsErr(appErrorMessageOrNull(e) ?? "Something went wrong. Try again.");
    } finally {
      setCreating(false);
    }
  }

  // Auth handled by AppShell

  return (
    <div className="flex flex-col gap-2 max-w-6xl">
      {/* Header shell (match Reports) */}
      <div className="rounded-xl border border-bb-border bg-bb-surface-card shadow-sm overflow-hidden">
        <div className="px-3 pt-2">
          <PageHeader
            icon={tab === "budgets" ? <PieChart className="h-4 w-4" /> : <Target className="h-4 w-4" />}
            title="Planning"
            right={
              tab === "budgets" ? (
                <Button
                  type="button"
                  className="h-7 px-3 text-xs"
                  disabled={!canWrite || !budgetsDirty || invalidBudget || saving || budgetsLoading}
                  onClick={onSaveBudgets}
                  title={!canWrite ? noWriteTitle : undefined}
                >
                  {saving ? "Saving…" : "Save"}
                </Button>
              ) : (
                <Button
                  type="button"
                  className="h-7 px-3 text-xs"
                  onClick={() => { setGoalsErr(null); setCreateOpen(true); }}
                  disabled={!selectedBusinessId || !canWrite || goalsLoading}
                  title={!canWrite ? noWriteTitle : undefined}
                >
                  New goal
                </Button>
              )
            }
          />
        </div>

        <div className="mt-2 h-px bg-bb-border" />

        {/* Tabs row */}
        <div className="px-3 py-2">
          <div className="flex gap-2 text-sm">
            {[
              { key: "budgets", label: "Budgets" },
              { key: "goals", label: "Goals" },
            ].map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={tab === t.key}
                onClick={() => {
                  setTab(t.key as TabKey);
                  if (t.key === "goals") setGoalsRequested(true);
                }}
                className={tabButtonClass(tab === t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-px bg-bb-border" />

        {/* Context row */}
        <div className="px-3 py-2 flex items-center justify-between">
          {tab === "budgets" ? (
            <div className="flex items-center gap-2">
              <div className="text-xs text-bb-text-muted">Month</div>
              <Button type="button" variant="outline" className="h-7 w-7 px-0" disabled={saving} onClick={() => setMonth((m) => ymAdd(m, -1))} title="Previous month">
                <ChevronLeft className="h-5 w-5" />
              </Button>
              <div className="text-xs text-bb-text tabular-nums">{month}</div>
              <Button type="button" variant="outline" className="h-7 w-7 px-0" disabled={saving} onClick={() => setMonth((m) => ymAdd(m, 1))} title="Next month">
                <ChevronRight className="h-4 w-4" />
              </Button>
              <div className="ml-2 text-[11px] text-bb-text-muted">Expense budgets only</div>
            </div>
          ) : (
            <div className="text-xs text-bb-text-muted">Goals summary</div>
          )}
        </div>

        {(appErrorMessageOrNull(businessesQ.error) || budgetsErr || goalsErr) ? (
          <div className="px-3 pb-2">
            <InlineBanner
              title="Can’t load planning"
              message={appErrorMessageOrNull(businessesQ.error) || budgetsErr || goalsErr || null}
              onRetry={retryPlanning}
            />
          </div>
        ) : null}

        {!selectedBusinessId && !businessesQ.isLoading ? (
          <div className="px-3 pb-2">
            <EmptyStateCard
              title="No business yet"
              description="Create a business to start using BynkBook."
              primary={{ label: "Create business", href: "/settings?tab=business" }}
              secondary={{ label: "Reload", onClick: retryPlanning }}
            />
          </div>
        ) : null}
      </div>

      {/* Goals KPIs (outside header box) */}
      {tab === "goals" ? (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          {[
            { label: "Total", value: String(goalsKpi.total) },
            { label: "Active", value: String(goalsKpi.active) },
            { label: "Paused", value: String(goalsKpi.paused) },
            { label: "Archived", value: String(goalsKpi.archived) },
          ].map((x) => (
            <Card key={x.label} className="border-bb-border bg-bb-surface-card">
              <CardContent className="py-2.5 text-center">
                <div className="text-xl font-semibold leading-none">{x.value}</div>
                <div className="mt-0.5 text-xs text-bb-text-muted">{x.label}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : null}

      {/* Content */}
      {tab === "budgets" ? (
        <div className="planning-budgets overflow-hidden rounded-xl border border-bb-border bg-bb-surface-card shadow-sm">
          {budgetsErr ? <div className="px-3 py-2 text-xs text-bb-status-danger-fg border-b border-bb-border">{budgetsErr}</div> : null}

          <LedgerTableShell
              colgroup={
                <>
                  <col />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 160 }} />
                </>
              }
              header={
                <tr className="h-9">
                  <th className="px-3 text-left text-[11px] font-semibold text-bb-text-muted">Category</th>
                  <th className="px-3 text-right text-[11px] font-semibold text-bb-text-muted">Budgeted</th>
                  <th className="px-3 text-right text-[11px] font-semibold text-bb-text-muted">Actual</th>
                  <th className="px-3 text-right text-[11px] font-semibold text-bb-text-muted">Remaining</th>
                </tr>
              }
              addRow={null}
              body={
                budgetsLoading ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-3 text-sm text-bb-text-muted">
                      Loading…
                    </td>
                  </tr>
                ) : budgetRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-3 text-sm text-bb-text-muted">
                      No categories available for budgets. Budgets use active categories—create or unarchive categories to budget by category.
                    </td>
                  </tr>
                ) : (
                  <>
                    {budgetRows.map((r) => {
                      const draft = draftByCatId[r.category_id] ?? centsToInput(r.budget_cents);
                      const budgetCents = draft === centsToInput(r.budget_cents) ? toBigIntSafe(r.budget_cents) : parsePlanningAmount(draft);
                      const remaining = budgetCents === null ? null : BigInt(budgetCents) - toBigIntSafe(r.actual_cents);

                      return (
                        <tr key={r.category_id} className="planning-budget-row h-9 border-b border-bb-border-muted">
                          <td className="px-3 text-sm truncate">{r.category_name}</td>

                          <td className="px-3 text-sm text-right tabular-nums">
                            <span className="planning-cell-label">Budgeted</span>
                            <input
                              value={draft}
                              aria-invalid={budgetCents === null}
                              aria-label={`Monthly budget for ${r.category_name}, in USD`}
                              onChange={(e) => setDraftByCatId((m) => ({ ...m, [r.category_id]: e.target.value }))}
                              className={inputH7 + " w-[120px] text-right tabular-nums"}
                              inputMode="decimal"
                              disabled={!canWrite || saving}
                              title={!canWrite ? noWriteTitle : undefined}
                            />
                          </td>

                          <td className="px-3 text-sm text-right tabular-nums text-bb-text"><span className="planning-cell-label">Actual</span>{formatUsdSafe(r.actual_cents)}</td>

                          <td className="px-3 text-sm text-right tabular-nums font-medium">
                            <span className="planning-cell-label">Remaining</span>
                            {remaining === null ? (
                              <span className="text-xs text-bb-status-danger-fg">Enter a valid amount</span>
                            ) : remaining < 0n ? (
                              <span className="text-bb-status-danger-fg">{formatUsd(-remaining)} over</span>
                            ) : formatUsd(remaining)}
                          </td>
                        </tr>
                      );
                    })}
                  </>
                )
              }
              footer={null}
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-bb-border bg-bb-surface-card shadow-sm">
          {goalsErr ? <div className="px-3 py-2 text-xs text-bb-status-danger-fg border-b border-bb-border">{goalsErr}</div> : null}

          <LedgerTableShell
              colgroup={
                <>
                  <col />
                  <col style={{ width: 220 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 160 }} />
                </>
              }
              header={
                <tr className="h-9">
                  <th className="px-3 text-left text-[11px] font-semibold text-bb-text-muted">Name</th>
                  <th className="px-3 text-left text-[11px] font-semibold text-bb-text-muted">Category</th>
                  <th className="px-3 text-center text-[11px] font-semibold text-bb-text-muted">Months</th>
                  <th className="px-3 text-right text-[11px] font-semibold text-bb-text-muted">Target</th>
                  <th className="px-3 text-right text-[11px] font-semibold text-bb-text-muted">Progress</th>
                </tr>
              }
              addRow={null}
              body={
                goalRows.length === 0 && !goalsLoading ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-3 text-sm text-bb-text-muted">
                      No goals yet. Create an expense goal for a category to track progress month-by-month.
                    </td>
                  </tr>
                ) : (
                  <>
                    {goalRows.map((g) => {
                      const months = g.month_end ? `${g.month_start} → ${g.month_end}` : g.month_start;
                      return (
                        <tr key={g.id} className="h-9 border-b border-bb-border-muted">
                          <td className="px-3 text-sm truncate font-medium">{g.name}</td>
                          <td className="px-3 text-sm truncate text-bb-text">{g.category_name}</td>
                          <td className="px-3 text-center text-xs text-bb-text-muted">{months}</td>
                          <td className="px-3 text-sm text-right tabular-nums">{formatUsdSafe(g.target_cents)}</td>
                          <td className="px-3 text-sm text-right tabular-nums">{formatUsdSafe(g.progress_cents)}</td>
                        </tr>
                      );
                    })}
                  </>
                )
              }
              footer={null}
          />
        </div>
      )}

      <AppDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New goal"
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button type="button" onClick={onCreateGoal} disabled={creating}>
              {creating ? "Creating…" : "Create"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {goalsErr && <p role="alert" className="text-sm text-bb-status-danger-fg">{goalsErr}</p>}
          <div className="space-y-1">
            <div className="text-[11px] text-bb-text-muted">Name</div>
            <Input value={createName} onChange={(e) => setCreateName(e.target.value)} className="h-8" placeholder="e.g. Keep Marketing under $2,000" aria-label="Goal name" />
          </div>

          <div className="space-y-1">
            <div className="text-[11px] text-bb-text-muted">Category (required)</div>
            <select
              className="h-8 w-full rounded-md border border-bb-input-border bg-bb-input-bg px-2 text-sm text-bb-text"
              aria-label="Goal category"
              value={createCategoryId}
              onChange={(e) => setCreateCategoryId(e.target.value)}
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="text-[11px] text-bb-text-muted">Start month (YYYY-MM)</div>
              <Input type="month" value={createMonthStart} onChange={(e) => setCreateMonthStart(e.target.value)} className="h-8" aria-label="Start month (YYYY-MM)" />
            </div>
            <div className="space-y-1">
              <div className="text-[11px] text-bb-text-muted">End month (optional)</div>
              <Input type="month" value={createMonthEnd} onChange={(e) => setCreateMonthEnd(e.target.value)} className="h-8" placeholder="YYYY-MM" aria-label="End month, optional (YYYY-MM)" />
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[11px] text-bb-text-muted">Target (USD)</div>
            <Input value={createTarget} onChange={(e) => setCreateTarget(e.target.value)} className="h-8" inputMode="decimal" aria-label="Target amount in USD" />
          </div>

          <div className="text-[11px] text-bb-text-muted">Expense goals only (progress is based on EXPENSE entries).</div>
        </div>
      </AppDialog>
    </div>
  );
}
