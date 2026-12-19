"use client";

import { loadPlaidLink } from "@/lib/plaid/loadLink";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { fetchAuthSession } from "aws-amplify/auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AppDatePicker } from "@/components/primitives/AppDatePicker";

import { userFacingErrorMessage } from "@/lib/errors/app-error";
import { signOutAndClearSession } from "@/lib/auth/sessionPolicy";
import { formatDateOnlyShort, normalizeDateOnly } from "@/lib/dateOnly";
import { parseMoneyToCents, parsePlanningAmount } from "@/lib/money";
import { isCashAccountType, supportsBankConnection } from "@/lib/accountCapabilities";

import { useBusinesses } from "@/lib/queries/useBusinesses";
import { patchBusiness, resetBusiness, deleteBusiness, getBusinessUsage, getBusinessBackup, type Business } from "@/lib/api/businesses";
import { listEntries } from "@/lib/api/entries";
import { listMatchGroups } from "@/lib/api/match-groups";
import { listClosedPeriods, previewClosedPeriods, type ClosedPeriodRow } from "@/lib/api/closedPeriods";
import { useAccounts } from "@/lib/queries/useAccounts";
import {
  createAccount,
  patchAccount,
  archiveAccount,
  unarchiveAccount,
  getAccountDeleteEligibility,
  deleteAccount,
  type Account,
  type AccountType,
} from "@/lib/api/accounts";
import { plaidStatus, plaidDisconnect, plaidLinkTokenBusiness, plaidCreateAccount } from "@/lib/api/plaid";
import { getTeam, createInvite, revokeInvite, updateMemberRole, removeMember, type TeamInvite, type TeamMember } from "@/lib/api/team";
import { getRolePolicies, upsertRolePolicy, type RolePolicyRow } from "@/lib/api/rolePolicies";
import { getActivity, type ActivityLogItem } from "@/lib/api/activity";
import { listCategories, createCategory, updateCategory, deleteCategory, type CategoryRow } from "@/lib/api/categories";
import { getBookkeepingPreferences, updateBookkeepingPreferences } from "@/lib/api/bookkeepingPreferences";

import { HintWrap } from "@/components/primitives/HintWrap";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/app/page-header";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, Check, Monitor, Moon, Settings, Pencil, Archive, Trash2, UploadCloud, Link2Off, Sun } from "lucide-react";
import { inputH7, ringFocus, selectTriggerClass, tabButtonClass } from "@/components/primitives/tokens";
import { useUploadController } from "@/components/uploads/useUploadController";
import { useThemePreference, type ThemePreference } from "@/lib/theme";
import { summarizeActivityPayload } from "@/lib/activitySummary";
import { LazyAppDialog as AppDialog } from "@/components/primitives/LazyAppDialog";

const PlaidConnectButton = dynamic(
  () => import("@/components/plaid/PlaidConnectButton").then((mod) => mod.PlaidConnectButton),
  { loading: () => null }
);

const DynamicTable = dynamic(
  () => import("@/components/ui/table").then((mod) => mod.Table),
  { loading: () => null }
);

function Table(props: any) {
  return <DynamicTable {...props} />;
}

const DynamicTHead = dynamic(
  () => import("@/components/ui/table").then((mod) => mod.TableHeader),
  { loading: () => null }
);

function THead(props: any) {
  return <DynamicTHead {...props} />;
}

const DynamicTableBody = dynamic(
  () => import("@/components/ui/table").then((mod) => mod.TableBody),
  { loading: () => null }
);

function TableBody(props: any) {
  return <DynamicTableBody {...props} />;
}

const DynamicTableCell = dynamic(
  () => import("@/components/ui/table").then((mod) => mod.TableCell),
  { loading: () => null }
);

function TableCell(props: any) {
  return <DynamicTableCell {...props} />;
}

const DynamicTableHead = dynamic(
  () => import("@/components/ui/table").then((mod) => mod.TableHead),
  { loading: () => null }
);

function TableHead(props: any) {
  return <DynamicTableHead {...props} />;
}

const DynamicTableRow = dynamic(
  () => import("@/components/ui/table").then((mod) => mod.TableRow),
  { loading: () => null }
);

function TableRow(props: any) {
  return <DynamicTableRow {...props} />;
}

const DynamicPillToggle = dynamic(
  () => import("@/components/primitives/PillToggle").then((mod) => mod.PillToggle),
  { loading: () => null }
);

function PillToggle(props: any) {
  return <DynamicPillToggle {...props} />;
}

function todayYmd() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

type PlaidAccountChoice = {
  id: string;
  name?: string;
  mask?: string;
  type?: string;
  subtype?: string;
};

const themeOptions: Array<{
  value: ThemePreference;
  label: string;
  icon: ReactNode;
}> = [
  { value: "light", label: "Light", icon: <Sun className="h-4 w-4" /> },
  { value: "dark", label: "Dark", icon: <Moon className="h-4 w-4" /> },
  { value: "system", label: "System", icon: <Monitor className="h-4 w-4" /> },
];

function formatAccountType(t: AccountType) {
  switch (t) {
    case "CHECKING": return "Checking";
    case "SAVINGS": return "Savings";
    case "CREDIT_CARD": return "Credit card";
    case "CASH": return "Cash";
    case "OTHER": return "Other";
    default: return t;
  }
}

function accountTypeFromPlaid(input?: { type?: string; subtype?: string }, fallback: AccountType = "CHECKING"): AccountType {
  const raw = `${input?.subtype ?? ""} ${input?.type ?? ""}`.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw.includes("credit")) return "CREDIT_CARD";
  if (raw.includes("saving")) return "SAVINGS";
  if (raw.includes("checking") || raw.includes("depository")) return "CHECKING";
  return "OTHER";
}

function formatShortDate(input?: string | null) {
  if (!input) return "";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
      return formatDateOnlyShort(input);
    }
    return input;
  }
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const yy = String(d.getFullYear()).slice(-2);
  return `${mm}/${dd}/${yy}`;
}

function roleLabel(role?: string | null) {
  const r = String(role ?? "").toUpperCase();
  switch (r) {
    case "OWNER": return "Owner";
    case "ADMIN": return "Admin";
    case "BOOKKEEPER": return "Bookkeeper";
    case "ACCOUNTANT": return "Accountant";
    case "MEMBER": return "Member";
    default: return r ? r.charAt(0) + r.slice(1).toLowerCase() : "—";
  }
}

