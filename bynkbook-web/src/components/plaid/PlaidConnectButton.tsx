"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadPlaidLink } from "@/lib/plaid/loadLink";
import { isPlaidSyncPending } from "@/lib/plaidSyncMonitor";
import { Landmark } from "lucide-react";
import {
  plaidApplyOpening,
  plaidExchange,
  plaidLinkToken,
  plaidPreviewOpening,
  plaidRepairAccount,
  plaidReconnectLinkToken,
  plaidSync,
} from "@/lib/api/plaid";
import { AppDialog } from "@/components/primitives/AppDialog";
import {
  missingRequiredPlaidAccount,
  resolveTargetPlaidAccount,
  splitPlaidAccountsByExistingMapping,
  type RelatedBynkbookAccount,
} from "@/lib/plaid/accountSelection";

function TinySpinner() {
  return <span className="inline-block h-3 w-3 animate-spin rounded-full border border-bb-text-muted border-t-transparent" />;
}

/**
 * Guardrail 1: load script once, then verify window.Plaid?.create exists.
 * Guardrail 2: StrictMode-safe: create the Link handler only on click,
 * and prevent rapid multi-click from opening multiple instances.
 */

declare global {
  interface Window {
    Plaid?: {
      create: (config: any) => { open: () => void; exit: (opts?: any) => void; destroy?: () => void };
    };
  }
}

type Props = {
  businessId: string;
  accountId: string;
  businessName?: string;
  accountName?: string;

  // Existing-account Plaid connects derive the start date on the server.
  effectiveStartDate?: string; // legacy fallback only

  disabledClassName: string;
  buttonClassName: string;
  disabled?: boolean;
  mode?: "connect" | "reconnect";

  // Label override (e.g., "Switch")
  label?: string;

  onConnected: (syncResult?: any) => void;
};

type PlaidAccountMeta = {
  id: string;
  name?: string;
  mask?: string;
  type?: string;
  subtype?: string;
};

type OpeningPreview = {
  ok?: boolean;
  balanceAvailable?: boolean;
  currency?: string | null;
  effectiveStartDate?: string;
  currentBalanceCents?: string;
  sumPostedTxnsCents?: string;
  suggestedOpeningCents?: string;
  conflict?: {
    hasRealEntries?: boolean;
    hasManualOpeningNonZero?: boolean;
    hasMatchesOrClearing?: boolean;
    hasExistingBankTxns?: boolean;
    openingEntriesCount?: number;
  };
  error?: string;
  errorCode?: string;
};

type OpeningReviewState = {
  effectiveStartDate: string;
  account?: PlaidAccountMeta;
  institution?: { name?: string; institution_id?: string };
  preview?: OpeningPreview;
  previewError?: string;
  syncResult?: any;
};

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function formatCents(raw?: string | number | null) {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n)) return money.format(0);
  return money.format(n / 100);
}

function accountTypeFromPlaid(account?: PlaidAccountMeta, fallback = "CHECKING") {
  const raw = `${account?.subtype ?? ""} ${account?.type ?? ""}`.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw.includes("credit")) return "CREDIT_CARD";
  if (raw.includes("saving")) return "SAVINGS";
  if (raw.includes("checking") || raw.includes("depository")) return "CHECKING";
  return "OTHER";
}

export function PlaidConnectButton(props: Props) {
  return <ScopedPlaidConnectButton key={`${props.businessId}:${props.accountId}:${props.mode ?? "connect"}`} {...props} />;
}