function downloadJsonFile(filename: string, data: unknown) {
  if (typeof window === "undefined") return;
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function monthBounds(month: string) {
  const [yy, mm] = String(month).split("-").map(Number);
  const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return {
    from: `${month}-01`,
    to: `${month}-${String(lastDay).padStart(2, "0")}`,
  };
}

function uiErrorMessage(error: any, fallback = "Something went wrong. Try again.") {
  return userFacingErrorMessage(error, fallback);
}

function isOwner(role?: string | null) {
  return String(role ?? "").toUpperCase() === "OWNER";
}

type PlaidCellState = {
  connected?: boolean;
  institutionName?: string;
  last4?: string | null;
  status?: string;
  lastSyncAt?: string | null;
  plaidLastSuccessfulUpdateAt?: string | null;
  transactionsRefreshProductActive?: boolean | null;
  needsAttention?: boolean;
  errorMessage?: string | null;
  _error?: boolean;
};

export default function SettingsPageClient() {
  const router = useRouter();
  const sp = useSearchParams();
  const spKey = sp.toString(); // stable dependency key (prevents dynamic deps array issues)
  const activeTab = new URLSearchParams(spKey).get("tab") || "business";
  const qc = useQueryClient();
  const { preference: themePreference, setPreference: setThemePreference } = useThemePreference();

  const businessesQ = useBusinesses();
  const bizIdFromUrl = sp.get("businessId") ?? sp.get("businessesId");

  const selectedBusinessId = useMemo(() => {
    const list = businessesQ.data ?? [];
    if (bizIdFromUrl) return bizIdFromUrl;
    return list[0]?.id ?? null;
  }, [bizIdFromUrl, businessesQ.data]);

  // Keep Settings URL consistent with the selected business (one-shot sync; no loops)
  const didSyncBizRef = useRef(false);

  // Phase 1 Stabilization: epoch guard for tab-scoped async loaders
  const tabEpochRef = useRef(0);
  const newPlaidHandler = useRef<any>(null);
  const plaidLaunchingRef = useRef(false);
  const [plaidLaunching, setPlaidLaunching] = useState(false);
  useEffect(() => {
    // bump epoch whenever tab/business changes (stale async completions must not commit)
    tabEpochRef.current += 1;
    plaidLaunchingRef.current = false;
    setPlaidLaunching(false);
    return () => {
      tabEpochRef.current += 1;
      try { newPlaidHandler.current?.exit(); newPlaidHandler.current?.destroy?.(); } catch {}
      newPlaidHandler.current = null;
    };
  }, [activeTab, selectedBusinessId]);
  useEffect(() => {
    if (didSyncBizRef.current) return;
    if (businessesQ.isLoading) return;

    const list = businessesQ.data ?? [];
    const firstId = list[0]?.id ?? null;
    if (!firstId) return;

    if (bizIdFromUrl) {
      didSyncBizRef.current = true;
      return;
    }

    const params = new URLSearchParams(spKey);
    params.set("businessId", firstId);
    params.delete("businessesId");
    router.replace(`?${params.toString()}`);
    didSyncBizRef.current = true;
  }, [bizIdFromUrl, businessesQ.isLoading, businessesQ.data, router, spKey]);

  const selectedBusinessRole = useMemo(() => {
    const list = businessesQ.data ?? [];
    const row = list.find((b) => b.id === selectedBusinessId);
    return String(row?.role ?? "").toUpperCase();
  }, [businessesQ.data, selectedBusinessId]);

  const selectedBusiness = useMemo(() => {
    const list = (businessesQ.data ?? []) as Business[];
    return list.find((b) => b.id === selectedBusinessId) ?? null;
  }, [businessesQ.data, selectedBusinessId]);

  const isOwnerRole = useMemo(() => selectedBusinessRole === "OWNER", [selectedBusinessRole]);
  const canEditBusinessProfile = useMemo(() => ["OWNER", "ADMIN"].includes(selectedBusinessRole), [selectedBusinessRole]);

  const accountsQ = useAccounts(selectedBusinessId);
  const [showArchivedAccounts, setShowArchivedAccounts] = useState(false);

  const visibleAccounts = useMemo(() => {
    const rows = accountsQ.data ?? [];
    return showArchivedAccounts ? rows : rows.filter((a) => !a.archived_at);
  }, [accountsQ.data, showArchivedAccounts]);

  const usageQ = useQuery({

    queryKey: ["business-usage", selectedBusinessId],
    enabled: !!selectedBusinessId,
    queryFn: () => getBusinessUsage(String(selectedBusinessId)),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

  // Plaid status cache (loaded only when Accounts tab is active)
  const [plaidByAccount, setPlaidByAccount] = useState<Record<string, PlaidCellState>>({});
  const [plaidLoading, setPlaidLoading] = useState<Record<string, boolean>>({});
  const [plaidChecked, setPlaidChecked] = useState<Record<string, boolean>>({});
  const plaidStatusRequestedRef = useRef<Set<string>>(new Set());

  const institutionSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const a of accountsQ.data ?? []) {
      const manual = String((a as any).institution_name ?? "").trim();
      if (manual) set.add(manual);
      const plaid = String(plaidByAccount[a.id]?.institutionName ?? "").trim();
      if (plaid) set.add(plaid);
    }
    return Array.from(set).sort((x, y) => x.localeCompare(y));
  }, [accountsQ.data, plaidByAccount]);

  // Delete eligibility cache (real data only; never fabricate counts)
  const [deleteEligByAccount, setDeleteEligByAccount] = useState<
    Record<string, { eligible: boolean; related_total: number | null }>
  >({});
  const [deleteEligLoading, setDeleteEligLoading] = useState<Record<string, boolean>>({});

  // Refs to avoid volatile deps causing in-flight cancellation / stuck loading
  const deleteEligByAccountRef = useRef(deleteEligByAccount);
  const deleteEligLoadingRef = useRef(deleteEligLoading);

  useEffect(() => {
    deleteEligByAccountRef.current = deleteEligByAccount;
  }, [deleteEligByAccount]);

  useEffect(() => {
    deleteEligLoadingRef.current = deleteEligLoading;
  }, [deleteEligLoading]);

  // Bookkeeping: Preferences (real, persisted)
  const [bkLoading, setBkLoading] = useState(false);
  const [bkSaving, setBkSaving] = useState(false);
  const [bkError, setBkError] = useState<string | null>(null);
  const [bkMsg, setBkMsg] = useState<string | null>(null);

  const [bkAmountTol, setBkAmountTol] = useState("0.00"); // dollars UI
  const [bkDaysTol, setBkDaysTol] = useState("3");
  const [bkDupWindow, setBkDupWindow] = useState("7");
  const [bkStaleDays, setBkStaleDays] = useState("90");
  const [bkAutoSuggest, setBkAutoSuggest] = useState(true);
  const [bkInitial, setBkInitial] = useState<string>(""); // snapshot for dirty-check

  // Bookkeeping: Categories (real, persisted)
  const [catLoading, setCatLoading] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [catShowArchived, setCatShowArchived] = useState(false);

  const refreshCategoriesAfterMutation = useCallback(async (businessId: string, includeArchived: boolean) => {
    await qc.invalidateQueries({
      queryKey: ["categories", businessId],
      exact: false,
      refetchType: "all",
    });
    void qc.invalidateQueries({ queryKey: ["aiCategorySuggestions", businessId], exact: false });
    const res: any = await listCategories(businessId, { includeArchived });
    setCategories(res?.rows ?? res?.items ?? []);
  }, [qc]);
  const [catNewName, setCatNewName] = useState("");

  // Load bookkeeping preferences when Bookkeeping tab is active
  useEffect(() => {
    if (activeTab !== "bookkeeping") return;
    if (!selectedBusinessId) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;
    (async () => {
      setBkLoading(true);
      setBkError(null);
      setBkMsg(null);
      try {
        const res = await getBookkeepingPreferences(selectedBusinessId);

        const amountCents = Number(res.amountToleranceCents || "0");
        const dollars = (amountCents / 100).toFixed(2);

        if (!cancelled && myEpoch === tabEpochRef.current) {
          setBkAmountTol(dollars);
          setBkDaysTol(String(res.daysTolerance ?? 3));
          setBkDupWindow(String(res.duplicateWindowDays ?? 7));
          setBkStaleDays(String(res.staleThresholdDays ?? 90));
          setBkAutoSuggest(!!res.autoSuggest);

          const snap = JSON.stringify({
            dollars,
            days: String(res.daysTolerance ?? 3),
            dup: String(res.duplicateWindowDays ?? 7),
            stale: String(res.staleThresholdDays ?? 90),
            auto: !!res.autoSuggest,
          });
          setBkInitial(snap);
        }
      } catch (e: any) {
        if (!cancelled && myEpoch === tabEpochRef.current) setBkError(uiErrorMessage(e, "Failed to load bookkeeping preferences."));
      } finally {
        if (!cancelled && myEpoch === tabEpochRef.current) setBkLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBusinessId]);

  // Account create/edit dialogs
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Create account wizard
  const [createMode, setCreateMode] = useState<"choose" | "plaid" | "manual">("choose");
  const [plaidReviewOpen, setPlaidReviewOpen] = useState(false);
  const [plaidDraft, setPlaidDraft] = useState<{
    public_token: string;
    institution?: { name?: string; institution_id?: string };
    plaidAccountId: string;
    accounts?: PlaidAccountChoice[];
    createAdditionalPlaidAccountIds?: string[];
    mask?: string;
    name: string;
    type: string;
    effectiveStartDate: string;
  } | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editAccountId, setEditAccountId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editType, setEditType] = useState<AccountType>("CHECKING");
  const [editOpeningBalance, setEditOpeningBalance] = useState("0.00");
  const [editOpeningDate, setEditOpeningDate] = useState(todayYmd());
  const [editBusy, setEditBusy] = useState(false);
  // Delete account confirmation (AppDialog; no window.confirm)
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteAccountId, setDeleteAccountId] = useState<string | null>(null);
  const [deleteAccountName, setDeleteAccountName] = useState<string>("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [deleteSuggestArchive, setDeleteSuggestArchive] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveConfirmText, setArchiveConfirmText] = useState("");
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string; action: "archive" | "unarchive" } | null>(null);

  const [categoryDeleteOpen, setCategoryDeleteOpen] = useState(false);
  const [categoryDeleteTarget, setCategoryDeleteTarget] = useState<{ id: string; name: string } | null>(null);

  const [revokeInviteOpen, setRevokeInviteOpen] = useState(false);
  const [revokeInviteTarget, setRevokeInviteTarget] = useState<{ id: string; email: string } | null>(null);

  const [removeMemberOpen, setRemoveMemberOpen] = useState(false);
  const [removeMemberTarget, setRemoveMemberTarget] = useState<{ userId: string; email: string } | null>(null);
  const [removeMemberConfirm, setRemoveMemberConfirm] = useState("");

  const [editErr, setEditErr] = useState<string | null>(null);

  // Business profile form
  const [bpIndustry, setBpIndustry] = useState("");
  const [bpIndustryOther, setBpIndustryOther] = useState("");
  const [bpAddress, setBpAddress] = useState("");
  const [bpPhone, setBpPhone] = useState("");
  const [bpCurrency, setBpCurrency] = useState("USD");
  const [bpFiscalMonth, setBpFiscalMonth] = useState("1");
  const [bpTimezone, setBpTimezone] = useState("America/Chicago");
  const [bpSaving, setBpSaving] = useState(false);
  const [bpMsg, setBpMsg] = useState<string | null>(null);
  const [deleteBusinessOpen, setDeleteBusinessOpen] = useState(false);
  const [deleteBusinessBusy, setDeleteBusinessBusy] = useState(false);
  const [deleteBusinessErr, setDeleteBusinessErr] = useState<string | null>(null);
  const [deleteBusinessConfirm, setDeleteBusinessConfirm] = useState("");

  const [resetBusinessOpen, setResetBusinessOpen] = useState(false);
  const [resetBusinessBusy, setResetBusinessBusy] = useState(false);
  const [resetBusinessErr, setResetBusinessErr] = useState<string | null>(null);
  const [resetBusinessConfirm, setResetBusinessConfirm] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupErr, setBackupErr] = useState<string | null>(null);
  const [exportClosedOpen, setExportClosedOpen] = useState(false);
  const [exportClosedBusy, setExportClosedBusy] = useState(false);
  const [exportClosedErr, setExportClosedErr] = useState<string | null>(null);
  const [exportClosedPeriods, setExportClosedPeriods] = useState<ClosedPeriodRow[]>([]);
  const [exportClosedMonth, setExportClosedMonth] = useState<string>("");

  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const logoUploader = useUploadController({
    type: "BUSINESS_LOGO",
    ctx: { businessId: selectedBusinessId || undefined },
    meta: {},
  });
  const [logoSaving, setLogoSaving] = useState(false);

  // Hydrate business profile fields when business changes
  useEffect(() => {
    const b = selectedBusiness as any;
    if (!b) return;

    setBpAddress(String(b.address ?? ""));
    setBpPhone(String(b.phone ?? ""));
    const ind = String(b.industry ?? "");

    const presets = new Set([
      "Accounting",
      "Construction",
      "E-commerce",
      "Food & Beverage",
      "Healthcare",
      "Home Services",
      "Legal",
      "Logistics",
      "Manufacturing",
      "Real Estate",
      "Retail",
      "SaaS / Technology",
      "Transportation",
      "Other",
    ]);

    if (!ind) {
      setBpIndustry("");
      setBpIndustryOther("");
    } else if (presets.has(ind)) {
      setBpIndustry(ind);
      setBpIndustryOther("");
    } else {
      setBpIndustry("Other");
      setBpIndustryOther(ind);
    }

    setBpCurrency(String(b.currency ?? "USD"));
    setBpTimezone(String(b.timezone ?? "America/Chicago"));
    setBpFiscalMonth(String(b.fiscal_year_start_month ?? 1));
  }, [selectedBusinessId, selectedBusiness]);

  // When a logo upload completes, attach it to the business profile
  useEffect(() => {
    if (!selectedBusinessId) return;
    if (!selectedBusiness) return;

    const completed = (logoUploader.items || []).find((i) => i.status === "COMPLETED" && i.uploadId);
    if (!completed?.uploadId) return;

    if ((selectedBusiness as any)?.logo_upload_id === completed.uploadId) return;

    (async () => {
      try {
        setLogoSaving(true);
        await patchBusiness(selectedBusinessId, { logo_upload_id: completed.uploadId } as any);
        await businessesQ.refetch();
      } finally {
        setLogoSaving(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logoUploader.items, selectedBusinessId]);

  // Profile (Google login: use idToken claims)
  const [currentUserId, setCurrentUserId] = useState<string>("");
  const [currentUserName, setCurrentUserName] = useState<string>("");
  const [currentUserEmail, setCurrentUserEmail] = useState<string>("");

  useEffect(() => {
    (async () => {
      try {
        const sess: any = await fetchAuthSession();
        const claims = sess?.tokens?.idToken?.payload ?? {};
        const id = String(claims?.sub || claims?.username || "").trim();
        const email = String(claims?.email || "").trim();
        const name =
          String(claims?.name || "").trim() ||
          [claims?.given_name, claims?.family_name].filter(Boolean).join(" ").trim();

        setCurrentUserId(id);
        setCurrentUserEmail(email || "");
        setCurrentUserName(name || "");
        return;
      } catch {
        setCurrentUserId("");
        setCurrentUserName("");
        setCurrentUserEmail("");
      }
    })();
  }, []);

  // Team
  const [teamLoading, setTeamLoading] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [teamInvites, setTeamInvites] = useState<TeamInvite[]>([]);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MEMBER");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);

  const [teamSubTab, setTeamSubTab] = useState<"members" | "roles">("members");

  // Role policies
  const [polLoading, setPolLoading] = useState(false);
  const [polError, setPolError] = useState<string | null>(null);
  const [polMsg, setPolMsg] = useState<string | null>(null);
  const [polRows, setPolRows] = useState<RolePolicyRow[]>([]);

  // Activity log
  const [actLoading, setActLoading] = useState(false);
  const [actError, setActError] = useState<string | null>(null);
  const [actItems, setActItems] = useState<ActivityLogItem[]>([]);
  const [actEventType, setActEventType] = useState<string>("ALL");
  const [actUserId, setActUserId] = useState<string>("ALL");
  const [actFromDate, setActFromDate] = useState<string>("");
  const [actToDate, setActToDate] = useState<string>("");
  const [actDetailsId, setActDetailsId] = useState<string | null>(null);

  const canManageMemberRolesAllowlist = useMemo(
    () => ["OWNER", "ADMIN"].includes(selectedBusinessRole),
    [selectedBusinessRole]
  );

  const teamOwnerCount = useMemo(
    () => (teamMembers ?? []).filter((m) => isOwner(m.role)).length,
    [teamMembers]
  );

  // Create account form
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("CHECKING");
  const [openingBalance, setOpeningBalance] = useState("0.00");
  const [openingDate, setOpeningDate] = useState(todayYmd());

  // Manual metadata (persisted fields)
  const [manualCurrency, setManualCurrency] = useState("USD");
  const [manualInstitution, setManualInstitution] = useState("");
  const [manualLast4, setManualLast4] = useState("");
  const isManualCash = isCashAccountType(type);

  async function onDownloadBackup() {
    if (!selectedBusinessId) return;

    setBackupBusy(true);
    setBackupErr(null);

    try {
      const payload = await getBusinessBackup(selectedBusinessId);
      downloadJsonFile(`bynkbook-full-backup-${selectedBusinessId}-${todayYmd()}.json`, payload);
    } catch (e: any) {
      setBackupErr(uiErrorMessage(e, "Full backup export failed."));
    } finally {
      setBackupBusy(false);
    }
  }

  async function onExportClosedPeriod() {
    if (!selectedBusinessId || !exportClosedMonth) return;

    setExportClosedBusy(true);
    setExportClosedErr(null);

    try {
      const { from, to } = monthBounds(exportClosedMonth);
      const periodRow = exportClosedPeriods.find((p) => p.month === exportClosedMonth) ?? null;
      const accounts = accountsQ.data ?? [];

      const perAccount = await Promise.all(
        accounts.map(async (a) => {
          const [preview, entries, matchGroupsRes] = await Promise.all([
            previewClosedPeriods({
              businessId: selectedBusinessId,
              accountId: a.id,
              from,
              to,
            }).catch(() => null),
            listEntries({
              businessId: selectedBusinessId,
              accountId: a.id,
              limit: 200,
              includeDeleted: true,
              date_from: from,
              date_to: to,
            }),
            listMatchGroups({
              businessId: selectedBusinessId,
              accountId: a.id,
              status: "all",
            }),
          ]);

          const monthGroups = (matchGroupsRes?.items ?? []).filter((g: any) => {
            const createdMonth = String(g?.created_at ?? "").slice(0, 7);
            const voidedMonth = String(g?.voided_at ?? "").slice(0, 7);
            return createdMonth === exportClosedMonth || voidedMonth === exportClosedMonth;
          });

          return {
            account: a,
            preview,
            entries,
            match_groups: monthGroups,
          };
        })
      );

      const payload = {
        kind: "bynkbook_closed_period_export",
        generated_at: new Date().toISOString(),
        business: selectedBusiness,
        month: exportClosedMonth,
        range: { from, to },
        closed_period: periodRow,
        warnings: [
          "Client-generated closed-period export from current frontend APIs.",
          "Entries are limited to the first 200 rows per account for the selected date range because the current entries API has no pagination in this frontend surface.",
          "Match groups are filtered by created_at/voided_at month because the current frontend match-group API has no date-range endpoint.",
        ],
        accounts: perAccount.map((x) => x.account),
        previews_by_account: Object.fromEntries(perAccount.map((x) => [x.account.id, x.preview])),
        entries_by_account: Object.fromEntries(perAccount.map((x) => [x.account.id, x.entries])),
        match_groups_by_account: Object.fromEntries(perAccount.map((x) => [x.account.id, x.match_groups])),
      };

      downloadJsonFile(`bynkbook-closed-period-${exportClosedMonth}.json`, payload);
      setExportClosedOpen(false);
    } catch (e: any) {
      setExportClosedErr(uiErrorMessage(e, "Closed period export failed."));
    } finally {
      setExportClosedBusy(false);
    }
  }

  async function onSignOut() {
    try {
      await signOutAndClearSession();
    } finally {
      qc.clear();
      router.replace("/login");
    }
  }

  async function onCreateAccount() {
    if (!selectedBusinessId) return;

    setSaving(true);
    setErr(null);

    const cents = parseMoneyToCents(openingBalance || "0");

    const tempId = `temp_${Date.now()}`;
    const key = ["accounts", selectedBusinessId] as const;

    const optimistic: Account = {
      id: tempId,
      business_id: selectedBusinessId,
      name: name.trim() || "Untitled",
      type,
      opening_balance_cents: cents,
      opening_balance_date: openingDate,
      currency_code: manualCurrency || null,
      institution_name: isManualCash ? null : manualInstitution.trim() || null,
      last4: isManualCash ? null : manualLast4.trim().length === 4 ? manualLast4.trim() : null,
      archived_at: null,
    };

    try {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Account[]>(key) ?? [];
      qc.setQueryData<Account[]>(key, [optimistic, ...prev]);

      setOpen(false);

      const created = await createAccount(selectedBusinessId, {
        name: name.trim(),
        type,
        opening_balance_cents: cents,
        opening_balance_date: openingDate,

        // Manual metadata (optional)
        currency_code: manualCurrency || null,
        institution_name: isManualCash ? null : manualInstitution.trim() || null,
        last4: isManualCash ? null : manualLast4.trim().length === 4 ? manualLast4.trim() : null,
      });

      qc.setQueryData<Account[]>(key, (cur) => {
        const list = cur ?? [];
        return list.map((a) => (a.id === tempId ? created : a));
      });

      setName("");
      setType("CHECKING");
      setOpeningBalance("0.00");
      setOpeningDate(todayYmd());

      setManualCurrency("USD");
      setManualInstitution("");
      setManualLast4("");

      setTimeout(() => {
        qc.invalidateQueries({ queryKey: key });
      }, 250);
    } catch (e: any) {
      qc.invalidateQueries({ queryKey: key });
      setErr(uiErrorMessage(e, "Failed to create account."));
      setOpen(true);
    } finally {
      setSaving(false);
    }
  }

  // Load activity when Activity tab is active
  useEffect(() => {
    if (activeTab !== "activity") return;
    if (!selectedBusinessId) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;
    (async () => {
      setActLoading(true);
      setActError(null);
      try {
        const res: any = await getActivity(selectedBusinessId, {
          limit: 50,
          eventType: actEventType === "ALL" ? undefined : actEventType,
        });
        if (!cancelled && myEpoch === tabEpochRef.current) {
          const items: ActivityLogItem[] = res?.items ?? [];
          setActItems(items);
        }
      } catch (e: any) {
        if (!cancelled && myEpoch === tabEpochRef.current) setActError(uiErrorMessage(e, "Failed to load activity."));
      } finally {
        if (!cancelled && myEpoch === tabEpochRef.current) setActLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBusinessId, actEventType]);

  const actUserOptions = useMemo(() => {
    const map = new Map<string, string>();

    for (const m of teamMembers ?? []) {
      const id = String((m as any).user_id ?? "").trim();
      const email = String((m as any).email ?? "").trim();
      if (id) map.set(id, email || id);
    }

    if (currentUserId) {
      map.set(String(currentUserId), String(currentUserEmail || currentUserId));
    }

    for (const it of actItems ?? []) {
      const id = String(it.actor_user_id ?? "").trim();
      if (!id) continue;
      if (!map.has(id)) map.set(id, id);
    }

    return Array.from(map.entries())
      .map(([id, label]) => ({ id, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [teamMembers, currentUserId, currentUserEmail, actItems]);

  const actVisibleItems = useMemo(() => {
    return (actItems ?? []).filter((it) => {
      const actor = String(it.actor_user_id ?? "");
      const ymd = String(it.created_at ?? "").slice(0, 10);

      if (actUserId !== "ALL" && actor !== actUserId) return false;
      if (actFromDate && ymd && ymd < actFromDate) return false;
      if (actToDate && ymd && ymd > actToDate) return false;

      return true;
    });
  }, [actItems, actUserId, actFromDate, actToDate]);

  // Load team data when Team tab is active
  useEffect(() => {
    if (activeTab !== "team" && activeTab !== "activity") return;
    if (!selectedBusinessId) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;
    (async () => {
      setTeamLoading(true);
      setTeamError(null);
      try {
        const res = await getTeam(selectedBusinessId);
        if (!cancelled && myEpoch === tabEpochRef.current) {
          setTeamMembers(res.members ?? []);
          setTeamInvites(res.invites ?? []);
        }
      } catch (e: any) {
        if (!cancelled && myEpoch === tabEpochRef.current) setTeamError(uiErrorMessage(e, "Failed to load team."));
      } finally {
        if (!cancelled && myEpoch === tabEpochRef.current) setTeamLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBusinessId]);

  // Load role policies when Team tab is active
  useEffect(() => {
    if (activeTab !== "team") return;
    if (!selectedBusinessId) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;
    (async () => {
      setPolLoading(true);
      setPolError(null);
      setPolMsg(null);
      try {
        const res: any = await getRolePolicies(selectedBusinessId);
        const items: RolePolicyRow[] = res?.items ?? [];
        if (!cancelled && myEpoch === tabEpochRef.current) setPolRows(items);
      } catch (e: any) {
        if (!cancelled && myEpoch === tabEpochRef.current) setPolError(uiErrorMessage(e, "Failed to load role policies."));
      } finally {
        if (!cancelled && myEpoch === tabEpochRef.current) setPolLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, teamSubTab, selectedBusinessId]);

  // Load plaid status when Accounts tab is active (cached)
  useEffect(() => {
    if (activeTab !== "accounts") return;
    if (!selectedBusinessId) return;
    // Do not block on isLoading; we fetch once accounts data is present.

    const list = accountsQ.data ?? [];
    if (!accountsQ.data || list.length === 0) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;

    (async () => {
      const toFetch = list.filter((a) => {
        if (!supportsBankConnection(a.type)) return false;
        const connUpdated = String((a as any)?.plaid_connection?.updated_at ?? "");
        const key = `${selectedBusinessId}:${a.id}:${connUpdated}`;
        return !plaidStatusRequestedRef.current.has(key);
      });
      if (toFetch.length === 0) return;
      for (const a of toFetch) {
        const connUpdated = String((a as any)?.plaid_connection?.updated_at ?? "");
        plaidStatusRequestedRef.current.add(`${selectedBusinessId}:${a.id}:${connUpdated}`);
      }

      setPlaidLoading((cur) => {
        const next = { ...cur };
        for (const a of toFetch) next[a.id] = true;
        return next;
      });

      try {
        // Concurrency cap to avoid API 503s from browser burst
        const MAX_IN_FLIGHT = 2;
        const queue = [...toFetch];
        const results: any[] = [];

        async function worker() {
          while (queue.length) {
            const a = queue.shift()!;
            try {
              const res: any = await plaidStatus(selectedBusinessId, a.id);
              const connected = !!res?.connected;
              const institutionName =
                res?.institutionName ?? res?.institution_name ?? res?.institution?.name ?? undefined;
              const status = res?.status ?? undefined;
              const lastSyncAt = res?.lastSyncAt ?? null;
              const plaidLastSuccessfulUpdateAt = res?.plaidLastSuccessfulUpdateAt ?? null;
              const transactionsRefreshProductActive = res?.transactionsRefreshProductActive ?? null;
              const last4 = res?.last4 ?? null;

              const needsAttention = !!res?.needsAttention;
              const errorMessage = (res?.errorMessage ?? res?.error ?? null) as string | null;

              results.push({
                id: a.id,
                connected,
                institutionName,
                status,
                lastSyncAt,
                plaidLastSuccessfulUpdateAt,
                transactionsRefreshProductActive,
                last4,
                needsAttention,
                errorMessage,
              });
            } catch {
              results.push({ id: a.id, connected: false as const, institutionName: undefined, _error: true as const });
            }
          }
        }

        await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, toFetch.length) }, () => worker()));

        if (cancelled) return;

        setPlaidByAccount((cur) => {
          const next = { ...cur };
          for (const r of results as any[]) {
            next[r.id] = {
              connected: !!r.connected,
              institutionName: r.institutionName,
              last4: (r as any).last4 ?? null,
              status: (r as any).status,
              lastSyncAt: (r as any).lastSyncAt ?? null,
              plaidLastSuccessfulUpdateAt: (r as any).plaidLastSuccessfulUpdateAt ?? null,
              transactionsRefreshProductActive: (r as any).transactionsRefreshProductActive ?? null,
              needsAttention: !!(r as any).needsAttention,
              errorMessage: (r as any).errorMessage ?? null,
              _error: !!r._error,
            };
          }
          return next;
        });

        setPlaidChecked((cur) => {
          const next = { ...cur };
          for (const r of results as any[]) next[r.id] = true;
          return next;
        });
      } finally {
        if (!cancelled && myEpoch === tabEpochRef.current) {
          setPlaidLoading((cur) => {
            const next = { ...cur };
            for (const a of toFetch) delete next[a.id];
            return next;
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBusinessId, accountsQ.data]);

  // Load categories when Bookkeeping tab is active
  useEffect(() => {
    if (activeTab !== "bookkeeping") return;
    if (!selectedBusinessId) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;
    (async () => {
      setCatLoading(true);
      setCatError(null);
      try {
        const res: any = await listCategories(selectedBusinessId, { includeArchived: catShowArchived });
        if (!cancelled && myEpoch === tabEpochRef.current) setCategories(res?.rows ?? res?.items ?? []);
      } catch (e: any) {
        if (!cancelled && myEpoch === tabEpochRef.current) setCatError(uiErrorMessage(e, "Failed to load categories."));
      } finally {
        if (!cancelled && myEpoch === tabEpochRef.current) setCatLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBusinessId, catShowArchived]);

  // Load delete eligibility when Accounts tab is active (cached)
  useEffect(() => {
    if (activeTab !== "accounts") return;
    if (!selectedBusinessId) return;
    if (accountsQ.isLoading) return;

    const list = accountsQ.data ?? [];
    if (list.length === 0) return;

    const myEpoch = tabEpochRef.current;
    let cancelled = false;

    (async () => {
      const curElig = deleteEligByAccountRef.current;
      const curLoading = deleteEligLoadingRef.current;

      const toFetch = list.filter((a) => curElig[a.id] == null && !curLoading[a.id]);
      if (toFetch.length === 0) return;

      setDeleteEligLoading((cur) => {
        const next = { ...cur };
        for (const a of toFetch) next[a.id] = true;
        return next;
      });

      try {
        // Concurrency cap to reduce API burst/503s
        const MAX_IN_FLIGHT = 2;
        const queue = [...toFetch];
        const results: any[] = [];

        async function worker() {
          while (queue.length) {
            const a = queue.shift()!;
            try {
              const res = await getAccountDeleteEligibility(selectedBusinessId, a.id);
              results.push({ id: a.id, ...res });
            } catch {
              // Guardrail: no fake counts. Unknown eligibility -> disable Delete with a non-numeric tooltip.
              results.push({ id: a.id, eligible: false, related_total: null });
            }
          }
        }

        await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, toFetch.length) }, () => worker()));

        if (cancelled || myEpoch !== tabEpochRef.current) return;

        setDeleteEligByAccount((cur) => {
          const next = { ...cur };
          for (const r of results) next[r.id] = { eligible: r.eligible, related_total: r.related_total };
          return next;
        });
      } finally {
        // Always clear loading flags for the batch if this effect instance is still active
        if (!cancelled && myEpoch === tabEpochRef.current) {
          setDeleteEligLoading((cur) => {
            const next = { ...cur };
            for (const a of toFetch) delete next[a.id];
            return next;
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBusinessId, accountsQ.isLoading, accountsQ.data]);

  useEffect(() => {
    if (!exportClosedOpen || !selectedBusinessId) return;

    let cancelled = false;

    (async () => {
      setExportClosedBusy(true);
      setExportClosedErr(null);

      try {
        const res = await listClosedPeriods(selectedBusinessId);
        if (cancelled) return;

        const rows = res?.periods ?? [];
        setExportClosedPeriods(rows);
        setExportClosedMonth((cur) => {
          if (cur && rows.some((r) => r.month === cur)) return cur;
          return rows[0]?.month ?? "";
        });
      } catch (e: any) {
        if (!cancelled) setExportClosedErr(uiErrorMessage(e, "Failed to load closed periods."));
      } finally {
        if (!cancelled) setExportClosedBusy(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [exportClosedOpen, selectedBusinessId]);

  // current tab (only allowed)
  const tab = (() => {
    const raw = activeTab;
    if (raw === "team" || raw === "activity" || raw === "accounts" || raw === "bookkeeping" || raw === "business") return raw;
    return "business";
  })();

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-3 pt-2">
          <PageHeader icon={<Settings className="h-4 w-4" />} title="Settings" />
        </div>

        <div className="mt-2 h-px bg-border" />

        <div className="px-3 py-3">
          <div className="flex gap-2 text-sm">
            {[
              { key: "business", label: "Business Profile" },
              { key: "team", label: "Team" },
              { key: "activity", label: "Activity Log" },
              { key: "accounts", label: "Accounts" },
              { key: "bookkeeping", label: "Bookkeeping" },
            ].map((t) => (
              <button
                key={t.key}
                onClick={() => {
                  const params = new URLSearchParams(String(sp));
                  params.set("tab", t.key);
                  router.replace(`?${params.toString()}`);
                }}
                className={tabButtonClass(tab === t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* CONTENT */}
      {tab === "activity" ? (
        <Card>
          <CardHeader className="space-y-0 pb-3">
            <CardTitle>Activity Log</CardTitle>
            <div className="mt-1 text-xs text-muted-foreground">Business-scoped audit trail (read-only for members).</div>
          </CardHeader>

          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-[260px]">
                <Label className="text-[11px]">Event type</Label>
                <Select value={actEventType} onValueChange={(v) => setActEventType(v)}>
                  <SelectTrigger className={selectTriggerClass}>
                    <SelectValue placeholder="All events" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All</SelectItem>
                    <SelectItem value="TEAM_INVITE_CREATED">Team invite created</SelectItem>
                    <SelectItem value="TEAM_INVITE_REVOKED">Team invite revoked</SelectItem>
                    <SelectItem value="TEAM_INVITE_ACCEPTED">Team invite accepted</SelectItem>
                    <SelectItem value="TEAM_ROLE_CHANGED">Team role changed</SelectItem>
                    <SelectItem value="TEAM_MEMBER_REMOVED">Team member removed</SelectItem>
                    <SelectItem value="ROLE_POLICY_UPDATED">Role policy updated</SelectItem>
                    <SelectItem value="RECONCILE_MATCH_CREATED">Reconcile match created</SelectItem>
                    <SelectItem value="RECONCILE_MATCH_VOIDED">Reconcile match voided</SelectItem>
                    <SelectItem value="RECONCILE_ENTRY_ADJUSTMENT_MARKED">Entry adjustment marked</SelectItem>
                    <SelectItem value="RECONCILE_ENTRY_ADJUSTMENT_UNMARKED">Entry adjustment unmarked</SelectItem>
                    <SelectItem value="RECONCILE_SNAPSHOT_CREATED">Snapshot created</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="w-[170px]">
                <Label className="text-[11px]">From</Label>
                <AppDatePicker value={actFromDate} onChange={setActFromDate} />
              </div>

              <div className="w-[170px]">
                <Label className="text-[11px]">To</Label>
                <AppDatePicker value={actToDate} onChange={setActToDate} />
              </div>

              <div className="w-[220px]">
                <Label className="text-[11px]">User</Label>
                <Select value={actUserId} onValueChange={setActUserId}>
                  <SelectTrigger className={selectTriggerClass}>
                    <SelectValue placeholder="All users" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All users</SelectItem>
                    {actUserOptions.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <button
                type="button"
                className="h-7 px-2 text-xs rounded-md border border-border bg-card hover:bg-muted/50"
                onClick={() => {
                  setActEventType("ALL");
                  setActUserId("ALL");
                  setActFromDate("");
                  setActToDate("");
                }}
              >
                Reset
              </button>

              <div className="flex-1" />
              <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">Read-only</span>
            </div>

            {actLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : actError ? (
              <div className="text-xs text-bb-status-danger-fg">{actError}</div>
            ) : actVisibleItems.length === 0 ? (
              <div className="text-xs text-muted-foreground">No activity found for the current filters.</div>
            ) : (
              <div className="rounded-xl border border-border bg-card overflow-hidden">
                <Table minWidth={640}>
                  <THead className="bg-muted/50">
                    <TableRow className="hover:bg-muted/50">
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">When</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Event</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Actor</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Details</TableHead>
                    </TableRow>
                  </THead>

                  <TableBody>
                    {actVisibleItems.map((it) => {
                      const when = (() => {
                        try { return new Date(it.created_at).toLocaleString(); } catch { return String(it.created_at); }
                      })();

                      const humanize = (t: string) =>
                        String(t ?? "")
                          .replace(/_/g, " ")
                          .toLowerCase()
                          .replace(/\b\w/g, (c) => c.toUpperCase());

                      const open = actDetailsId === it.id;
                      const summaryItems = summarizeActivityPayload(it.payload_json);

                      return (
                        <Fragment key={it.id}>
                          <TableRow className="hover:bg-muted/50">
                            <TableCell className="py-2 text-foreground text-xs whitespace-nowrap">{when}</TableCell>
                            <TableCell className="py-2 text-foreground text-xs font-medium">
                              <span className="inline-block max-w-[220px] truncate" title={humanize(it.event_type)}>
                                {humanize(it.event_type)}
                              </span>
                            </TableCell>
                            <TableCell className="py-2 text-foreground text-xs">
                              {currentUserId && String(it.actor_user_id) === String(currentUserId) ? "You" : "Member"}
                            </TableCell>
                            <TableCell className="py-2 text-right">
                              <button
                                type="button"
                                className="h-7 px-2 text-xs rounded-md border border-border bg-card hover:bg-muted/50"
                                onClick={() => setActDetailsId((cur) => (cur === it.id ? null : it.id))}
                              >
                                {open ? "Hide" : "View"}
                              </button>
                            </TableCell>
                          </TableRow>

                          {open ? (
                            <TableRow className="bg-muted/50">
                              <TableCell colSpan={4} className="py-2">
                                {summaryItems.length ? (
                                  <dl className="grid gap-2 rounded-md border border-border bg-card p-3 text-sm sm:grid-cols-2">
                                    {summaryItems.map((detail) => (
                                      <div key={detail.label} className="min-w-0">
                                        <dt className="font-medium text-muted-foreground">{detail.label}</dt>
                                        <dd className="mt-0.5 break-words text-foreground">{detail.value}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                ) : (
                                  <p className="rounded-md border border-border bg-card p-3 text-sm text-muted-foreground">
                                    No additional user-facing details were recorded for this event.
                                  </p>
                                )}
                              </TableCell>
                            </TableRow>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      ) : tab === "team" ? (
        <Card>
          <CardHeader className="space-y-0 pb-3">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <CardTitle>Team</CardTitle>
                <div className="mt-1 text-xs text-muted-foreground">Manage members, roles, and pending invites.</div>
              </div>
              <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">
                Role: {roleLabel(selectedBusinessRole)}
              </span>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {/* Team sub-tabs */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={tabButtonClass(teamSubTab === "members")}
                  onClick={() => setTeamSubTab("members")}
                >
                  Team Members
                </button>

                <button
                  type="button"
                  className={tabButtonClass(teamSubTab === "roles")}
                  onClick={() => setTeamSubTab("roles")}
                >
                  Roles & Permissions
                </button>
              </div>

              {teamSubTab === "roles" ? (
                <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">
                  Policies: store-only
                </span>
              ) : null}
            </div>

            {/* Members tab */}
            {teamSubTab === "members" ? (
              <>
                {/* Invite */}
                <div className="rounded-xl border border-border bg-card p-3">
                  <div className="text-xs font-medium text-foreground">Invite member</div>

                  <div className="mt-2 grid grid-cols-1 md:grid-cols-3 gap-2">
                    <div className="md:col-span-2">
                      <Label htmlFor="settings-field-1" className="text-[11px]">Email</Label>
                      <Input id="settings-field-1" className={inputH7} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="name@example.com" aria-label="Invite email address" />
                    </div>
                    <div>
                      <Label className="text-[11px]">Role</Label>
                      <Select value={inviteRole} onValueChange={(v) => setInviteRole(v)}>
                        <SelectTrigger className={selectTriggerClass}>
                          <SelectValue placeholder="Select role" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="MEMBER">Member</SelectItem>
                          <SelectItem value="ACCOUNTANT">Accountant</SelectItem>
                          <SelectItem value="BOOKKEEPER">Bookkeeper</SelectItem>
                          <SelectItem value="ADMIN">Admin</SelectItem>
                          <SelectItem value="OWNER" disabled={!isOwnerRole}>Owner</SelectItem>
                        </SelectContent>
                      </Select>
                      {!isOwnerRole ? (
                        <div className="mt-1 text-[11px] text-muted-foreground">Only owners can invite another owner.</div>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-2">
                    <Button
                      className="h-7 px-2 text-xs"
                      onClick={async () => {
                        if (!selectedBusinessId) return;
                        setInviteBusy(true);
                        setInviteMsg(null);
                        setInviteToken(null);
                        try {
                          const inv = await createInvite(selectedBusinessId, inviteEmail, inviteRole);
                          setInviteToken(inv?.token ?? null);
                          setInviteMsg("Invite created.");
                          const res = await getTeam(selectedBusinessId);
                          setTeamMembers(res.members ?? []);
                          setTeamInvites(res.invites ?? []);
                        } catch (e: any) {
                          setInviteMsg(uiErrorMessage(e, "Failed to create invite."));
                        } finally {
                          setInviteBusy(false);
                        }
                      }}
                      disabled={inviteBusy || !inviteEmail.trim()}
                    >
                      {inviteBusy ? "Creating…" : "Create invite"}
                    </Button>

                    {inviteToken ? (
                      <Button
                        className="h-7 px-2 text-xs"
                        variant="outline"
                        onClick={() => {
                          const url = `${window.location.origin}/accept-invite?token=${encodeURIComponent(inviteToken)}`;
                          navigator.clipboard.writeText(url);
                          setInviteMsg("Invite link copied.");
                        }}
                      >
                        Copy invite link
                      </Button>
                    ) : null}
                  </div>

                  {inviteMsg ? <div role="status" aria-live="polite" className="mt-2 text-xs text-foreground">{inviteMsg}</div> : null}
                </div>

                {/* Pending invites */}
                <div className="rounded-xl border border-border bg-card overflow-hidden">
                  <div className="px-3 py-2 bg-muted/50 border-b border-border">
                    <div className="text-xs font-medium text-foreground">Pending invites</div>
                  </div>

                  {teamLoading ? (
                    <div className="p-3"><Skeleton className="h-20 w-full" /></div>
                  ) : teamError ? (
                    <div className="p-3 text-xs text-bb-status-danger-fg">{teamError}</div>
                  ) : teamInvites.length === 0 ? (
                    <div className="p-3 text-xs text-muted-foreground">No pending invites.</div>
                  ) : (
                    <Table minWidth={640}>
                      <THead className="bg-muted/50">
                        <TableRow className="hover:bg-muted/50">
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Email</TableHead>
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Role</TableHead>
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Expires</TableHead>
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Actions</TableHead>
                        </TableRow>
                      </THead>
                      <TableBody>
                        {teamInvites.map((i) => (
                          <TableRow key={i.id} className="hover:bg-muted/50">
                            <TableCell className="py-2 font-medium text-foreground">
                              <span className="inline-block max-w-[280px] truncate" title={i.email}>
                                {i.email}
                              </span>
                            </TableCell>
                            <TableCell className="py-2 text-foreground">{i.role}</TableCell>
                            <TableCell className="py-2 text-foreground">{formatShortDate(i.expires_at)}</TableCell>
                            <TableCell className="py-2 text-right">
                              <div className="flex justify-end gap-2">
                                <Button
                                  className="h-7 px-2 text-xs"
                                  variant="outline"
                                  onClick={() => {
                                    setRevokeInviteTarget({ id: i.id, email: i.email });
                                    setRevokeInviteOpen(true);
                                  }}
                                >
                                  Revoke
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>

                {/* Members */}
                <div className="rounded-xl border border-border bg-card overflow-hidden">
                  <div className="px-3 py-2 bg-muted/50 border-b border-border">
                    <div className="text-xs font-medium text-foreground">Members</div>
                  </div>

                  {teamLoading ? (
                    <div className="p-3"><Skeleton className="h-20 w-full" /></div>
                  ) : teamError ? (
                    <div className="p-3 text-xs text-bb-status-danger-fg">{teamError}</div>
                  ) : (
                    <Table minWidth={720}>
                      <THead className="bg-muted/50">
                        <TableRow className="hover:bg-muted/50">
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Email</TableHead>
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Role</TableHead>
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Added</TableHead>
                          <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Actions</TableHead>
                        </TableRow>
                      </THead>
                      <TableBody>
                        {teamMembers.map((m) => {
                          const targetIsOwner = isOwner(m.role);
                          const targetIsLastOwner = targetIsOwner && teamOwnerCount <= 1;
                          const roleChangeRestriction = !canManageMemberRolesAllowlist
                            ? "Only owners and admins can change member roles."
                            : targetIsLastOwner
                              ? "Last owner cannot be downgraded."
                              : targetIsOwner && !isOwnerRole
                                ? "Only owners can change another owner."
                                : null;
                          const removeRestriction = !canManageMemberRolesAllowlist
                            ? "Only owners and admins can remove members."
                            : targetIsLastOwner
                              ? "Last owner cannot be removed."
                              : targetIsOwner && !isOwnerRole
                                ? "Only owners can remove another owner."
                                : null;

                          const shownEmail = (() => {
                            const raw = String((m as any).email || "").trim();
                            const isMe = currentUserId && String(m.user_id) === String(currentUserId);
                            return raw || (isMe ? String(currentUserEmail || "").trim() : "");
                          })();

                          return (
                            <TableRow key={m.user_id} className="hover:bg-muted/50">
                              <TableCell className="py-2 font-medium text-foreground">
                                <span className="inline-flex max-w-[280px] items-center truncate rounded-md bg-muted/50 border border-border px-2 py-1 text-xs text-foreground" title={shownEmail || "Email not available"}>
                                  {shownEmail || "Email not available"}
                                </span>
                              </TableCell>

                              <TableCell className="py-2 text-foreground">
                                <Select
                                  value={m.role}
                                  onValueChange={async (v) => {
                                    if (!selectedBusinessId) return;
                                    if (roleChangeRestriction) {
                                      setTeamError(roleChangeRestriction);
                                      return;
                                    }
                                    try {
                                      await updateMemberRole(selectedBusinessId, m.user_id, v);
                                      const res = await getTeam(selectedBusinessId);
                                      setTeamMembers(res.members ?? []);
                                      setTeamInvites(res.invites ?? []);
                                    } catch (e: any) {
                                      setTeamError(uiErrorMessage(e, "Failed to update member role."));
                                    }
                                  }}
                                  disabled={!!roleChangeRestriction}
                                >
                                  <SelectTrigger aria-label={`Role for ${shownEmail || "member"}`} className={`${selectTriggerClass} w-40`} title={roleChangeRestriction ?? undefined}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="MEMBER">Member</SelectItem>
                                    <SelectItem value="ACCOUNTANT">Accountant</SelectItem>
                                    <SelectItem value="BOOKKEEPER">Bookkeeper</SelectItem>
                                    <SelectItem value="ADMIN">Admin</SelectItem>
                                    <SelectItem value="OWNER" disabled={!isOwnerRole}>Owner</SelectItem>
                                  </SelectContent>
                                </Select>
                                {roleChangeRestriction ? (
                                  <div className="mt-1 max-w-[180px] text-[11px] text-muted-foreground">
                                    {roleChangeRestriction}
                                  </div>
                                ) : null}
                              </TableCell>

                              <TableCell className="py-2 text-foreground">{formatShortDate(m.created_at)}</TableCell>

                              <TableCell className="py-2 text-right">
                                <div className="inline-flex flex-col items-end">
                                  <HintWrap disabled={!!removeRestriction} reason={removeRestriction} className="inline-flex">
                                    <Button
                                      className="h-7 px-2 text-xs"
                                      variant="outline"
                                      onClick={() => {
                                        if (removeRestriction) {
                                          setTeamError(removeRestriction);
                                          return;
                                        }
                                        const shownEmail = String((m as any).email || "").trim() || "Member";
                                        setRemoveMemberTarget({ userId: m.user_id, email: shownEmail });
                                        setRemoveMemberConfirm("");
                                        setRemoveMemberOpen(true);
                                      }}
                                      disabled={!!removeRestriction}
                                    >
                                      Remove
                                    </Button>
                                  </HintWrap>
                                  {removeRestriction ? (
                                    <div className="mt-1 max-w-[180px] text-right text-[11px] text-muted-foreground">
                                      {removeRestriction}
                                    </div>
                                  ) : null}
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </div>

                <div className="text-[11px] text-muted-foreground">
                  Guardrails: last OWNER cannot be removed/downgraded; only OWNER can promote/remove an OWNER.
                </div>
              </>
            ) : (
              // Roles & Permissions
              <div className="space-y-3">
                <div className="rounded-xl border border-border bg-card p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-foreground">Roles & Permissions</div>
                      <div className="text-[11px] text-muted-foreground">These policies control supported changes after the static role allowlist check. Page visibility still follows the role allowlist.</div>
                    </div>
                    <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">
                      Enforced
                    </span>
                  </div>

                  {polLoading ? <div className="mt-3"><Skeleton className="h-20 w-full" /></div> : null}
                  {polError ? <div className="mt-3 text-xs text-bb-status-danger-fg">{polError}</div> : null}
                  {polMsg ? <div role="status" aria-live="polite" className="mt-3 text-xs text-foreground">{polMsg}</div> : null}
                </div>

                <div className="rounded-xl border border-border bg-card overflow-hidden">
                  <div className="px-3 py-2 bg-muted/50 border-b border-border">
                    <div className="text-xs font-medium text-foreground">Permissions matrix</div>
                  </div>

                  <Table minWidth={720}>
                    <THead className="bg-muted/50">
                      <TableRow className="hover:bg-muted/50">
                        <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Feature changes</TableHead>
                        {["OWNER", "ADMIN", "BOOKKEEPER", "ACCOUNTANT", "MEMBER"].map((r) => (
                          <TableHead key={r} className="text-[11px] uppercase tracking-wide text-muted-foreground text-center">{r}</TableHead>
                        ))}
                      </TableRow>
                    </THead>

                    <TableBody>
                      {[
                        ["ledger", "Ledger & periods"],
                        ["reconcile", "Reconciliation"],
                        ["issues", "Issue resolution"],
                        ["vendors", "Vendors"],
                        ["invoices", "Bills & payments"],
                        ["settings", "Business settings"],
                        ["bank_connections", "Accounts & bank connections"],
                        ["team_management", "Team management"],
                      ].map(([key, label]) => (
                        <TableRow key={key} className="hover:bg-muted/50">
                          <TableCell className="py-2 font-medium text-foreground">
                            <span className="inline-block max-w-[180px] truncate" title={label}>
                              {label}
                            </span>
                          </TableCell>

                          {["OWNER", "ADMIN", "BOOKKEEPER", "ACCOUNTANT", "MEMBER"].map((r) => {
                            const row = polRows.find((x) => String(x.role).toUpperCase() === r);
                            const value = String((row?.policy_json as any)?.[key] ?? "NONE").toUpperCase();
                            const label2 = value === "FULL" ? "Can change" : value === "VIEW" ? "View only" : "No changes";
                            const cls =
                              value === "FULL"
                                ? "bg-primary/10 text-primary border-primary/20"
                                : value === "VIEW"
                                  ? "bg-muted/50 text-foreground border-border"
                                  : "bg-muted/50 text-muted-foreground border-border";

                            const canEdit = isOwnerRole; // only owner edits for now

                            return (
                              <TableCell key={r} className="py-2 text-center">
                                {canEdit ? (
                                  <Select
                                    value={value}
                                    onValueChange={async (nextVal) => {
                                      if (!selectedBusinessId) return;

                                      const prevRows = polRows;
                                      setPolRows((cur) => {
                                        const out = [...cur];
                                        const idx = out.findIndex((x) => String(x.role).toUpperCase() === r);
                                        const base =
                                          idx >= 0
                                            ? (out[idx].policy_json as any)
                                            : {
                                              dashboard: "NONE",
                                              ledger: "NONE",
                                              reconcile: "NONE",
                                              issues: "NONE",
                                              vendors: "NONE",
                                              invoices: "NONE",
                                              reports: "NONE",
                                              settings: "NONE",
                                              bank_connections: "NONE",
                                              team_management: "NONE",
                                            };

                                        const nextPolicy = { ...base, [key]: String(nextVal).toUpperCase() };

                                        if (idx >= 0) out[idx] = { ...out[idx], policy_json: nextPolicy } as any;
                                        else out.push({ role: r, policy_json: nextPolicy } as any);
                                        return out;
                                      });

                                      try {
                                        const res = await upsertRolePolicy(selectedBusinessId, r, {
                                          ...(row?.policy_json as any),
                                          [key]: String(nextVal).toUpperCase(),
                                        });
                                        if (res?.item) {
                                          setPolRows((cur) => cur.map((x) => (String(x.role).toUpperCase() === r ? (res.item as any) : x)));
                                        }
                                        setPolMsg("Saved.");
                                      } catch (e: any) {
                                        setPolRows(prevRows);
                                        setPolMsg(uiErrorMessage(e, "Save failed."));
                                      }
                                    }}
                                  >
                                    <SelectTrigger className={`${selectTriggerClass} h-7 w-[88px] mx-auto`}>
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="NONE">No changes</SelectItem>
                                      <SelectItem value="VIEW">View only</SelectItem>
                                      <SelectItem value="FULL">Can change</SelectItem>
                                    </SelectContent>
                                  </Select>
                                ) : (
                                  <span className={"inline-flex items-center justify-center rounded-full px-2 py-0.5 text-[11px] font-semibold border " + cls}>
                                    {label2}
                                  </span>
                                )}
                              </TableCell>
                            );
                          })}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>

                  <div className="px-3 py-2 text-[11px] text-muted-foreground border-t border-border">
                    “Can change” is required for supported mutations. “View only” and “No changes” both block mutations; static role allowlists determine page visibility.
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ) : tab === "bookkeeping" ? (
        <div className="space-y-4">
          {/* Bookkeeping Preferences */}
          <Card>
            <CardHeader className="space-y-0 pb-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <CardTitle>Bookkeeping Preferences</CardTitle>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Configure tolerances and issue detection settings.
                  </div>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {bkError ? (
                <div className="rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
                  {bkError}
                </div>
              ) : null}

              {bkMsg ? <div role="status" aria-live="polite" className="text-xs text-foreground">{bkMsg}</div> : null}
              {bkLoading ? <Skeleton className="h-20 w-full" /> : null}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <Label htmlFor="settings-field-2" className="text-[11px]">Amount tolerance ($)</Label>
                  <Input id="settings-field-2" className={inputH7} value={bkAmountTol} onChange={(e) => setBkAmountTol(e.target.value)} />
                  <div className="text-[11px] text-muted-foreground">Maximum difference allowed when matching ledger entries to bank transactions.</div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="settings-field-3" className="text-[11px]">Days tolerance</Label>
                  <Input id="settings-field-3" className={inputH7} value={bkDaysTol} onChange={(e) => setBkDaysTol(e.target.value)} />
                  <div className="text-[11px] text-muted-foreground">Maximum days difference between ledger and bank transaction dates.</div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="settings-field-4" className="text-[11px]">Duplicate detection window (days)</Label>
                  <Input id="settings-field-4" className={inputH7} value={bkDupWindow} onChange={(e) => setBkDupWindow(e.target.value)} />
                  <div className="text-[11px] text-muted-foreground">Time window to check for potential duplicate entries.</div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="settings-field-5" className="text-[11px]">Stale check threshold (days)</Label>
                  <Input id="settings-field-5" className={inputH7} value={bkStaleDays} onChange={(e) => setBkStaleDays(e.target.value)} />
                  <div className="text-[11px] text-muted-foreground">Days before an uncleared check is flagged as stale.</div>
                </div>
              </div>

              <div className="rounded-xl border border-border bg-card p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium text-foreground">Auto-suggest categories</div>
                    <div className="text-[11px] text-muted-foreground">Automatically suggest categories based on payee history and rules.</div>
                  </div>

                  <div className="flex items-center gap-2">
                    <PillToggle checked={bkAutoSuggest} onCheckedChange={(next: boolean) => setBkAutoSuggest(next)} />
                  </div>
                </div>
              </div>

              {(() => {
                const snap = JSON.stringify({
                  dollars: bkAmountTol,
                  days: bkDaysTol,
                  dup: bkDupWindow,
                  stale: bkStaleDays,
                  auto: bkAutoSuggest,
                });
                const dirty = bkInitial ? snap !== bkInitial : false;

                return (
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      className="h-7 px-3 text-xs"
                      disabled={!selectedBusinessId || bkSaving || !dirty}
                      onClick={async () => {
                        if (!selectedBusinessId) return;
                        setBkSaving(true);
                        setBkError(null);
                        setBkMsg(null);

                        try {
                          const cents = parsePlanningAmount(bkAmountTol);
                        if (cents === null || [bkDaysTol, bkDupWindow, bkStaleDays].some(value => !/^\d+$/.test(value.trim()) || Number(value) > 3650)) {
                          setBkError("Enter a nonnegative amount with up to two decimal places and whole days from 0 to 3650.");
                          return;
                        }
                          const payload = {
                            amountToleranceCents: String(cents),
                            daysTolerance: Number(bkDaysTol || "0"),
                            duplicateWindowDays: Number(bkDupWindow || "0"),
                            staleThresholdDays: Number(bkStaleDays || "0"),
                            autoSuggest: !!bkAutoSuggest,
                          };

                          const res = await updateBookkeepingPreferences(selectedBusinessId, payload);

                          const nextSnap = JSON.stringify({
                            dollars: (Number(res.amountToleranceCents || "0") / 100).toFixed(2),
                            days: String(res.daysTolerance ?? 3),
                            dup: String(res.duplicateWindowDays ?? 7),
                            stale: String(res.staleThresholdDays ?? 90),
                            auto: !!res.autoSuggest,
                          });

                          setBkInitial(nextSnap);
                          setBkMsg("Saved.");
                        } catch (e: any) {
                          setBkError(uiErrorMessage(e, "Save failed."));
                        } finally {
                          setBkSaving(false);
                        }
                      }}
                    >
                      {bkSaving ? "Saving…" : "Save preferences"}
                    </Button>
                  </div>
                );
              })()}
            </CardContent>
          </Card>

          {/* Categories */}
          <Card>
            <CardHeader className="space-y-0 pb-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <CardTitle>Categories</CardTitle>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Keep this list short and clean. Archive categories you don’t use.
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Label className="text-[11px] text-muted-foreground">Show archived</Label>
                  <input
                    type="checkbox"
                    checked={catShowArchived}
                    onChange={(e) => setCatShowArchived(e.target.checked)}
                  />
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-3">
              {catError ? (
                <div className="rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
                  {catError}
                </div>
              ) : null}

              <div className="flex items-end gap-2">
                <div className="flex-1 space-y-1">
                  <Label htmlFor="settings-field-6" className="text-[11px]">Add category</Label>
                  <Input id="settings-field-6"
                    className={inputH7}
                    aria-label="New category name"
                    value={catNewName}
                    onChange={(e) => setCatNewName(e.target.value)}
                    onKeyDown={async (e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();

                      if (!selectedBusinessId) return;
                      const name = catNewName.trim();
                      if (!name) return;

                      setCatError(null);
                      try {
                        await createCategory(selectedBusinessId, name);
                        setCatNewName("");
                        await refreshCategoriesAfterMutation(selectedBusinessId, catShowArchived);
                      } catch (err: any) {
                        setCatError(uiErrorMessage(err, "Failed to create category."));
                      }
                    }}
                    placeholder="e.g. Office Supplies"
                  />
                </div>
                <Button
                  className="h-7 px-3 text-xs"
                  onClick={async () => {
                    if (!selectedBusinessId) return;
                    const name = catNewName.trim();
                    if (!name) return;

                    setCatError(null);
                    try {
                      await createCategory(selectedBusinessId, name);
                      setCatNewName("");
                      await refreshCategoriesAfterMutation(selectedBusinessId, catShowArchived);
                    } catch (e: any) {
                      setCatError(uiErrorMessage(e, "Failed to create category."));
                    }
                  }}
                  disabled={!selectedBusinessId || !catNewName.trim()}
                >
                  Add
                </Button>
              </div>

              {catLoading ? <Skeleton className="h-10 w-full" /> : null}

              {(categories ?? []).length === 0 ? (
                <div className="text-xs text-muted-foreground">No categories yet.</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {(categories ?? []).map((c: any) => {
                    const archived = !!(c.archived_at || c.archivedAt || c.archived);

                    return (
                      <span
                        key={c.id}
                        className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs text-foreground"
                      >
                        <span className="max-w-[220px] truncate" title={c.name}>
                          {c.name}
                        </span>

                        {!archived ? (
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground"
                            title="Archive"
                            onClick={async () => {
                              if (!selectedBusinessId) return;
                              setCatError(null);
                              try {
                                await updateCategory(selectedBusinessId, c.id, { archived: true });
                                await refreshCategoriesAfterMutation(selectedBusinessId, catShowArchived);
                              } catch (e: any) {
                                setCatError(uiErrorMessage(e, "Cannot archive category."));
                              }
                            }}
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="text-muted-foreground hover:text-foreground"
                              title="Unarchive"
                              onClick={async () => {
                                if (!selectedBusinessId) return;
                                setCatError(null);
                                try {
                                  await updateCategory(selectedBusinessId, c.id, { archived: false });
                                  await refreshCategoriesAfterMutation(selectedBusinessId, catShowArchived);
                                } catch (e: any) {
                                  setCatError(uiErrorMessage(e, "Cannot unarchive category."));
                                }
                              }}
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              className="text-bb-status-danger-fg hover:text-bb-status-danger-fg"
                              title="Delete category"
                              onClick={() => {
                                setCategoryDeleteTarget({ id: c.id, name: c.name });
                                setCategoryDeleteOpen(true);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </span>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : tab === "accounts" ? (
        <Card>
          <CardHeader className="space-y-0 pb-3">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <CardTitle>Accounts</CardTitle>
                <div className="mt-1 text-xs text-muted-foreground">Manage bank accounts, cash accounts, and credit cards.</div>
              </div>

              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <Label className="text-[11px] text-muted-foreground">Show archived</Label>
                  <PillToggle checked={showArchivedAccounts} onCheckedChange={setShowArchivedAccounts} />
                </div>

                <Button
                  size="sm"
                  onClick={() => {
                    setErr(null);
                    setPlaidDraft(null);
                    setCreateMode("choose");
                    setOpen(true);
                  }}
                >
                  Add account
                </Button>

                <AppDialog
                  open={open}
                  onClose={() => {
                    setOpen(false);
                    setErr(null);
                    setCreateMode("choose");
                    setPlaidDraft(null);
                  }}
                  title="Create account"
                  size={createMode === "choose" ? "xs" : "sm"}
                  footer={
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        {createMode !== "choose" ? (
                          <Button
                            variant="outline"
                            className="h-7 px-3 text-xs"
                            onClick={() => {
                              setErr(null);
                              setCreateMode("choose");
                              // keep any entered manual fields; only clear plaid draft
                              setPlaidDraft(null);
                            }}
                            disabled={saving}
                          >
                            Back
                          </Button>
                        ) : null}
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        <Button
                          variant="outline"
                          className="h-7 px-3 text-xs"
                          onClick={() => {
                            setOpen(false);
                            setErr(null);
                            setCreateMode("choose");
                            setPlaidDraft(null);
                          }}
                          disabled={saving}
                        >
                          Cancel
                        </Button>

                        <Button
                          className="h-7 px-3 text-xs"
                          onClick={() => {
                            if (createMode === "manual") {
                              onCreateAccount();
                              return;
                            }
                            if (createMode === "choose") {
                              setErr("Select a creation method.");
                              return;
                            }
                          }}
                          disabled={
                            saving ||
                            !selectedBusinessId ||
                            createMode === "plaid" ||
                            (createMode === "manual" ? !name.trim() : false)
                          }
                        >
                          {saving ? "Working…" : (createMode === "manual" ? "Create" : "Continue")}
                        </Button>
                      </div>
                    </div>
                  }
                >
                  <div className="space-y-3">
                    {err && <div className="text-sm text-bb-status-danger-fg">{err}</div>}

                    {createMode === "choose" ? (
                      <div className="space-y-3">
                        <div className="rounded-lg border border-border bg-muted/50 p-3">
                          <div className="text-sm font-semibold text-foreground">How would you like to add this account?</div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            Connect via Plaid for automatic bank sync, or set up manually for cash/offline tracking.
                          </div>
                        </div>

                        <button
                          type="button"
                          className="w-full rounded-xl border border-border bg-card p-4 text-left hover:bg-muted/50"
                          onClick={() => setCreateMode("plaid")}
                          disabled={!selectedBusinessId}
                        >
                          <div className="text-sm font-semibold text-foreground">Connect with Plaid</div>
                          <div className="mt-1 text-xs text-muted-foreground">Link your bank account for automatic transaction sync</div>
                        </button>

                        <button
                          type="button"
                          className="w-full rounded-xl border border-border bg-card p-4 text-left hover:bg-muted/50"
                          onClick={() => setCreateMode("manual")}
                        >
                          <div className="text-sm font-semibold text-foreground">Set up account manually</div>
                          <div className="mt-1 text-xs text-muted-foreground">For cash accounts or manual tracking</div>
                        </button>
                      </div>
                    ) : createMode === "manual" ? (
                      <>

                        <div className="space-y-1">
                          <Label htmlFor="settings-field-7">Name</Label>
                          <Input id="settings-field-7" className={inputH7} value={name} onChange={(e) => setName(e.target.value)} />
                        </div>

                        <div className="space-y-1">
                          <Label>Type</Label>
                          <Select
                            value={type}
                            onValueChange={(v) => {
                              const nextType = v as AccountType;
                              setType(nextType);
                              if (isCashAccountType(nextType)) {
                                setManualInstitution("");
                                setManualLast4("");
                              }
                            }}
                          >
                            <SelectTrigger aria-label="Select type" className={selectTriggerClass}><SelectValue placeholder="Select type" /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="CHECKING">Checking</SelectItem>
                              <SelectItem value="SAVINGS">Savings</SelectItem>
                              <SelectItem value="CREDIT_CARD">Credit card</SelectItem>
                              <SelectItem value="CASH">Cash</SelectItem>
                              <SelectItem value="OTHER">Other</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {isManualCash ? (
                          <div className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2">
                            <div className="text-xs font-semibold text-foreground">Cash book</div>
                            <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                              Record receipts and payments directly in the ledger. A cash book has no bank institution, account number, Plaid connection, or reconciliation workflow.
                            </div>
                          </div>
                        ) : null}

                        <div className={`grid gap-3 ${isManualCash ? "grid-cols-1" : "grid-cols-2"}`}>
                          <div className="space-y-1">
                            <Label>Currency</Label>
                            <Select value={manualCurrency} onValueChange={(v) => setManualCurrency(v)}>
                              <SelectTrigger className={selectTriggerClass}><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="USD">USD</SelectItem>
                                <SelectItem value="CAD">CAD</SelectItem>
                                <SelectItem value="MXN">MXN</SelectItem>
                                <SelectItem value="EUR">EUR</SelectItem>
                                <SelectItem value="GBP">GBP</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          {!isManualCash ? (
                            <>
                              <div className="space-y-1">
                                <Label htmlFor="settings-field-8">Last 4 digits</Label>
                                <Input id="settings-field-8"
                                  className={inputH7}
                                  value={manualLast4}
                                  onChange={(e) => setManualLast4(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                                  placeholder="1234"
                                />
                              </div>

                              <div className="col-span-2 space-y-1">
                                <Label htmlFor="settings-field-9">Institution name</Label>
                                <Input id="settings-field-9"
                                  className={inputH7}
                                  value={manualInstitution}
                                  onChange={(e) => setManualInstitution(e.target.value)}
                                  placeholder="Bank name (optional)"
                                  list="institution-suggestions"
                                />
                                <datalist id="institution-suggestions">
                                  {institutionSuggestions.map((x) => (
                                    <option key={x} value={x} />
                                  ))}
                                </datalist>
                              </div>
                            </>
                          ) : null}
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <Label htmlFor="settings-field-10">{isManualCash ? "Opening cash balance" : "Opening balance"}</Label>
                            <Input id="settings-field-10" className={inputH7} value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
                          </div>
                          <div className="space-y-1">
                            <Label>{isManualCash ? "Cash book start date" : "Opening date"}</Label>
                            <div className="w-full">
                              <AppDatePicker value={openingDate} onChange={(next) => setOpeningDate(next)} allowClear={false} />
                            </div>                          </div>
                        </div>
                      </>
                    ) : (
                      <>

                        <div className="text-sm text-foreground">
                          Choose an opening balance date (retention start). You’ll review account details next.
                        </div>

                        <div className="space-y-1">
                          <Label>Opening date</Label>
                          <div className="w-full">
                            <AppDatePicker value={openingDate} onChange={(next) => setOpeningDate(next)} allowClear={false} />
                          </div>                        </div>

                        <Button
                          className="h-8 px-3 text-xs"
                          onClick={async () => {
                            if (!selectedBusinessId || plaidLaunchingRef.current) return;
                            const launchEpoch = tabEpochRef.current;
                            try { newPlaidHandler.current?.destroy?.(); } catch {}
                            newPlaidHandler.current = null;
                            plaidLaunchingRef.current = true;
                            setPlaidLaunching(true);
                            const releaseLaunch = () => {
                              if (launchEpoch === tabEpochRef.current) { plaidLaunchingRef.current = false; setPlaidLaunching(false); }
                            };
                            try {
                              // Open Plaid Link using business-level token; PlaidConnectButton is account-scoped, so we do it here.
                              const lt: any = await plaidLinkTokenBusiness(selectedBusinessId);
                              const linkToken = lt?.link_token;
                              if (!linkToken) throw new Error("Failed to create link token");

                              await loadPlaidLink();
                              if (launchEpoch !== tabEpochRef.current) return;

                              const handler = (window as any).Plaid.create({
                                token: linkToken,
                                onExit: releaseLaunch,
                                onSuccess: (public_token: string, metadata: any) => {
                                  if (launchEpoch !== tabEpochRef.current) return;
                                  releaseLaunch();
                                  const institution = metadata?.institution
                                    ? { name: metadata.institution.name, institution_id: metadata.institution.institution_id }
                                    : undefined;

                                  const accountsRaw = Array.isArray(metadata?.accounts) ? metadata.accounts : [];
                                  const accounts: PlaidAccountChoice[] = accountsRaw
                                    .map((a: any) => ({
                                      id: String(a?.id ?? ""),
                                      name: a?.name ? String(a.name) : undefined,
                                      mask: a?.mask ? String(a.mask) : undefined,
                                      type: a?.type ? String(a.type) : undefined,
                                      subtype: a?.subtype ? String(a.subtype) : undefined,
                                    }))
                                    .filter((a: PlaidAccountChoice) => !!a.id);
                                  const first = accounts[0];
                                  if (!first?.id) {
                                    setErr("Plaid returned no accounts");
                                    return;
                                  }

                                  // Prefill draft from Plaid; user confirms the exact account on review.
                                  setPlaidDraft({
                                    public_token,
                                    institution,
                                    plaidAccountId: first.id,
                                    accounts,
                                    createAdditionalPlaidAccountIds: [],
                                    mask: first.mask,
                                    name: first.name ?? (institution?.name ? `${institution.name} Account` : "Bank Account"),
                                    type: accountTypeFromPlaid(first),
                                    effectiveStartDate: openingDate,
                                  });

                                  setPlaidReviewOpen(true);
                                },
                              });

                              newPlaidHandler.current = handler;
                              handler.open();
                            } catch (e: any) {
                              if (launchEpoch === tabEpochRef.current) {
                                try { newPlaidHandler.current?.destroy?.(); } catch {}
                                newPlaidHandler.current = null;
                              }
                              if (launchEpoch === tabEpochRef.current) setErr(uiErrorMessage(e, "Plaid failed."));
                            } finally {
                              if (!newPlaidHandler.current) releaseLaunch();
                            }
                          }}
                          disabled={!selectedBusinessId || plaidLaunching}
                        >
                          Continue to Plaid
                        </Button>
                      </>
                    )}
                  </div>
                </AppDialog>

                {/* Plaid review (step after Plaid selection) */}
                <AppDialog
                  open={plaidReviewOpen}
                  onClose={() => setPlaidReviewOpen(false)}
                  title="Review bank account"
                  size="md"
                  footer={
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        variant="outline"
                        onClick={() => {
                          setPlaidReviewOpen(false);
                          setCreateMode("plaid");
                        }}
                      >
                        Back
                      </Button>

                      <Button
                        onClick={async () => {
                          if (!selectedBusinessId || !plaidDraft) return;
                          setSaving(true);
                          setErr(null);
                          try {
                            const body: any = {
                              public_token: plaidDraft.public_token,
                              plaidAccountId: plaidDraft.plaidAccountId,
                              effectiveStartDate: plaidDraft.effectiveStartDate,
                              institution: plaidDraft.institution,
                              mask: plaidDraft.mask,
                              name: plaidDraft.name.trim(),
                              type: plaidDraft.type,
                              additionalAccounts: (plaidDraft.accounts ?? [])
                                .filter((account) =>
                                  account.id !== plaidDraft.plaidAccountId &&
                                  (plaidDraft.createAdditionalPlaidAccountIds ?? []).includes(account.id)
                                )
                                .map((account) => ({
                                  plaidAccountId: account.id,
                                  name: account.name ?? (plaidDraft.institution?.name ? `${plaidDraft.institution.name} Account` : "Bank Account"),
                                  type: accountTypeFromPlaid(account),
                                  subtype: account.subtype,
                                  mask: account.mask,
                                  effectiveStartDate: plaidDraft.effectiveStartDate,
                                })),
                            };

                            const res: any = await plaidCreateAccount(selectedBusinessId, body);
                            if (!res?.ok) throw new Error(res?.error ?? "Create failed");

                            qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                            if (!res?.setupComplete) {
                              setPlaidDraft(null);
                              setErr(
                                "The account was created and connected, but its first transaction sync is still pending. Close this dialog, open Reconcile, and use Sync to finish loading the bank history."
                              );
                              return;
                            }
                            setPlaidReviewOpen(false);
                            setOpen(false);

                            // Reset wizard for next time
                            setCreateMode("choose");
                            setPlaidDraft(null);
                          } catch (e: any) {
                            setErr(uiErrorMessage(e, "Failed to create account."));
                          } finally {
                            setSaving(false);
                          }
                        }}
                        disabled={saving || !plaidDraft?.name?.trim() || !plaidDraft?.plaidAccountId}
                      >
                        {saving ? "Creating…" : "Create Account"}
                      </Button>
                    </div>
                  }
                >
                  <div className="space-y-3">
                    {err ? <div className="text-sm text-bb-status-danger-fg">{err}</div> : null}

                    {(plaidDraft?.accounts?.length ?? 0) > 0 ? (
                      <div className="space-y-2">
                        <Label>Bank account</Label>
                        <div className="space-y-2">
                          {(plaidDraft?.accounts ?? []).map((bankAccount) => {
                            const label = `${bankAccount.name ?? "Account"}${bankAccount.mask ? ` • ****${bankAccount.mask}` : ""}${bankAccount.subtype ? ` • ${bankAccount.subtype}` : bankAccount.type ? ` • ${bankAccount.type}` : ""}`;
                            return (
                              <label
                                key={bankAccount.id}
                                className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs text-foreground"
                              >
                                <input
                                  type="radio"
                                  name="new-plaid-account"
                                  className="h-4 w-4"
                                  checked={plaidDraft?.plaidAccountId === bankAccount.id}
                                  onChange={() =>
                                    setPlaidDraft((cur) =>
                                      cur
                                        ? {
                                            ...cur,
                                            plaidAccountId: bankAccount.id,
                                            createAdditionalPlaidAccountIds: (cur.createAdditionalPlaidAccountIds ?? []).filter(
                                              (id) => id !== bankAccount.id
                                            ),
                                            mask: bankAccount.mask,
                                            name:
                                              bankAccount.name ??
                                              (cur.institution?.name ? `${cur.institution.name} Account` : cur.name),
                                            type: accountTypeFromPlaid(bankAccount, cur.type as AccountType),
                                          }
                                        : cur
                                    )
                                  }
                                />
                                <span className="min-w-0 truncate">{label}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {(plaidDraft?.accounts ?? []).some((account) => account.id !== plaidDraft?.plaidAccountId) ? (
                      <div className="rounded-md border border-border bg-muted/30 px-3 py-2">
                        <div className="text-xs font-semibold text-foreground">Other consented accounts</div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          Optional: create separate BynkBook accounts for the other bank accounts selected in Plaid.
                        </div>
                        <div className="mt-2 space-y-2">
                          {(plaidDraft?.accounts ?? [])
                            .filter((account) => account.id !== plaidDraft?.plaidAccountId)
                            .map((account) => {
                              const label = `${account.name ?? "Account"}${account.mask ? ` • ****${account.mask}` : ""}${account.subtype ? ` • ${account.subtype}` : account.type ? ` • ${account.type}` : ""}`;
                              const checked = (plaidDraft?.createAdditionalPlaidAccountIds ?? []).includes(account.id);
                              return (
                                <label key={account.id} className="flex items-center gap-2 text-xs text-foreground">
                                  <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={checked}
                                    onChange={(e) =>
                                      setPlaidDraft((cur) => {
                                        if (!cur) return cur;
                                        const current = cur.createAdditionalPlaidAccountIds ?? [];
                                        return {
                                          ...cur,
                                          createAdditionalPlaidAccountIds: e.target.checked
                                            ? [...current, account.id]
                                            : current.filter((id) => id !== account.id),
                                        };
                                      })
                                    }
                                  />
                                  <span className="min-w-0 truncate">{label}</span>
                                </label>
                              );
                            })}
                        </div>
                      </div>
                    ) : null}

                    <div className="space-y-1">
                      <Label htmlFor="settings-field-11">Name</Label>
                      <Input id="settings-field-11"
                        className={inputH7}
                        value={plaidDraft?.name ?? ""}
                        onChange={(e) => setPlaidDraft((cur) => (cur ? { ...cur, name: e.target.value } : cur))}
                      />
                    </div>

                    <div className="space-y-1">
                      <Label>Type</Label>
                      <Select
                        value={(plaidDraft?.type ?? "CHECKING") as any}
                        onValueChange={(v) => setPlaidDraft((cur) => (cur ? { ...cur, type: v } : cur))}
                      >
                        <SelectTrigger className={selectTriggerClass}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="CHECKING">Checking</SelectItem>
                          <SelectItem value="SAVINGS">Savings</SelectItem>
                          <SelectItem value="CREDIT_CARD">Credit card</SelectItem>
                          <SelectItem value="OTHER">Other</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="settings-field-12">Institution</Label>
                        <Input id="settings-field-12" className={inputH7} value={plaidDraft?.institution?.name ?? ""} disabled />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="settings-field-13">Last 4</Label>
                        <Input id="settings-field-13" className={inputH7} value={plaidDraft?.mask ?? ""} disabled />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Label>Opening balance date</Label>
                      <div className="w-full">
                        <AppDatePicker
                          value={plaidDraft?.effectiveStartDate ?? todayYmd()}
                          onChange={(next) =>
                            setPlaidDraft((cur) => (cur ? { ...cur, effectiveStartDate: next } : cur))
                          }
                          allowClear={false}
                        />
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        This date controls how far back we retain transactions. Opening is computed after creation.
                      </div>
                    </div>
                  </div>
                </AppDialog>

                <AppDialog
                  open={deleteOpen}
                  onClose={() => {
                    setDeleteOpen(false);
                    setDeleteAccountId(null);
                    setDeleteAccountName("");
                    setDeleteErr(null);
                    setDeleteSuggestArchive(false);
                    setDeleteBusy(false);
                    setDeleteConfirmText("");
                  }}
                  title="Delete account"
                  description="Permanent deletion is only allowed when the account has no related accounting records."
                  size="sm"
                  tone="danger"
                  footer={
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        variant="outline"
                        onClick={() => {
                          setDeleteOpen(false);
                          setDeleteAccountId(null);
                          setDeleteAccountName("");
                          setDeleteErr(null);
                          setDeleteSuggestArchive(false);
                          setDeleteBusy(false);
                          setDeleteConfirmText("");
                        }}
                        disabled={deleteBusy}
                      >
                        Cancel
                      </Button>

                      {deleteSuggestArchive ? (
                        <Button
                          variant="secondary"
                          disabled={deleteBusy || !deleteAccountId || !selectedBusinessId}
                          onClick={async () => {
                            if (!selectedBusinessId || !deleteAccountId) return;
                            setDeleteBusy(true);
                            setDeleteErr(null);
                            try {
                              await archiveAccount(selectedBusinessId, deleteAccountId);
                              qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                              setDeleteOpen(false);
                              setDeleteAccountId(null);
                              setDeleteAccountName("");
                              setDeleteSuggestArchive(false);
                              setDeleteConfirmText("");
                            } catch (e: any) {
                              setDeleteErr(uiErrorMessage(e, "Something went wrong. Try again."));
                            } finally {
                              setDeleteBusy(false);
                            }
                          }}
                        >
                          {deleteBusy ? "Archiving…" : "Archive instead"}
                        </Button>
                      ) : (
                        <Button
                          variant="destructive"
                          disabled={
                            deleteBusy ||
                            !deleteAccountId ||
                            !selectedBusinessId ||
                            deleteConfirmText.trim().toUpperCase() !== "DELETE"
                          }
                          onClick={async () => {
                            if (!selectedBusinessId || !deleteAccountId) return;

                            setDeleteBusy(true);
                            setDeleteErr(null);
                            setDeleteSuggestArchive(false);

                            try {
                              await deleteAccount(selectedBusinessId, deleteAccountId);
                              qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                              setDeleteOpen(false);
                              setDeleteAccountId(null);
                              setDeleteAccountName("");
                              setDeleteConfirmText("");
                            } catch (e: any) {
                              const msg = String(e?.message ?? "");
                              // Backend: 409 { ok:false, error:"Account has related rows; archive instead", related_total: ... }
                              if (msg.includes("Account has related rows") || msg.includes("archive instead") || msg.includes('"related_total"')) {
                                setDeleteErr("This account has related records. You can’t delete it. Archive it instead.");
                                setDeleteSuggestArchive(true);
                              } else {
                                setDeleteErr(uiErrorMessage(e, "Something went wrong. Try again."));
                              }
                            } finally {
                              setDeleteBusy(false);
                            }
                          }}
                        >
                          {deleteBusy ? "Deleting…" : "Delete"}
                        </Button>
                      )}
                    </div>
                  }
                >
                  <div className="text-sm text-foreground">
                    <div className="font-medium text-foreground">{deleteAccountName || "This account"}</div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      Deleting an account cannot be undone.
                    </div>

                    {deleteSuggestArchive ? (
                      <div className="mt-3 rounded-md border border-bb-status-warning-border bg-bb-status-warning-bg px-3 py-2 text-xs text-bb-status-warning-fg">
                        This account has related records, so hard delete is blocked. Archive hides the account while preserving accounting history.
                      </div>
                    ) : null}

                    <div className="mt-3 space-y-1">
                      <Label htmlFor="delete-account-confirm">Type DELETE to continue</Label>
                      <Input
                        id="delete-account-confirm"
                        value={deleteConfirmText}
                        onChange={(e) => setDeleteConfirmText(e.target.value)}
                        placeholder="DELETE"
                        disabled={deleteBusy}
                      />
                    </div>

                    {deleteErr ? (
                      <div className="mt-3 rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
                        {deleteErr}
                      </div>
                    ) : null}
                  </div>
                </AppDialog>

                <AppDialog
                  open={editOpen}
                  onClose={() => setEditOpen(false)}
                  title="Edit account"
                  size="md"
                  footer={
                    <div className="flex items-center justify-end gap-2">
                      <Button variant="outline" onClick={() => setEditOpen(false)} disabled={editBusy}>
                        Cancel
                      </Button>

                      <Button
                        onClick={async () => {
                          if (!selectedBusinessId || !editAccountId) return;

                          setEditBusy(true);
                          setEditErr(null);

                          try {
                            const elig = deleteEligByAccount[editAccountId];
                            const canEditOpening = !!elig?.eligible;

                            const cents = parseMoneyToCents(editOpeningBalance || "0");

                            const patch: any = { name: editName.trim(), type: editType };
                            if (canEditOpening) {
                              patch.opening_balance_cents = cents;
                              patch.opening_balance_date = editOpeningDate;
                            }

                            await patchAccount(selectedBusinessId, editAccountId, patch);
                            qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                            setEditOpen(false);
                          } catch (e: any) {
                            setEditErr(uiErrorMessage(e, "Save failed."));
                          } finally {
                            setEditBusy(false);
                          }
                        }}
                        disabled={editBusy || !editName.trim()}
                      >
                        {editBusy ? "Saving…" : "Save"}
                      </Button>
                    </div>
                  }
                >
                  <div className="space-y-3">
                    {editErr ? <div className="text-sm text-bb-status-danger-fg">{editErr}</div> : null}

                    <div className="space-y-1">
                      <Label htmlFor="settings-field-14">Name</Label>
                      <Input id="settings-field-14" className={inputH7} value={editName} onChange={(e) => setEditName(e.target.value)} />
                    </div>

                    <div className="space-y-1">
                      <Label>Type</Label>
                      <Select value={editType} onValueChange={(v) => setEditType(v as AccountType)}>
                        <SelectTrigger aria-label="Select type" className={selectTriggerClass}><SelectValue placeholder="Select type" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="CHECKING">Checking</SelectItem>
                          <SelectItem value="SAVINGS">Savings</SelectItem>
                          <SelectItem value="CREDIT_CARD">Credit card</SelectItem>
                          <SelectItem value="CASH">Cash</SelectItem>
                          <SelectItem value="OTHER">Other</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {isCashAccountType(editType) ? (
                      <div className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs leading-5 text-muted-foreground">
                        Cash books do not connect to a bank or use reconciliation. Any existing bank connection must be disconnected before this type can be saved.
                      </div>
                    ) : null}

                    {(() => {
                      const elig = editAccountId ? deleteEligByAccount[editAccountId] : null;
                      const canEditOpening = !!elig?.eligible;

                      return (
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <Label htmlFor="settings-field-15">Opening balance</Label>
                            <Input id="settings-field-15"
                              className={inputH7}
                              value={editOpeningBalance}
                              onChange={(e) => setEditOpeningBalance(e.target.value)}
                              disabled={!canEditOpening}
                              title={!canEditOpening ? "Opening fields can only be edited before any related data exists." : "Edit opening balance"}
                            />
                          </div>

                          <div className="space-y-1">
                            <Label>Opening date</Label>
                            <div className="w-full">
                              <AppDatePicker
                                value={editOpeningDate}
                                onChange={(next) => setEditOpeningDate(next)}
                                disabled={!canEditOpening}
                                allowClear={false}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </AppDialog>
              </div>
            </div>
          </CardHeader>

          <CardContent>
            {accountsQ.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : visibleAccounts.length === 0 ? (
              <div className="text-sm text-muted-foreground">
                {showArchivedAccounts ? "No accounts yet." : "No active accounts. Turn on Show archived to view archived accounts."}
              </div>
            ) : (
              <div className="rounded-xl border border-border bg-card overflow-hidden">
                <Table minWidth={1180}>
                  <THead className="bg-muted/50">
                    <TableRow className="hover:bg-muted/50">
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Name</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Type</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Institution</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground">Last 4</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Opening balance</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Status</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-center">Plaid</TableHead>
                      <TableHead className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Actions</TableHead>
                    </TableRow>
                  </THead>

                  <TableBody>
                    {visibleAccounts.map((a) => {
                      const amount = currency.format(a.opening_balance_cents / 100);
                      const date = formatDateOnlyShort(a.opening_balance_date);
                      const isArchived = !!a.archived_at;
                      const isCashAccount = isCashAccountType(a.type);

                      const st = plaidByAccount[a.id];
                      const loading = !!plaidLoading[a.id];
                      const checked = !!plaidChecked[a.id];

                      return (
                        <TableRow key={a.id} className="hover:bg-muted/50">
                          <TableCell className="py-2 font-medium text-foreground">
                            <span className="inline-block max-w-[180px] truncate" title={a.name}>
                              {a.name}
                            </span>
                          </TableCell>
                          <TableCell className="py-2 text-foreground">{formatAccountType(a.type)}</TableCell>

                          {/* Institution (Plaid OR manual) */}
                          <TableCell className="py-2 text-foreground text-xs">
                            {isCashAccount ? (
                              <span className="text-muted-foreground">Not applicable</span>
                            ) : st?.institutionName ? (
                              <span className="truncate inline-block max-w-[220px]" title={st.institutionName}>
                                {st.institutionName}
                              </span>
                            ) : (a as any)?.institution_name ? (
                              <span className="truncate inline-block max-w-[220px]" title={(a as any).institution_name}>
                                {(a as any).institution_name}
                              </span>
                            ) : (
                              <span className="text-muted-foreground/80"></span>
                            )}
                          </TableCell>

                          {/* Last 4 (Plaid OR manual) */}
                          <TableCell className="py-2 text-foreground text-xs font-mono">
                            {isCashAccount
                              ? <span className="text-muted-foreground">—</span>
                              : st?.last4
                              ? `•••• ${st.last4}`
                              : (a as any)?.last4
                                ? `•••• ${(a as any).last4}`
                                : st?.connected
                                  ? <span className="text-muted-foreground">Reconnect</span>
                                  : <span className="text-muted-foreground/80"></span>}
                          </TableCell>

                          <TableCell className="py-2 text-right">
                            <div className="font-medium text-foreground leading-none">{amount}</div>
                            {date ? <div className="text-[11px] text-muted-foreground leading-none mt-1">{date}</div> : null}
                          </TableCell>

                          <TableCell className="py-2 text-right">
                            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${isArchived ? "bg-muted text-foreground" : "bg-primary/10 text-primary"}`}>
                              {isArchived ? "Archived" : "Active"}
                            </span>
                          </TableCell>

                          {/* Plaid status and last successful transaction sync */}
                          <TableCell className="py-2 text-center">
                            <div className="flex flex-col items-center gap-1">
                            {isCashAccount ? (
                              <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                                Cash book
                              </span>
                            ) : !st && loading ? (
                              <span className="text-[11px] text-muted-foreground">Checking…</span>
                            ) : st?.needsAttention ? (
                              <span
                                className="inline-flex items-center rounded-full bg-bb-status-warning-bg text-bb-status-warning-fg px-2 py-0.5 text-[11px] font-medium"
                                title={st?.errorMessage ?? "Reconnect required"}
                              >
                                Needs attention
                              </span>
                            ) : isArchived ? (
                              <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">
                                Not connected
                              </span>
                            ) : st?.connected ? (
                              <span className="inline-flex items-center rounded-full bg-primary/10 text-primary px-2 py-0.5 text-[11px] font-medium">
                                Connected
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">
                                Not connected
                              </span>
                            )}
                            {!isCashAccount && st?.connected && (st.plaidLastSuccessfulUpdateAt || st.lastSyncAt) ? (
                              <span
                                className="text-xs text-muted-foreground"
                                title={[
                                  st.plaidLastSuccessfulUpdateAt
                                    ? `Plaid bank data: ${new Date(st.plaidLastSuccessfulUpdateAt).toLocaleString()}`
                                    : null,
                                  st.lastSyncAt
                                    ? `BynkBook cursor sync: ${new Date(st.lastSyncAt).toLocaleString()}`
                                    : null,
                                  st.transactionsRefreshProductActive === false
                                    ? "Instant bank refresh is not enabled; Plaid uses scheduled updates."
                                    : null,
                                ].filter(Boolean).join(" • ")}
                              >
                                {st.plaidLastSuccessfulUpdateAt ? "Bank data" : "App sync"} {formatShortDate(st.plaidLastSuccessfulUpdateAt || st.lastSyncAt!)}
                              </span>
                            ) : !isCashAccount && st?.connected ? (
                              <span className="text-xs text-bb-status-warning-fg">No successful sync yet</span>
                            ) : null}
                            </div>
                          </TableCell>


                          {/* Actions */}
                          <TableCell className="py-2 text-right">
                            <div className="flex justify-end gap-1 items-center">
                              {(() => {
                                // Plaid actions live in Actions column
                                if (!selectedBusinessId) return null;

                                // Archived accounts: no Plaid actions, no edit/archive; delete handled separately
                                if (isArchived) return null;

                                // Cash accounts never connect to Plaid
                                if (isCashAccount) return null;

                                // While status is still loading/unknown, don't render connect/switch controls (prevents wrong flashes).
                                if (!checked || loading) return null;

                                // Needs attention -> Reconnect
                                if (st?.needsAttention && !isArchived) {
                                  return (
                                    <PlaidConnectButton
                                      businessId={selectedBusinessId}
                                      accountId={a.id}
                                      effectiveStartDate={todayYmd()}
                                      mode="reconnect"
                                      disabledClassName="opacity-50 cursor-not-allowed"
                                      buttonClassName="h-7 px-2 inline-flex items-center justify-center rounded-md border border-border text-xs font-medium hover:bg-muted/50"
                                      disabled={!selectedBusinessId}
                                      label="Reconnect (Plaid)"
                                      onConnected={async () => {
                                        try {
                                          const res: any = await plaidStatus(selectedBusinessId, a.id);
                                          setPlaidByAccount((cur) => ({
                                            ...cur,
                                            [a.id]: {
                                              connected: !!res?.connected,
                                              institutionName: res?.institutionName ?? undefined,
                                              last4: res?.last4 ?? null,
                                              status: res?.status ?? undefined,
                                              lastSyncAt: res?.lastSyncAt ?? null,
                                              plaidLastSuccessfulUpdateAt: res?.plaidLastSuccessfulUpdateAt ?? null,
                                              transactionsRefreshProductActive: res?.transactionsRefreshProductActive ?? null,
                                              needsAttention: !!res?.needsAttention,
                                              errorMessage: (res?.errorMessage ?? res?.error ?? null) as any,
                                            } as any,
                                          }));
                                          setPlaidChecked((cur) => ({ ...cur, [a.id]: true }));
                                          qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                                        } catch { }
                                      }}
                                    />
                                  );
                                }

                                // Not connected -> Connect Plaid
                                if (!st?.connected && !isArchived) {
                                  return (
                                    <PlaidConnectButton
                                      businessId={selectedBusinessId}
                                      accountId={a.id}
                                      effectiveStartDate={todayYmd()}
                                      disabledClassName="opacity-50 cursor-not-allowed"
                                      buttonClassName="h-7 px-2 inline-flex items-center justify-center rounded-md border border-border text-xs font-medium hover:bg-muted/50"
                                      disabled={!selectedBusinessId}
                                      label="Connect (Plaid)"
                                      onConnected={async () => {
                                        // Refresh status after connect
                                        try {
                                          const res: any = await plaidStatus(selectedBusinessId, a.id);
                                          setPlaidByAccount((cur) => ({
                                            ...cur,
                                            [a.id]: {
                                              connected: !!res?.connected,
                                              institutionName: res?.institutionName ?? undefined,
                                              last4: res?.last4 ?? null,
                                              status: res?.status ?? undefined,
                                              lastSyncAt: res?.lastSyncAt ?? null,
                                              plaidLastSuccessfulUpdateAt: res?.plaidLastSuccessfulUpdateAt ?? null,
                                              transactionsRefreshProductActive: res?.transactionsRefreshProductActive ?? null,
                                              needsAttention: !!res?.needsAttention,
                                              errorMessage: (res?.errorMessage ?? res?.error ?? null) as any,
                                            },
                                          }));
                                          setPlaidChecked((cur) => ({ ...cur, [a.id]: true }));
                                          qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                                        } catch { }
                                      }}
                                    />
                                  );
                                }

                                // Connected -> Switch + Disconnect (hide if archived)
                                if (st?.connected && !isArchived) {
                                  return (
                                    <>
                                      <PlaidConnectButton
                                        businessId={selectedBusinessId}
                                        accountId={a.id}
                                        effectiveStartDate={todayYmd()}
                                        disabledClassName="opacity-50 cursor-not-allowed"
                                        buttonClassName="h-7 px-2 inline-flex items-center justify-center rounded-md border border-border text-xs font-medium hover:bg-muted/50"
                                        disabled={!selectedBusinessId}
                                        label="Connect different bank account (Plaid)"
                                        onConnected={async () => {

                                          try {
                                            const res: any = await plaidStatus(selectedBusinessId, a.id);
                                            setPlaidByAccount((cur) => ({
                                              ...cur,
                                              [a.id]: {
                                                connected: !!res?.connected,
                                                institutionName: res?.institutionName ?? undefined,
                                                last4: res?.last4 ?? null,
                                                status: res?.status ?? undefined,
                                                lastSyncAt: res?.lastSyncAt ?? null,
                                                plaidLastSuccessfulUpdateAt: res?.plaidLastSuccessfulUpdateAt ?? null,
                                                transactionsRefreshProductActive: res?.transactionsRefreshProductActive ?? null,
                                                needsAttention: !!res?.needsAttention,
                                                errorMessage: (res?.errorMessage ?? res?.error ?? null) as any,
                                              },
                                            }));
                                            setPlaidChecked((cur) => ({ ...cur, [a.id]: true }));
                                          } catch { }
                                        }}
                                      />

                                      <button
                                        type="button"
                                        className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted/50"
                                        title="Disconnect Plaid"
                                        onClick={async () => {
                                          await plaidDisconnect(selectedBusinessId, a.id);
                                          setPlaidByAccount((cur) => ({
                                            ...cur,
                                            [a.id]: { connected: false, needsAttention: false, errorMessage: null },
                                          }));
                                          setPlaidChecked((cur) => ({ ...cur, [a.id]: true }));
                                        }}
                                      >
                                        <Link2Off className="h-4 w-4" />
                                      </button>
                                    </>
                                  );
                                }

                                return null;
                              })()}
                              {!isArchived ? (
                                <button
                                  type="button"
                                  className="h-6 w-6 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted/50"
                                  title="Edit"
                                  onClick={() => {
                                    setEditAccountId(a.id);
                                    setEditName(a.name);
                                    setEditType(a.type as AccountType);
                                    setEditOpeningBalance(String((Number(a.opening_balance_cents ?? 0) as any) / 100));
                                    setEditOpeningDate(normalizeDateOnly(a.opening_balance_date) || todayYmd());
                                    setEditErr(null);
                                    setEditOpen(true);
                                  }}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                              ) : null}

                              {/* Archive / Unarchive */}
                              <button
                                type="button"
                                className="h-6 w-6 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted/50"
                                title={isArchived ? "Unarchive" : "Archive"}
                                onClick={() => {
                                  setArchiveTarget({
                                    id: a.id,
                                    name: a.name,
                                    action: isArchived ? "unarchive" : "archive",
                                  });
                                  setArchiveConfirmText("");
                                  setArchiveConfirmOpen(true);
                                }}
                              >
                                <Archive className="h-3.5 w-3.5" />
                              </button>

                              {/* Delete (archived only) */}
                              {(() => {
                                if (!isArchived) return null;

                                const elig = deleteEligByAccount[a.id];
                                const loadingElig = !!deleteEligLoading[a.id];

                                const relatedTotal = elig?.related_total ?? null;

                                // Hardening: if backend reports 0 related rows, treat as eligible even if elig.eligible is false.
                                // This prevents the broken state: "Cannot delete: 0 related rows".
                                const eligible =
                                  !!elig?.eligible || (typeof relatedTotal === "number" && relatedTotal === 0);

                                const disabled = loadingElig || !eligible;
                                const title = loadingElig
                                  ? "Checking delete eligibility…"
                                  : eligible
                                    ? "Delete account"
                                    : typeof relatedTotal === "number"
                                      ? `Cannot delete: ${relatedTotal} related rows. Remove related data first.`
                                      : "Cannot delete: eligibility unavailable. Try again.";

                                return (
                                  <button
                                    type="button"
                                    className={`h-6 w-6 inline-flex items-center justify-center rounded-md border border-border ${disabled ? "text-muted-foreground/60 cursor-not-allowed" : "text-bb-status-danger-fg hover:bg-bb-status-danger-bg"
                                      }`}
                                    title={title}
                                    disabled={disabled}
                                    onClick={async () => {
                                      if (disabled) return;
                                      if (!selectedBusinessId) return;

                                      setDeleteErr(null);
                                      setDeleteSuggestArchive(false);
                                      setDeleteAccountId(String(a.id));
                                      setDeleteAccountName(String(a.name ?? "This account"));
                                      setDeleteOpen(true);
                                    }}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                );
                              })()}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        // Business tab
        <div className="space-y-4">
          <Card>
            <CardHeader className="space-y-0 pb-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <CardTitle>Profile</CardTitle>
                  <div className="mt-1 text-xs text-muted-foreground">Your account information</div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center rounded-full bg-primary/10 text-primary px-2 py-0.5 text-[11px] font-medium">
                    {roleLabel(selectedBusinessRole)}
                  </span>

                  <Button className="h-7 px-2 text-xs" variant="outline" onClick={onSignOut} title="Sign out">
                    Sign out
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="text-sm">
              <div className="font-medium text-foreground">{currentUserName || currentUserEmail || "—"}</div>
              <div className="text-xs text-muted-foreground">{currentUserEmail || "—"}</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="space-y-0 pb-3">
              <div className="min-w-0">
                <CardTitle>Appearance</CardTitle>
                <div className="mt-1 text-xs text-muted-foreground">
                  Choose how Bynkbook appears on this device.
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {themeOptions.map((option) => {
                  const selected = themePreference === option.value;

                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      className={[
                        "flex h-10 items-center justify-between rounded-md border px-3 text-sm font-medium transition-colors",
                        ringFocus,
                        selected
                          ? "border-primary bg-primary text-primary-foreground shadow-sm"
                          : "border-bb-border bg-bb-surface-card text-foreground hover:bg-bb-table-row-hover",
                      ].join(" ")}
                      onClick={() => setThemePreference(option.value)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={selected ? "text-primary-foreground" : "text-muted-foreground"}>{option.icon}</span>
                        <span className="truncate">{option.label}</span>
                      </span>

                      {selected ? <Check className="h-4 w-4 shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>

              <div className="text-xs text-muted-foreground">Saved on this browser.</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="space-y-0 pb-2">
              <CardTitle>Current Usage</CardTitle>
              <div className="mt-1 text-xs text-muted-foreground">Track your usage against plan limits</div>
            </CardHeader>

            <CardContent className="pt-0">
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="flex items-stretch">
                  <div className="flex-1 px-4 py-3 text-center">
                    <div className="text-lg font-semibold text-foreground leading-none">{usageQ.isLoading ? "—" : (usageQ.data?.entries_count ?? 0)}</div>
                    <div className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">Entries</div>
                  </div>
                  <div className="w-px bg-border" />
                  <div className="flex-1 px-4 py-3 text-center">
                    <div className="text-lg font-semibold text-foreground leading-none">{usageQ.isLoading ? "—" : (usageQ.data?.accounts_count ?? (accountsQ.data?.length ?? 0))}</div>
                    <div className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">Accounts</div>
                  </div>
                  <div className="w-px bg-border" />
                  <div className="flex-1 px-4 py-3 text-center">
                    <div className="text-lg font-semibold text-foreground leading-none">{usageQ.isLoading ? "—" : (usageQ.data?.members_count ?? 1)}</div>
                    <div className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">Users</div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="space-y-0 pb-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <CardTitle>Business Profile</CardTitle>
                  <div className="mt-1 text-xs text-muted-foreground">Optional profile details (saved)</div>
                </div>
                <span className="inline-flex items-center rounded-full bg-muted text-foreground px-2 py-0.5 text-[11px] font-medium">
                  {canEditBusinessProfile ? "Editable" : "View-only"}
                </span>
              </div>
            </CardHeader>

            <CardContent className="space-y-3">
              {bpMsg ? <div role="status" aria-live="polite" className="text-xs text-foreground">{bpMsg}</div> : null}
              {backupErr ? (
                <div className="rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
                  {backupErr}
                </div>
              ) : null}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="settings-field-16">Business name</Label>
                  <Input id="settings-field-16" className={inputH7} disabled value={selectedBusiness?.name ?? ""} />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="settings-field-17">Role</Label>
                  <Input id="settings-field-17" className={inputH7} disabled value={roleLabel(selectedBusinessRole)} />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="settings-field-18">Address</Label>
                  <Input id="settings-field-18" className={inputH7} value={bpAddress} onChange={(e) => setBpAddress(e.target.value)} disabled={!canEditBusinessProfile || bpSaving} />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="settings-field-19">Phone</Label>
                  <Input id="settings-field-19" className={inputH7} value={bpPhone} onChange={(e) => setBpPhone(e.target.value)} disabled={!canEditBusinessProfile || bpSaving} />
                </div>

                <div className="space-y-1">
                  <Label>Industry</Label>

                  <Select value={bpIndustry} onValueChange={(v) => { setBpIndustry(v); if (v !== "Other") setBpIndustryOther(""); }} disabled={!canEditBusinessProfile || bpSaving}>
                    <SelectTrigger aria-label="Industry" className={selectTriggerClass}>
                      <SelectValue placeholder="Select industry" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Accounting">Accounting</SelectItem>
                      <SelectItem value="Construction">Construction</SelectItem>
                      <SelectItem value="E-commerce">E-commerce</SelectItem>
                      <SelectItem value="Food & Beverage">Food &amp; Beverage</SelectItem>
                      <SelectItem value="Healthcare">Healthcare</SelectItem>
                      <SelectItem value="Home Services">Home Services</SelectItem>
                      <SelectItem value="Legal">Legal</SelectItem>
                      <SelectItem value="Logistics">Logistics</SelectItem>
                      <SelectItem value="Manufacturing">Manufacturing</SelectItem>
                      <SelectItem value="Real Estate">Real Estate</SelectItem>
                      <SelectItem value="Retail">Retail</SelectItem>
                      <SelectItem value="SaaS / Technology">SaaS / Technology</SelectItem>
                      <SelectItem value="Transportation">Transportation</SelectItem>
                      <SelectItem value="Other">Other</SelectItem>
                    </SelectContent>
                  </Select>

                  {bpIndustry === "Other" ? (
                    <Input aria-label="Other industry" className={inputH7} value={bpIndustryOther} onChange={(e) => setBpIndustryOther(e.target.value)} disabled={!canEditBusinessProfile || bpSaving} placeholder="Enter industry…" />
                  ) : null}
                </div>

                <div className="space-y-1 md:col-span-2">
                  <Label>Logo</Label>

                  <div className="flex items-center gap-2">
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        if (!file) return;
                        if (!canEditBusinessProfile || bpSaving || logoSaving) return;
                        logoUploader.enqueueAndStart([file]);
                        e.currentTarget.value = "";
                      }}
                    />

                    <Button
                      type="button"
                      variant="outline"
                      className="h-7"
                      disabled={!canEditBusinessProfile || bpSaving || logoSaving || logoUploader.hasActiveUploads}
                      onClick={() => logoInputRef.current?.click()}
                    >
                      <UploadCloud className="h-4 w-4 mr-2" />
                      {(selectedBusiness as any)?.logo_upload_id ? "Replace logo" : "Upload logo"}
                    </Button>

                    <div className="text-xs text-muted-foreground">
                      {(selectedBusiness as any)?.logo_upload_id ? "Logo uploaded" : "No logo uploaded"}
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  <Label>Currency</Label>
                  <Select value={bpCurrency} onValueChange={(v) => setBpCurrency(v)} disabled={!canEditBusinessProfile || bpSaving}>
                    <SelectTrigger aria-label="Currency" className={selectTriggerClass}><SelectValue placeholder="Currency" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="USD">USD — US Dollar</SelectItem>
                      <SelectItem value="CAD">CAD — Canadian Dollar</SelectItem>
                      <SelectItem value="MXN">MXN — Mexican Peso</SelectItem>
                      <SelectItem value="EUR">EUR — Euro</SelectItem>
                      <SelectItem value="GBP">GBP — British Pound</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label>Fiscal year start month</Label>
                  <Select value={bpFiscalMonth} onValueChange={(v) => setBpFiscalMonth(v)} disabled={!canEditBusinessProfile || bpSaving}>
                    <SelectTrigger aria-label="Fiscal year start month" className={selectTriggerClass}><SelectValue placeholder="Month" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">January</SelectItem>
                      <SelectItem value="2">February</SelectItem>
                      <SelectItem value="3">March</SelectItem>
                      <SelectItem value="4">April</SelectItem>
                      <SelectItem value="5">May</SelectItem>
                      <SelectItem value="6">June</SelectItem>
                      <SelectItem value="7">July</SelectItem>
                      <SelectItem value="8">August</SelectItem>
                      <SelectItem value="9">September</SelectItem>
                      <SelectItem value="10">October</SelectItem>
                      <SelectItem value="11">November</SelectItem>
                      <SelectItem value="12">December</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1 md:col-span-2">
                  <Label>Timezone</Label>
                  <Select value={bpTimezone} onValueChange={(v) => setBpTimezone(v)} disabled={!canEditBusinessProfile || bpSaving}>
                    <SelectTrigger aria-label="Timezone" className={selectTriggerClass}><SelectValue placeholder="Timezone" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="America/New_York">America/New_York (ET)</SelectItem>
                      <SelectItem value="America/Chicago">America/Chicago (CT)</SelectItem>
                      <SelectItem value="America/Denver">America/Denver (MT)</SelectItem>
                      <SelectItem value="America/Los_Angeles">America/Los_Angeles (PT)</SelectItem>
                      <SelectItem value="America/Phoenix">America/Phoenix (AZ)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 px-3 text-xs"
                    disabled={!selectedBusinessId || backupBusy}
                    onClick={() => {
                      void onDownloadBackup();
                    }}
                  >
                    {backupBusy ? "Preparing full backup…" : "Download full backup"}
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 px-3 text-xs"
                    disabled={!selectedBusinessId}
                    onClick={() => {
                      setExportClosedErr(null);
                      setExportClosedOpen(true);
                    }}
                  >
                    Export closed period
                  </Button>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <Button
                    className="h-7 px-3 text-xs"
                    disabled={!canEditBusinessProfile || bpSaving || !selectedBusinessId}
                    onClick={async () => {
                      if (!selectedBusinessId) return;
                      setBpSaving(true);
                      setBpMsg(null);
                      try {
                        await patchBusiness(selectedBusinessId, {
                          address: bpAddress.trim() || null,
                          phone: bpPhone.trim() || null,
                          industry: (bpIndustry === "Other" ? bpIndustryOther.trim() : bpIndustry.trim()) || null,
                          currency: (bpCurrency || "USD").toUpperCase(),
                          timezone: bpTimezone.trim() || "America/Chicago",
                          fiscal_year_start_month: Number(bpFiscalMonth || "1"),
                        });
                        qc.invalidateQueries({ queryKey: ["businesses"] });
                        setBpMsg("Saved.");
                      } catch (e: any) {
                        setBpMsg(uiErrorMessage(e, "Save failed."));
                      } finally {
                        setBpSaving(false);
                      }
                    }}
                  >
                    {bpSaving ? "Saving…" : "Save changes"}
                  </Button>
                </div>
              </div>

              {isOwnerRole ? (
                <div className="mt-5 border-t border-bb-status-danger-border pt-4">
                  <div className="rounded-lg border border-bb-status-danger-border bg-bb-status-danger-bg/40 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-semibold text-bb-status-danger-fg">
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          <span>Danger Zone</span>
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          These actions affect business data and still require typed confirmation before anything runs.
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                      <div className="rounded-md border border-bb-status-warning-border bg-card p-3">
                        <div className="text-xs font-semibold text-foreground">Reset business</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          Clears operational data for this business and leaves the workspace, members, accounts, categories, preferences, invites, and role policies in place.
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          className="mt-3 h-7 px-3 text-xs text-bb-status-warning-fg border-bb-status-warning-border hover:bg-bb-status-warning-bg"
                          onClick={() => {
                            setResetBusinessErr(null);
                            setResetBusinessConfirm("");
                            setResetBusinessOpen(true);
                          }}
                        >
                          Reset business
                        </Button>
                      </div>

                      <div className="rounded-md border border-bb-status-danger-border bg-card p-3">
                        <div className="text-xs font-semibold text-foreground">Delete business</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          Permanently deletes this business and all related data. This cannot be undone.
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          className="mt-3 h-7 px-3 text-xs text-bb-status-danger-fg border-bb-status-danger-border hover:bg-bb-status-danger-bg"
                          onClick={() => {
                            setDeleteBusinessErr(null);
                            setDeleteBusinessConfirm("");
                            setDeleteBusinessOpen(true);
                          }}
                        >
                          Delete business
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      )}

      <AppDialog
        open={exportClosedOpen}
        onClose={() => {
          if (exportClosedBusy) return;
          setExportClosedOpen(false);
        }}
        title="Export closed period"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-xs text-muted-foreground">
            Export a client-generated JSON snapshot for a closed month, including account previews, entries in the selected month, and month-filtered match groups.
          </div>

          {exportClosedErr ? (
            <div className="rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
              {exportClosedErr}
            </div>
          ) : null}

          <div className="space-y-1">
            <Label>Closed month</Label>
            <Select value={exportClosedMonth} onValueChange={setExportClosedMonth} disabled={exportClosedBusy || exportClosedPeriods.length === 0}>
              <SelectTrigger className={selectTriggerClass}>
                <SelectValue placeholder={exportClosedBusy ? "Loading…" : "Select month"} />
              </SelectTrigger>
              <SelectContent>
                {exportClosedPeriods.map((p) => (
                  <SelectItem key={p.month} value={p.month}>
                    {p.month}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {exportClosedPeriods.length === 0 && !exportClosedBusy ? (
              <div className="text-[11px] text-muted-foreground">No closed periods found.</div>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              className="h-7 px-3 text-xs"
              disabled={exportClosedBusy}
              onClick={() => {
                setExportClosedOpen(false);
                setExportClosedErr(null);
              }}
            >
              Cancel
            </Button>

            <Button
              className="h-7 px-3 text-xs"
              disabled={exportClosedBusy || !selectedBusinessId || !exportClosedMonth}
              onClick={() => {
                void onExportClosedPeriod();
              }}
            >
              {exportClosedBusy ? "Preparing export…" : "Download export"}
            </Button>
          </div>
        </div>
      </AppDialog>

      <AppDialog
        open={categoryDeleteOpen}
        onClose={() => setCategoryDeleteOpen(false)}
        title="Delete category"
        size="xs"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setCategoryDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!selectedBusinessId || !categoryDeleteTarget) return;
                setCatError(null);
                try {
                  await deleteCategory(selectedBusinessId, categoryDeleteTarget.id);
                  await refreshCategoriesAfterMutation(selectedBusinessId, catShowArchived);
                  setCategoryDeleteOpen(false);
                  setCategoryDeleteTarget(null);
                } catch (e: any) {
                  setCatError(uiErrorMessage(e, "Cannot delete category."));
                }
              }}
            >
              Delete category
            </Button>
          </div>
        }
      >
        <div className="text-sm text-foreground">
          Delete <span className="font-medium text-foreground">{categoryDeleteTarget?.name || "this category"}</span>? This cannot be undone.
        </div>
      </AppDialog>

      <AppDialog
        open={revokeInviteOpen}
        onClose={() => setRevokeInviteOpen(false)}
        title="Revoke invite"
        size="xs"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setRevokeInviteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!selectedBusinessId || !revokeInviteTarget) return;
                try {
                  await revokeInvite(selectedBusinessId, revokeInviteTarget.id);
                  const res = await getTeam(selectedBusinessId);
                  setTeamMembers(res.members ?? []);
                  setTeamInvites(res.invites ?? []);
                  setRevokeInviteOpen(false);
                  setRevokeInviteTarget(null);
                } catch (e: any) {
                  setTeamError(uiErrorMessage(e, "Failed to revoke invite."));
                }
              }}
            >
              Revoke invite
            </Button>
          </div>
        }
      >
        <div className="text-sm text-foreground">
          Revoke the pending invite for <span className="font-medium text-foreground">{revokeInviteTarget?.email || "this user"}</span>?
        </div>
      </AppDialog>

      <AppDialog
        open={removeMemberOpen}
        onClose={() => setRemoveMemberOpen(false)}
        title="Remove member"
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setRemoveMemberOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={removeMemberConfirm.trim().toUpperCase() !== "REMOVE"}
              onClick={async () => {
                if (!selectedBusinessId || !removeMemberTarget) return;
                try {
                  await removeMember(selectedBusinessId, removeMemberTarget.userId);
                  const res = await getTeam(selectedBusinessId);
                  setTeamMembers(res.members ?? []);
                  setTeamInvites(res.invites ?? []);
                  setRemoveMemberOpen(false);
                  setRemoveMemberTarget(null);
                  setRemoveMemberConfirm("");
                } catch (e: any) {
                  setTeamError(uiErrorMessage(e, "Failed to remove member."));
                }
              }}
            >
              Remove member
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="text-sm text-foreground">
            Remove <span className="font-medium text-foreground">{removeMemberTarget?.email || "this member"}</span> from the business?
          </div>

          <div className="space-y-1">
            <Label htmlFor="remove-member-confirm">Type REMOVE to continue</Label>
            <Input
              id="remove-member-confirm"
              value={removeMemberConfirm}
              onChange={(e) => setRemoveMemberConfirm(e.target.value)}
              placeholder="REMOVE"
            />
          </div>
        </div>
      </AppDialog>

      <AppDialog
        open={archiveConfirmOpen}
        onClose={() => setArchiveConfirmOpen(false)}
        title={archiveTarget?.action === "archive" ? "Archive account" : "Unarchive account"}
        description={archiveTarget?.action === "archive" ? "Archive keeps accounting history intact and hides the account from active views." : undefined}
        size="sm"
        tone={archiveTarget?.action === "archive" ? "warning" : "default"}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setArchiveConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant={archiveTarget?.action === "archive" ? "destructive" : "default"}
              disabled={
                !selectedBusinessId ||
                !archiveTarget ||
                (archiveTarget.action === "archive" && archiveConfirmText.trim().toUpperCase() !== "ARCHIVE")
              }
              onClick={async () => {
                if (!selectedBusinessId || !archiveTarget) return;

                try {
                  if (archiveTarget.action === "archive") {
                    await archiveAccount(selectedBusinessId, archiveTarget.id);
                  } else {
                    await unarchiveAccount(selectedBusinessId, archiveTarget.id);
                  }

                  qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] });
                  setArchiveConfirmOpen(false);
                  setArchiveTarget(null);
                  setArchiveConfirmText("");
                } catch (e: any) {
                  setDeleteErr(
                    uiErrorMessage(
                      e,
                      archiveTarget.action === "archive" ? "Failed to archive account." : "Failed to unarchive account."
                    )
                  );
                }
              }}
            >
              {archiveTarget?.action === "archive" ? "Archive account" : "Unarchive account"}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="text-sm text-foreground">
            {archiveTarget?.action === "archive" ? (
              <>
                Archive <span className="font-medium text-foreground">{archiveTarget?.name || "this account"}</span>? It will be hidden from active views but preserved for accounting history.
              </>
            ) : (
              <>
                Unarchive <span className="font-medium text-foreground">{archiveTarget?.name || "this account"}</span>?
              </>
            )}
          </div>

          {archiveTarget?.action === "archive" ? (
            <div className="space-y-1">
              <Label htmlFor="archive-account-confirm">Type ARCHIVE to continue</Label>
              <Input
                id="archive-account-confirm"
                value={archiveConfirmText}
                onChange={(e) => setArchiveConfirmText(e.target.value)}
                placeholder="ARCHIVE"
              />
            </div>
          ) : null}
        </div>
      </AppDialog>

      <AppDialog
        open={resetBusinessOpen}
        onClose={() => {
          if (resetBusinessBusy) return;
          setResetBusinessOpen(false);
        }}
        title="Reset business"
        description="This clears operational data but keeps the workspace and setup."
        size="sm"
        tone="warning"
      >
        <div className="space-y-4">
          <div className="rounded-md border border-bb-status-warning-border bg-bb-status-warning-bg px-3 py-2 text-xs text-bb-status-warning-fg">
            This will erase operational data for the current business but keep the workspace itself.
          </div>

          <div className="text-xs text-muted-foreground">
            Preserved: business profile, members, accounts, categories, bookkeeping preferences, invites, and role policies.
          </div>

          <div className="text-xs text-muted-foreground">
            Cleared: entries, uploads, bank transactions, matches, reconcile snapshots, closed periods, vendors, bills, payments, transfers, budgets, goals, and activity history.
          </div>

          {resetBusinessErr ? (
            <div className="rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
              {resetBusinessErr}
            </div>
          ) : null}

          <div className="space-y-1">
            <Label htmlFor="reset-business-confirm">Type RESET to continue</Label>
            <Input
              id="reset-business-confirm"
              value={resetBusinessConfirm}
              onChange={(e) => setResetBusinessConfirm(e.target.value)}
              placeholder="RESET"
              className="h-9"
              disabled={resetBusinessBusy}
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              className="h-7 px-3 text-xs"
              disabled={resetBusinessBusy}
              onClick={() => setResetBusinessOpen(false)}
            >
              Cancel
            </Button>

            <Button
              className="h-7 px-3 text-xs bg-bb-status-warning-fg text-background hover:bg-bb-status-warning-fg/90"
              disabled={resetBusinessBusy || !selectedBusinessId || resetBusinessConfirm.trim().toUpperCase() !== "RESET"}
              onClick={async () => {
                if (!selectedBusinessId) return;
                setResetBusinessBusy(true);
                setResetBusinessErr(null);
                try {
                  await resetBusiness(selectedBusinessId);
                  setResetBusinessOpen(false);
                  setResetBusinessConfirm("");
                  await Promise.all([
                    qc.invalidateQueries({ queryKey: ["business-usage", selectedBusinessId] }),
                    qc.invalidateQueries({ queryKey: ["accounts", selectedBusinessId] }),
                    qc.invalidateQueries({ queryKey: ["businesses"] }),
                  ]);
                  router.refresh();
                } catch (e: any) {
                  setResetBusinessErr(uiErrorMessage(e, "Something went wrong. Try again."));
                } finally {
                  setResetBusinessBusy(false);
                }
              }}
            >
              {resetBusinessBusy ? "Resetting…" : "Reset business"}
            </Button>
          </div>
        </div>
      </AppDialog>

      <AppDialog
        open={deleteBusinessOpen}
        onClose={() => {
          if (deleteBusinessBusy) return;
          setDeleteBusinessOpen(false);
          setDeleteBusinessErr(null);
          setDeleteBusinessConfirm("");
        }}
        title="Delete business"
        description="This permanently deletes the business and all related data."
        size="sm"
        tone="danger"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              className="h-7 px-3 text-xs"
              disabled={deleteBusinessBusy}
              onClick={() => {
                setDeleteBusinessOpen(false);
                setDeleteBusinessErr(null);
                setDeleteBusinessConfirm("");
              }}
            >
              Cancel
            </Button>

            <Button
              className="h-7 px-3 text-xs bg-bb-status-danger-fg text-background hover:bg-bb-status-danger-fg/90"
              disabled={
                deleteBusinessBusy ||
                !selectedBusinessId ||
                deleteBusinessConfirm.trim().toUpperCase() !== "DELETE"
              }
              onClick={async () => {
                if (!selectedBusinessId) return;
                setDeleteBusinessBusy(true);
                setDeleteBusinessErr(null);

                try {
                  const deletingId = selectedBusinessId;

                  await deleteBusiness(deletingId, deleteBusinessConfirm);

                  await qc.invalidateQueries({ queryKey: ["businesses"] });

                  const refreshed: any = await businessesQ.refetch();
                  const list = refreshed?.data ?? businessesQ.data ?? [];
                  const nextId = list.find((b: any) => b.id !== deletingId)?.id ?? null;

                  setDeleteBusinessOpen(false);
                  setDeleteBusinessConfirm("");

                  if (nextId) router.replace(`/settings?businessId=${nextId}`);
                  else router.replace("/create-business");
                } catch (e: any) {
                  setDeleteBusinessErr(uiErrorMessage(e, "Something went wrong. Try again."));
                } finally {
                  setDeleteBusinessBusy(false);
                }
              }}
            >
              {deleteBusinessBusy ? "Deleting…" : "Delete business"}
            </Button>
          </div>
        }
      >
        <div className="text-sm text-foreground">
          <div className="font-medium text-foreground">{selectedBusiness?.name || "This business"}</div>
          <div className="mt-1 text-xs text-muted-foreground">
            This permanently deletes the business and all related data. This cannot be undone.
          </div>

          <div className="mt-3 space-y-1">
            <Label htmlFor="delete-business-confirm">Type DELETE to continue</Label>
            <Input
              id="delete-business-confirm"
              value={deleteBusinessConfirm}
              onChange={(e) => setDeleteBusinessConfirm(e.target.value)}
              placeholder="DELETE"
              className="h-9"
              disabled={deleteBusinessBusy}
            />
          </div>

          {deleteBusinessErr ? (
            <div className="mt-3 rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
              {deleteBusinessErr}
            </div>
          ) : null}
        </div>
      </AppDialog>

    </div >
  );
}