function ScopedPlaidConnectButton(props: Props) {
  const {
    businessId,
    accountId,
    businessName,
    accountName,
    effectiveStartDate,
    disabledClassName,
    buttonClassName,
    disabled,
    mode = "connect",
    onConnected: onConnectedProp,
  } = props;

  const activeRef = useRef(false);
  const syncController = useRef<AbortController | null>(null);
  const onConnected = useCallback((result?: any) => {
    if (activeRef.current) onConnectedProp(result);
  }, [onConnectedProp]);
  useEffect(() => {
    activeRef.current = true;
    syncController.current = new AbortController();
    return () => {
      activeRef.current = false;
      syncController.current?.abort();
      try { handlerRef.current?.exit(); handlerRef.current?.destroy?.(); } catch {}
    };
  }, []);

  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Step 1: explicit per-launch confirmation gate
  const [confirmed, setConfirmed] = useState(false);
  const [openConfirm, setOpenConfirm] = useState(false);
  const [preparedLinkContext, setPreparedLinkContext] = useState<any>(null);
  const [selectedConnectionSourceId, setSelectedConnectionSourceId] = useState<string>("new");

  // Local mapping fallback only. Plaid owns account selection and consent; this
  // dialog opens only when the returned accounts cannot be mapped safely.
  const [openSelect, setOpenSelect] = useState(false);
  const [pendingPublicToken, setPendingPublicToken] = useState<string | null>(null);
  const [pendingInstitution, setPendingInstitution] = useState<any>(null);
  const [pendingAccounts, setPendingAccounts] = useState<PlaidAccountMeta[]>([]);
  const [selectedPlaidAccountId, setSelectedPlaidAccountId] = useState<string>("");
  const [selectedAdditionalPlaidAccountIds, setSelectedAdditionalPlaidAccountIds] = useState<string[]>([]);
  const [pendingReconnectRepair, setPendingReconnectRepair] = useState(false);
  const [pendingRepairSourceAccountId, setPendingRepairSourceAccountId] = useState<string | null>(null);
  const [pendingRelatedBynkbookAccounts, setPendingRelatedBynkbookAccounts] = useState<RelatedBynkbookAccount[]>([]);

  // Initial sync progress
  const [openSyncing, setOpenSyncing] = useState(false);
  const [syncInfo, setSyncInfo] = useState<{ newCount: number; pendingCount: number } | null>(null);
  const [syncErrorMsg, setSyncErrorMsg] = useState<string | null>(null);

  // Existing-ledger accounting decision after a successful Plaid connection.
  const [openOpeningReview, setOpenOpeningReview] = useState(false);
  const [openingReview, setOpeningReview] = useState<OpeningReviewState | null>(null);
  const [openingBusy, setOpeningBusy] = useState(false);

  // Guard to prevent double-open on rapid clicks
  const openingRef = useRef(false);

  // Hold current link handler so we can exit/cleanup safely
  const handlerRef = useRef<ReturnType<NonNullable<typeof window.Plaid>["create"]> | null>(null);

  const resetPendingSelection = useCallback(() => {
    setPendingPublicToken(null);
    setPendingInstitution(null);
    setPendingAccounts([]);
    setSelectedPlaidAccountId("");
    setSelectedAdditionalPlaidAccountIds([]);
    setPendingReconnectRepair(false);
    setPendingRepairSourceAccountId(null);
    setPendingRelatedBynkbookAccounts([]);
  }, []);

  useEffect(() => {
    // This component can stay mounted while Reconcile changes business/account.
    // Never carry a warning, token, modal, or Link handler into the next scope.
    try {
      handlerRef.current?.exit?.();
      handlerRef.current?.destroy?.();
    } catch {}
    handlerRef.current = null;
    openingRef.current = false;
    setBusy(false);
    setConnecting(false);
    setErrorMsg(null);
    setConfirmed(false);
    setOpenConfirm(false);
    setPreparedLinkContext(null);
    setSelectedConnectionSourceId("new");
    setOpenSelect(false);
    resetPendingSelection();
    setOpenSyncing(false);
    setSyncInfo(null);
    setSyncErrorMsg(null);
    setOpenOpeningReview(false);
    setOpeningReview(null);
    setOpeningBusy(false);
  }, [accountId, businessId, mode, resetPendingSelection]);

  const runInitialSync = useCallback(async (options?: { afterReconnect?: boolean }) => {
    if (!activeRef.current) return { cancelled: true };
    setOpenSyncing(true);
    setSyncInfo(null);
    setSyncErrorMsg(null);

    try {
      const syncResult: any = await plaidSync(businessId, accountId, { afterReconnect: options?.afterReconnect === true, signal: syncController.current?.signal });
      if (!activeRef.current) return { cancelled: true };
      setSyncInfo({
        newCount: Number(syncResult?.newCount ?? 0),
        pendingCount: Number(syncResult?.pendingCount ?? 0),
      });
      if (isPlaidSyncPending(syncResult)) {
        setSyncErrorMsg(syncResult?.message ?? "Bank reconnected. Transactions will sync shortly.");
      }
      return syncResult;
    } catch (e: any) {
      const message = e?.message ?? "Initial transaction sync failed";
      setSyncErrorMsg(message);
      setErrorMsg(`Plaid connected, but initial transaction sync failed: ${message}`);
      return { ok: false, syncFailed: true, error: message };
    } finally {
      setOpenSyncing(false);
    }
  }, [accountId, businessId]);

  const completeExistingAccountConnect = useCallback(async (
    publicToken: string,
    plaidAccountId: string,
    account?: PlaidAccountMeta,
    institution?: any,
    additionalAccounts?: PlaidAccountMeta[]
  ) => {
    setBusy(true);
    setErrorMsg(null);

    try {
      const res = await plaidExchange(businessId, accountId, {
        public_token: publicToken,
        plaidAccountId,
        institution: institution ?? pendingInstitution ?? undefined,
        mask: account?.mask ?? undefined,
        additionalAccounts: (additionalAccounts ?? []).map((extra) => ({
          plaidAccountId: extra.id,
          name: extra.name ?? (institution?.name ? `${institution.name} Account` : "Bank Account"),
          type: accountTypeFromPlaid(extra),
          subtype: extra.subtype,
          mask: extra.mask,
          effectiveStartDate,
        })),
      });

      if (!activeRef.current) return;
      if (!res?.ok) throw new Error(res?.error ?? "Exchange failed");

      setOpenSelect(false);
      resetPendingSelection();

      const syncRes = await runInitialSync();
      if (!activeRef.current) return;
      const connectedSiblingAccounts = [
        ...(Array.isArray(res?.repairedExistingAccounts) ? res.repairedExistingAccounts : []),
        ...(Array.isArray(res?.additionalAccounts) ? res.additionalAccounts : []),
      ];
      for (const connectedSibling of connectedSiblingAccounts) {
        if (!activeRef.current) return;
        if (!connectedSibling?.accountId) continue;
        try {
          await plaidSync(businessId, String(connectedSibling.accountId), { signal: syncController.current?.signal });
        } catch {
          // Additional accounts can be synced manually later; do not fail the primary connection.
        }
      }
      if (!activeRef.current) return;
      const retainedStartDate = String(res?.effectiveStartDate ?? effectiveStartDate ?? "").slice(0, 10);
      const reviewStartDate = retainedStartDate || new Date().toISOString().slice(0, 10);

      try {
        const preview: OpeningPreview = await plaidPreviewOpening(businessId, accountId, {
          effectiveStartDate: reviewStartDate,
        });
        setOpeningReview({
          effectiveStartDate: reviewStartDate,
          account,
          institution: institution ?? pendingInstitution ?? undefined,
          preview,
          syncResult: syncRes,
        });
      } catch (previewError: any) {
        setOpeningReview({
          effectiveStartDate: reviewStartDate,
          account,
          institution: institution ?? pendingInstitution ?? undefined,
          previewError: previewError?.message ?? "Opening balance preview failed",
          syncResult: syncRes,
        });
      }
      setOpenOpeningReview(true);
    } catch (e: any) {
      setErrorMsg(e?.message ?? "Plaid connection failed");
    } finally {
      setBusy(false);
    }
  }, [accountId, businessId, effectiveStartDate, pendingInstitution, resetPendingSelection, runInitialSync]);

  const completeReconnectRepair = useCallback(async (
    plaidAccountId: string,
    account?: PlaidAccountMeta,
    institution?: any,
    additionalAccounts?: PlaidAccountMeta[],
    sourceAccountId?: string | null,
  ) => {
    setBusy(true);
    setErrorMsg(null);

    try {
      const repaired = await plaidRepairAccount(businessId, accountId, {
        plaidAccountId,
        sourceAccountId: sourceAccountId ?? undefined,
        institution: institution ?? pendingInstitution ?? undefined,
        mask: account?.mask ?? undefined,
        additionalAccounts: (additionalAccounts ?? []).map((extra) => ({
          plaidAccountId: extra.id,
          name: extra.name ?? (institution?.name ? `${institution.name} Account` : "Bank Account"),
          type: accountTypeFromPlaid(extra),
          subtype: extra.subtype,
          mask: extra.mask,
          effectiveStartDate,
        })),
      });
      if (!activeRef.current) return;
      if (!repaired?.ok) throw new Error(repaired?.error ?? "Bank account repair failed");

      setOpenSelect(false);
      resetPendingSelection();

      const syncRes = await runInitialSync({ afterReconnect: true });
      if (!activeRef.current) return;
      const connectedSiblingAccounts = [
        ...(Array.isArray(repaired?.repairedExistingAccounts) ? repaired.repairedExistingAccounts : []),
        ...(Array.isArray(repaired?.additionalAccounts) ? repaired.additionalAccounts : []),
      ];
      for (const connectedSibling of connectedSiblingAccounts) {
        if (!activeRef.current) return;
        if (!connectedSibling?.accountId) continue;
        try {
          await plaidSync(businessId, String(connectedSibling.accountId), { signal: syncController.current?.signal });
        } catch {
          // The sibling remains connected and can be retried from Reconcile.
        }
      }
      onConnected(syncRes);
    } catch (e: any) {
      setErrorMsg(e?.message ?? "Plaid reconnection failed");
    } finally {
      setBusy(false);
    }
  }, [accountId, businessId, effectiveStartDate, onConnected, pendingInstitution, resetPendingSelection, runInitialSync]);

  const finishOpeningReview = useCallback(async (choice: "APPLY_PLAID" | "KEEP_MANUAL") => {
    const review = openingReview;
    if (!review) return;

    setOpeningBusy(true);
    setErrorMsg(null);
    try {
      const preview = review.preview;
      if (preview?.balanceAvailable) {
        await plaidApplyOpening(businessId, accountId, {
          choice,
          effectiveStartDate: review.effectiveStartDate,
          suggestedOpeningCents: preview.suggestedOpeningCents ?? "0",
        });
      }

      setOpenOpeningReview(false);
      setOpeningReview(null);
      onConnected(review.syncResult);
    } catch (e: any) {
      setErrorMsg(e?.message ?? "Opening balance setup failed");
    } finally {
      setOpeningBusy(false);
    }
  }, [accountId, businessId, onConnected, openingReview]);

  const launchPlaid = useCallback(async () => {
    if (disabled) return;
    if (busy) return;
    if (openingRef.current) return;

    openingRef.current = true;
    setBusy(true);
    setConnecting(true);
    setErrorMsg(null);

    let opened = false;
    try {
      // 1) Get link token from backend
      const lt = preparedLinkContext?.link_token
        ? preparedLinkContext
        : mode === "reconnect"
          ? await plaidReconnectLinkToken(businessId, accountId)
          : await plaidLinkToken(
            businessId,
            accountId,
            selectedConnectionSourceId !== "new"
              ? { sourceAccountId: selectedConnectionSourceId }
              : undefined,
          );
      setPreparedLinkContext(null);
      if (!activeRef.current) return;
      if (mode === "connect" && lt?.attachToExistingItem && lt?.authorizedTarget?.id) {
        // Confirm the already-shared account locally without reopening bank consent.
        setPendingPublicToken(null);
        setPendingInstitution({ name: lt.institutionName });
        setPendingAccounts([lt.authorizedTarget]);
        setSelectedPlaidAccountId(lt.authorizedTarget.id);
        setSelectedAdditionalPlaidAccountIds([]);
        setPendingReconnectRepair(true);
        setPendingRepairSourceAccountId(lt.repairSourceAccountId);
        setPendingRelatedBynkbookAccounts(lt.relatedInstitutionAccounts ?? []);
        setOpenSelect(true);
        return;
      }
      const linkToken = lt?.link_token;
      if (!linkToken) throw new Error("Failed to create link token");

      // 2) Load Plaid script (once)
      await loadPlaidLink();
      if (!activeRef.current) return;

      // 3) Verify Plaid exists
      if (!window.Plaid?.create) {
        setErrorMsg("Plaid failed to load, please retry");
        return;
      }

      // 4) Create handler only on click (StrictMode-safe)
      //    Destroy any previous handler instance
      try {
        handlerRef.current?.destroy?.();
      } catch {}
      handlerRef.current = null;

      const handler = window.Plaid.create({
        token: linkToken,
        onSuccess: async (public_token: string, metadata: any) => {
          if (!activeRef.current) return;
          try {
            const accountsRaw = Array.isArray(metadata?.accounts) ? metadata.accounts : [];
            const accounts: PlaidAccountMeta[] = accountsRaw
              .map((a: any) => ({
                id: String(a?.id ?? ""),
                name: a?.name ? String(a.name) : undefined,
                mask: a?.mask ? String(a.mask) : undefined,
                type: a?.type ? String(a.type) : undefined,
                subtype: a?.subtype ? String(a.subtype) : undefined,
              }))
              .filter((a: any) => !!a.id);

            const institution = metadata?.institution
              ? { name: metadata.institution.name, institution_id: metadata.institution.institution_id }
              : undefined;

            if (mode === "reconnect" || lt?.mode === "update") {
              const requiredPreservedAccounts = Array.isArray(lt?.requiredPreservedAccounts)
                ? lt.requiredPreservedAccounts
                : [];
              const missingPreservedAccount = missingRequiredPlaidAccount(requiredPreservedAccounts, accounts);
              if (missingPreservedAccount) {
                const preservedName = String(missingPreservedAccount?.name ?? "the existing account");
                throw new Error(
                  `Plaid did not retain ${preservedName}. Reopen Plaid and keep the existing account selected while adding this account.`,
                );
              }

              const targetMask = String(lt?.targetPlaidMask ?? "").trim();
              const relatedBynkbookAccounts = Array.isArray(lt?.relatedInstitutionAccounts)
                ? lt.relatedInstitutionAccounts
                : [];
              const targetResolution = resolveTargetPlaidAccount({
                returnedAccounts: accounts,
                requiredAccounts: requiredPreservedAccounts,
                relatedAccounts: relatedBynkbookAccounts,
                targetBynkbookAccountId: accountId,
                targetMask,
                targetType: lt?.targetAccountType,
              });
              const targetMatches = targetMask
                ? accounts.filter((account) => String(account.mask ?? "").trim() === targetMask)
                : [];
              if (targetMask && targetMatches.length === 0 && !targetResolution.certain) {
                throw new Error(
                  `Plaid did not share ${lt?.targetAccountName ?? "this account"}. Reopen Plaid, keep the existing accounts selected, and add this account.`,
                );
              }
              const preservedPlaidAccountIds = new Set(
                requiredPreservedAccounts.map((required: any) => String(required?.plaidAccountId ?? "")),
              );
              const newlySharedAccounts = accounts.filter((account) => !preservedPlaidAccountIds.has(account.id));
              if (lt?.attachToExistingItem && !targetMask && newlySharedAccounts.length === 0) {
                throw new Error(
                  `Plaid did not add an account for ${lt?.targetAccountName ?? "this ledger"}. Keep the existing accounts selected and add the new account before continuing.`,
                );
              }
              const targetAccount = targetResolution.account ?? accounts[0];
              const targetSelectionIsCertain = targetResolution.certain;

              if (accounts.length === 1) {
                await completeReconnectRepair(
                  targetAccount.id,
                  targetAccount,
                  institution,
                  undefined,
                  lt?.repairSourceAccountId,
                );
                return;
              }

              if (accounts.length > 1) {
                // Plaid requires the user to grant consent, but once consent is
                // complete BynkBook can repair every recognized sibling ledger
                // without asking the user to map the same accounts again. Any
                // unmatched selected accounts remain unlinked unless the user
                // explicitly creates ledgers for them elsewhere.
                if (targetSelectionIsCertain) {
                  await completeReconnectRepair(
                    targetAccount.id,
                    targetAccount,
                    institution,
                    undefined,
                    lt?.repairSourceAccountId,
                  );
                  return;
                }

                setPendingPublicToken(null);
                setPendingInstitution(institution);
                setPendingAccounts(accounts);
                setSelectedPlaidAccountId("");
                // These accounts are already authorized on the shared Item.
                // Existing BynkBook siblings are reused automatically; leave
                // unmatched accounts opt-in so sequential connects do not
                // create unwanted local ledgers.
                setSelectedAdditionalPlaidAccountIds([]);
                setPendingReconnectRepair(true);
                setPendingRepairSourceAccountId(lt?.repairSourceAccountId ?? accountId);
                setPendingRelatedBynkbookAccounts(relatedBynkbookAccounts);
                setOpenSelect(true);
                return;
              }

              const syncRes = await runInitialSync({ afterReconnect: true });
              onConnected(syncRes);
              return;
            }

            if (accounts.length === 0) throw new Error("Plaid returned no accounts");

            if (accounts.length === 1) {
              await completeExistingAccountConnect(public_token, accounts[0].id, accounts[0], institution);
              return;
            }

            const targetResolution = resolveTargetPlaidAccount({
              returnedAccounts: accounts,
              requiredAccounts: [],
              relatedAccounts: [],
              targetBynkbookAccountId: accountId,
              targetMask: lt?.targetPlaidMask,
              targetType: lt?.targetAccountType,
            });
            if (targetResolution.certain && targetResolution.account?.id) {
              const targetAccount = targetResolution.account;
              const additionalAccounts = accounts.filter((account) => account.id !== targetAccount.id);
              await completeExistingAccountConnect(
                public_token,
                targetAccount.id,
                targetAccount,
                institution,
                additionalAccounts,
              );
              return;
            }

            // Plaid already collected account consent. A brand-new Item still
            // needs one local ledger mapping when several accounts were shared
            // and BynkBook has no remembered identity for the target ledger.
            setPendingPublicToken(public_token);
            setPendingInstitution(institution);
            setPendingAccounts(accounts);
            setSelectedPlaidAccountId(accounts[0]?.id ?? "");
            setSelectedAdditionalPlaidAccountIds([]);

            setOpenSelect(true);
          } catch (e: any) {
            setErrorMsg(e?.message ?? "Plaid connection failed");
          } finally {
            // Release the “opening” lock; selection dialog handles final exchange
            setBusy(false);
            openingRef.current = false;
          }
        },
        onExit: (error: { error_code?: string; display_message?: string } | null) => {
          if (!activeRef.current) return;
          if (error) {
            setErrorMsg(error.error_code === "INVALID_LINK_TOKEN"
              ? "Your bank connection session expired. Start again to open a fresh session."
              : error.display_message || "Bank connection could not finish. Try again.");
          }
          setBusy(false);
          openingRef.current = false;
        },
      });

      handlerRef.current = handler;
      handler.open();
      opened = true;
    } catch (e: any) {
      setErrorMsg(e?.message ?? "Plaid failed to load, please retry");
    } finally {
      setConnecting(false);
      // A previous handler can still exist when token creation or open fails.
      if (!opened) {
        setBusy(false);
        openingRef.current = false;
      }
    }
  }, [accountId, businessId, busy, completeExistingAccountConnect, completeReconnectRepair, disabled, mode, onConnected, preparedLinkContext, runInitialSync, selectedConnectionSourceId]);

  const pendingAccountMapping = splitPlaidAccountsByExistingMapping(
    pendingAccounts,
    pendingRelatedBynkbookAccounts,
  );
  const pendingExistingMappingByPlaidId = new Map(
    pendingAccountMapping.existing.map(({ account, mapping }) => [String(account.id), mapping]),
  );
  const pendingNewAccounts = pendingAccountMapping.unmatched;

  const requestPlaidLaunch = useCallback(async () => {
    if (disabled) return;
    if (busy) return;
    setErrorMsg(null);
    setConfirmed(false);
    setPreparedLinkContext(null);
    setSelectedConnectionSourceId("new");

    setBusy(true);
    try {
      const context = mode === "reconnect"
        ? await plaidReconnectLinkToken(businessId, accountId)
        : await plaidLinkToken(businessId, accountId, { listOptions: true });
      if (mode === "reconnect" && !context?.link_token) {
        throw new Error("Failed to prepare Plaid reconnect");
      }
      const options = Array.isArray(context?.options) ? context.options : [];
      if (mode === "connect" && options.length) {
        setSelectedConnectionSourceId(options.length === 1 ? String(options[0].sourceAccountId) : "");
      }
      setPreparedLinkContext(context);
      setOpenConfirm(true);
    } catch (error: any) {
      setErrorMsg(error?.message ?? "Unable to prepare Plaid reconnect");
    } finally {
      setBusy(false);
    }
  }, [accountId, businessId, busy, disabled, mode]);

  return (
    <div className="flex flex-col items-start">
      <button
        type="button"
        className={busy || disabled ? disabledClassName : buttonClassName}
        disabled={busy || !!disabled}
        onClick={requestPlaidLaunch}
        title={busy ? "Working…" : undefined}
      >
        <Landmark className="h-3.5 w-3.5" /> {busy ? "Opening…" : (props.label ?? "Connect bank")}
      </button>

      {errorMsg ? <div role="alert" className="mt-1 text-xs text-bb-status-danger-fg">{errorMsg}</div> : null}

      <AppDialog
        open={openConfirm}
        onClose={() => {
          setOpenConfirm(false);
          setPreparedLinkContext(null);
        }}
        title="Confirm bank connection"
        size="md"
      >
        <div className="space-y-4">
          <div className="text-xs text-bb-text leading-relaxed break-words">
            {mode === "reconnect"
              ? "This repairs the bank authorization for the selected BynkBook account."
              : "This connects a live bank via Plaid for the selected BynkBook scope."}
          </div>

          <div className="rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2 text-xs">
            <div className="flex items-start justify-between gap-3">
              <span className="text-bb-text-muted">Business</span>
              <span className="text-right font-semibold text-bb-text">{businessName || "Selected business"}</span>
            </div>
            <div className="mt-1 flex items-start justify-between gap-3">
              <span className="text-bb-text-muted">Account</span>
              <span className="text-right font-semibold text-bb-text">{accountName || "Selected account"}</span>
            </div>
          </div>

          {mode === "connect" && Array.isArray(preparedLinkContext?.options) && preparedLinkContext.options.length > 0 ? (
            <div className="rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2 text-xs">
              <div className="font-semibold text-bb-text">How should this account connect?</div>
              <div className="mt-2 space-y-2">
                {preparedLinkContext.options.map((option: any) => {
                  const sourceId = String(option.sourceAccountId);
                  return (
                    <label key={sourceId} className="flex items-start gap-2 text-bb-text">
                      <input
                        type="radio"
                        name="plaid-connection-source"
                        className="mt-0.5 h-4 w-4"
                        checked={selectedConnectionSourceId === sourceId}
                        onChange={() => setSelectedConnectionSourceId(sourceId)}
                      />
                      <span>
                        Use existing {option.institutionName ?? "bank"} login
                        {option.accountName ? ` currently connected to ${option.accountName}` : ""}
                        {option.last4 ? ` (****${option.last4})` : ""}
                      </span>
                    </label>
                  );
                })}
                <label className="flex items-start gap-2 text-bb-text">
                  <input
                    type="radio"
                    name="plaid-connection-source"
                    className="mt-0.5 h-4 w-4"
                    checked={selectedConnectionSourceId === "new"}
                    onChange={() => setSelectedConnectionSourceId("new")}
                  />
                  <span>Use a different bank login</span>
                </label>
              </div>
              <div className="mt-2 text-[11px] text-bb-text-muted">
                For another account under the same online banking login, use the existing login. Each BynkBook ledger remains separate.
              </div>
            </div>
          ) : null}

          {mode === "reconnect" ? (
            <div className="rounded-md border border-bb-status-warning-border bg-bb-status-warning-bg px-3 py-2 text-xs text-bb-status-warning-fg">
              <div className="font-bold">
                Important: keep every BynkBook-linked account checked when Plaid asks which accounts to share.
              </div>
              <div className="mt-1">
                {preparedLinkContext?.usingSharedItem
                  ? `Plaid will open the existing ${preparedLinkContext?.institutionName ?? "bank"} authorization. Add ${preparedLinkContext?.targetAccountName ?? "this account"} without unchecking the accounts already shared with BynkBook.`
                  : "In Plaid, keep every bank account already used in BynkBook selected. De-selecting an account revokes that account's feed. BynkBook will reuse matching existing accounts instead of creating duplicates."}
              </div>
              {Array.isArray(preparedLinkContext?.relatedInstitutionAccounts)
                && preparedLinkContext.relatedInstitutionAccounts.length > 0 ? (
                  <div className="mt-2">
                    <div className="font-semibold">When these accounts appear under this same bank login, leave them checked:</div>
                    <ul className="ml-5 mt-1 list-disc space-y-0.5">
                      {preparedLinkContext.relatedInstitutionAccounts.map((related: any) => (
                        <li key={String(related.accountId)}>
                          {related.name ?? "Bank account"}{related.mask ? ` (****${related.mask})` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              <div className="mt-2 font-semibold">
                BynkBook remembers these mappings and automatically reconnects every selected account it recognizes. Each ledger remains separate.
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-primary/20 bg-primary/10 px-3 py-2 text-xs text-primary">
              {selectedConnectionSourceId !== "new" ? (
                <div>
                  <div className="font-bold">Important: keep every existing BynkBook-linked account selected in Plaid.</div>
                  <div className="mt-1">
                    Plaid will add this account to the existing authorization. BynkBook will automatically preserve and reconnect recognized accounts; it will not create a ledger for a new unmatched account without your approval.
                  </div>
                </div>
              ) : (
                <div>
                  <div className="font-bold">Plaid controls which bank accounts you share.</div>
                  <div className="mt-1">
                    BynkBook uses read-only access and never stores your bank password. Recognized accounts stay mapped to their existing ledgers.
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="text-xs text-bb-text">
            Before continuing:
            <ul className="list-disc ml-5 mt-1 text-bb-text-muted">
              <li>
                {mode === "reconnect"
                  ? "This will repair the shared bank authorization."
                  : selectedConnectionSourceId !== "new"
                    ? "This will add the current ledger to the existing shared bank authorization."
                    : "This will connect a separate BynkBook ledger for every bank account you select in Plaid."}
              </li>
              {mode === "reconnect" || selectedConnectionSourceId !== "new" ? (
                <li><strong>Keep all existing BynkBook bank accounts selected inside Plaid.</strong></li>
              ) : null}
              <li>This does not delete existing entries.</li>
              <li>This may import bank transactions after connection.</li>
            </ul>
          </div>

          <label className="flex items-start gap-2 text-xs text-bb-text min-w-0">
            <input
              type="checkbox"
              className="h-4 w-4 mt-0.5 shrink-0"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span className={`min-w-0 break-words ${mode === "reconnect" || selectedConnectionSourceId !== "new" ? "font-semibold" : ""}`}>
              {mode === "reconnect"
                ? "I understand I must keep all existing BynkBook bank accounts selected in Plaid."
                : selectedConnectionSourceId !== "new"
                  ? "I understand I must keep all existing BynkBook bank accounts selected while adding this account in Plaid."
                  : "I understand that if I select multiple bank accounts in Plaid, BynkBook will connect each one to a separate ledger."}
            </span>
          </label>

          <div className="flex items-center justify-between border-t border-bb-border pt-3">
            <button
              type="button"
              className="h-8 px-3 text-xs rounded-md border border-bb-border bg-bb-surface-card hover:bg-bb-surface-soft"
              onClick={() => {
                setOpenConfirm(false);
                setPreparedLinkContext(null);
              }}
            >
              Cancel
            </button>

            <button
              type="button"
              className="h-8 px-3 text-xs rounded-md border border-primary/20 bg-primary/10 text-primary hover:bg-primary/15 disabled:opacity-50 inline-flex items-center gap-2"
              disabled={!confirmed || busy || connecting || (mode === "connect" && !selectedConnectionSourceId)}
              onClick={async () => {
                setOpenConfirm(false);
                await launchPlaid();
              }}
            >
              {connecting ? (
                <>
                  <TinySpinner /> Connecting…
                </>
              ) : (
                mode === "reconnect" ? "Continue to reconnect" : "Continue"
              )}
            </button>
          </div>
        </div>
      </AppDialog>

      {/* Local ledger mapping fallback after Plaid has completed account consent. */}
      <AppDialog
        open={openSelect}
        onClose={() => {
          setOpenSelect(false);
          resetPendingSelection();
        }}
        title={pendingReconnectRepair ? "Repair bank account mapping" : "Confirm ledger mapping"}
        size="md"
      >
        <div className="space-y-4">
          <div className="text-xs text-bb-text-muted">
            {pendingReconnectRepair
              ? "Confirm which shared bank account belongs to this ledger."
              : "Plaid consent is complete. Confirm which returned bank account belongs to this existing BynkBook ledger."}
          </div>

          <div className="space-y-2">
            {pendingAccounts.map((a) => {
              const label = `${a.name ?? "Account"}${a.mask ? ` • ****${a.mask}` : ""}${a.subtype ? ` • ${a.subtype}` : a.type ? ` • ${a.type}` : ""}`;
              const existingMapping = pendingExistingMappingByPlaidId.get(a.id);
              return (
                <label key={a.id} className="flex items-center gap-2 rounded-md border border-bb-border bg-bb-surface-card px-3 py-2 text-xs text-bb-text">
                  <input
                    type="radio"
                    name="plaid-account"
                    className="h-4 w-4"
                    checked={selectedPlaidAccountId === a.id}
                    onChange={() => {
                      setSelectedPlaidAccountId(a.id);
                      if (pendingReconnectRepair) {
                        setSelectedAdditionalPlaidAccountIds((cur) => cur.filter((id) => id !== a.id));
                      } else {
                        setSelectedAdditionalPlaidAccountIds((cur) => cur.filter((id) => id !== a.id));
                      }
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{label}</span>
                    {existingMapping ? (
                      <span className="mt-0.5 block text-[11px] font-semibold text-bb-status-success-fg">
                        Existing BynkBook ledger: {existingMapping.name ?? "linked account"} — reconnects automatically
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>

          {pendingNewAccounts.some((a) => a.id !== selectedPlaidAccountId) ? (
            <div className="rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2">
              <div className="text-xs font-semibold text-bb-text">
                {pendingReconnectRepair ? "New unmatched accounts" : "Other consented accounts"}
              </div>
              <div className="mt-1 text-[11px] text-bb-text-muted">
                {pendingReconnectRepair
                  ? "Existing BynkBook accounts reconnect automatically. Select an account here only if you also want BynkBook to create a new ledger for this previously unlinked account."
                  : "Optional: create separate BynkBook accounts for other bank accounts from this same Plaid connection."}
              </div>
              <div className="mt-2 space-y-2">
                {pendingNewAccounts
                  .filter((a) => a.id !== selectedPlaidAccountId)
                  .map((a) => {
                    const label = `${a.name ?? "Account"}${a.mask ? ` • ****${a.mask}` : ""}${a.subtype ? ` • ${a.subtype}` : a.type ? ` • ${a.type}` : ""}`;
                    const checked = selectedAdditionalPlaidAccountIds.includes(a.id);
                    return (
                      <label key={a.id} className="flex items-center gap-2 text-xs text-bb-text">
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedAdditionalPlaidAccountIds((cur) =>
                              e.target.checked ? [...cur, a.id] : cur.filter((id) => id !== a.id),
                            );
                          }}
                        />
                        <span className="min-w-0 truncate">{label}</span>
                      </label>
                    );
                  })}
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between border-t border-bb-border pt-3">
            <button
              type="button"
              className="h-8 px-3 text-xs rounded-md border border-bb-border bg-bb-surface-card hover:bg-bb-surface-soft"
              onClick={() => setOpenSelect(false)}
              disabled={busy}
            >
              Back
            </button>

            <button
              type="button"
              className="h-8 px-3 text-xs rounded-md border border-primary/20 bg-primary/10 text-primary hover:bg-primary/15 disabled:opacity-50"
              disabled={busy || (!pendingReconnectRepair && !pendingPublicToken) || !selectedPlaidAccountId}
              onClick={async () => {
                if (!selectedPlaidAccountId) return;

                const selected = pendingAccounts.find((x) => x.id === selectedPlaidAccountId);
                if (pendingReconnectRepair) {
                  const additional = pendingNewAccounts.filter(
                    (x) => x.id !== selectedPlaidAccountId && selectedAdditionalPlaidAccountIds.includes(x.id),
                  );
                  await completeReconnectRepair(
                    selectedPlaidAccountId,
                    selected,
                    pendingInstitution,
                    additional,
                    pendingRepairSourceAccountId,
                  );
                  return;
                }
                if (!pendingPublicToken) return;
                const additional = pendingAccounts.filter(
                  (x) => x.id !== selectedPlaidAccountId && selectedAdditionalPlaidAccountIds.includes(x.id),
                );
                await completeExistingAccountConnect(pendingPublicToken, selectedPlaidAccountId, selected, pendingInstitution, additional);
              }}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        </div>
      </AppDialog>

      <AppDialog
        open={openSyncing}
        onClose={() => {}}
        title="Initial sync"
        size="sm"
      >
        <div className="space-y-3">
          <div className="text-xs text-bb-text flex items-center gap-2">
            <TinySpinner /> Syncing transactions…
          </div>

          <div className="mt-2 text-[11px] text-bb-text-muted">
            This may take a moment on first connection.
          </div>

          {syncInfo ? (
            <div className="mt-3 rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2 text-xs">
              <div className="flex justify-between">
                <span className="text-bb-text-muted">New</span>
                <span className="font-semibold text-bb-text">{syncInfo.newCount}</span>
              </div>
              <div className="flex justify-between mt-1">
                <span className="text-bb-text-muted">Pending</span>
                <span className="font-semibold text-bb-text">{syncInfo.pendingCount}</span>
              </div>
            </div>
          ) : null}

          {syncErrorMsg ? (
            <div className="mt-3 rounded-md border border-bb-status-danger-border bg-bb-status-danger-bg px-3 py-2 text-xs text-bb-status-danger-fg">
              Initial transaction sync failed: {syncErrorMsg}
            </div>
          ) : null}
        </div>
      </AppDialog>

      <AppDialog
        open={openOpeningReview}
        onClose={() => {
          if (!openingBusy) void finishOpeningReview("KEEP_MANUAL");
        }}
        title="Review opening balance"
        size="md"
      >
        <div className="space-y-4">
          {openingReview ? (
            <>
              <div className="rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2 text-xs">
                <div className="flex items-start justify-between gap-3">
                  <span className="text-bb-text-muted">Institution</span>
                  <span className="text-right font-semibold text-bb-text">
                    {openingReview.institution?.name ?? "Connected bank"}
                  </span>
                </div>
                <div className="mt-1 flex items-start justify-between gap-3">
                  <span className="text-bb-text-muted">Bank account</span>
                  <span className="text-right font-semibold text-bb-text">
                    {openingReview.account?.name ?? "Selected account"}
                    {openingReview.account?.mask ? ` • ****${openingReview.account.mask}` : ""}
                  </span>
                </div>
                <div className="mt-1 flex items-start justify-between gap-3">
                  <span className="text-bb-text-muted">Ledger starts</span>
                  <span className="text-right font-semibold text-bb-text">{openingReview.effectiveStartDate}</span>
                </div>
              </div>

              {openingReview.preview?.balanceAvailable ? (
                <>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="rounded-md border border-bb-border bg-bb-surface-card px-3 py-2">
                      <div className="text-[11px] text-bb-text-muted">Bank balance now</div>
                      <div className="mt-1 text-sm font-semibold text-bb-text">
                        {formatCents(openingReview.preview.currentBalanceCents)}
                      </div>
                    </div>
                    <div className="rounded-md border border-bb-border bg-bb-surface-card px-3 py-2">
                      <div className="text-[11px] text-bb-text-muted">Synced activity</div>
                      <div className="mt-1 text-sm font-semibold text-bb-text">
                        {formatCents(openingReview.preview.sumPostedTxnsCents)}
                      </div>
                    </div>
                    <div className="rounded-md border border-primary/20 bg-primary/10 px-3 py-2">
                      <div className="text-[11px] text-primary">Suggested opening</div>
                      <div className="mt-1 text-sm font-semibold text-primary">
                        {formatCents(openingReview.preview.suggestedOpeningCents)}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-md border border-bb-border bg-bb-surface-soft px-3 py-2 text-xs text-bb-text-muted">
                    Plaid can estimate the opening balance as current bank balance minus posted bank activity retained in BynkBook.
                    For an existing ledger, keeping the current opening is safest unless the current ledger opening is missing or wrong.
                  </div>

                  {openingReview.preview.conflict?.hasRealEntries ||
                  openingReview.preview.conflict?.hasManualOpeningNonZero ||
                  openingReview.preview.conflict?.hasMatchesOrClearing ? (
                    <div className="rounded-md border border-bb-status-warning-border bg-bb-status-warning-bg px-3 py-2 text-xs text-bb-status-warning-fg">
                      This account already has ledger activity. Applying the Plaid estimate will create or update the opening balance entry;
                      keep the current ledger opening if the books were already reconciled.
                    </div>
                  ) : (
                    <div className="rounded-md border border-primary/20 bg-primary/10 px-3 py-2 text-xs text-primary">
                      No conflicting ledger activity was found. Applying the Plaid estimate can add the opening balance entry for this connected account.
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-md border border-bb-status-warning-border bg-bb-status-warning-bg px-3 py-2 text-xs text-bb-status-warning-fg">
                  {openingReview.previewError ||
                    openingReview.preview?.error ||
                    "Plaid did not provide a usable balance, so BynkBook will keep the current ledger opening."}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-bb-border pt-3">
                <button
                  type="button"
                  className="h-8 px-3 text-xs rounded-md border border-bb-border bg-bb-surface-card hover:bg-bb-surface-soft disabled:opacity-50"
                  onClick={() => finishOpeningReview("KEEP_MANUAL")}
                  disabled={openingBusy}
                >
                  {openingBusy ? "Saving…" : "Keep current opening"}
                </button>

                <button
                  type="button"
                  className="h-8 px-3 text-xs rounded-md border border-primary/20 bg-primary/10 text-primary hover:bg-primary/15 disabled:opacity-50"
                  onClick={() => finishOpeningReview("APPLY_PLAID")}
                  disabled={openingBusy || !openingReview.preview?.balanceAvailable}
                >
                  {openingReview.preview?.conflict?.openingEntriesCount ? "Update opening entry" : "Add opening entry"}
                </button>
              </div>
            </>
          ) : null}
        </div>
      </AppDialog>
    </div>
  );
}
