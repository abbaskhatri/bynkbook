import { logActivity } from "./activityLog";

export type AuthzMode = "OFF" | "SOFT" | "ENFORCE" | "ENFORCE_ONLY";
export type RequiredLevel = "VIEW" | "FULL";
export type PolicyValue = "NONE" | "VIEW" | "FULL";

const MODES = new Set<AuthzMode>(["OFF", "SOFT", "ENFORCE", "ENFORCE_ONLY"]);
const LEVELS = new Set<RequiredLevel>(["VIEW", "FULL"]);
const POLICY_VALUES = new Set<PolicyValue>(["NONE", "VIEW", "FULL"]);

// Phase 7.2 lock: authorizeWrite() is called only AFTER allowlist passes.
// Therefore allowlist is always logged as PASS and is NOT evaluated inside authorizeWrite().

/**
 * Default policies live in code (Option 1).
 * Keys correspond to stored policy_json keys.
 */
const DEFAULTS: Record<string, Record<string, PolicyValue>> = {
  OWNER: {
    dashboard: "FULL",
    ledger: "FULL",
    reconcile: "FULL",
    issues: "FULL",
    vendors: "FULL",
    invoices: "FULL",
    reports: "FULL",
    settings: "FULL",
    bank_connections: "FULL",
    team_management: "FULL",
    billing: "FULL",
    ai_automation: "FULL",
    snapshots: "FULL",
    exports: "FULL",
    roles_policy: "FULL",
  },
  ADMIN: {
    dashboard: "FULL",
    ledger: "FULL",
    reconcile: "FULL",
    issues: "FULL",
    vendors: "FULL",
    invoices: "VIEW",
    reports: "VIEW",
    settings: "FULL",
    bank_connections: "FULL",
    team_management: "FULL",
    billing: "FULL",
    ai_automation: "VIEW",
    snapshots: "FULL",
    exports: "FULL",
    roles_policy: "VIEW",
  },
  BOOKKEEPER: {
    dashboard: "VIEW",
    ledger: "FULL",
    reconcile: "FULL",
    issues: "FULL",
    vendors: "VIEW",
    invoices: "VIEW",
    reports: "VIEW",
    settings: "VIEW",
    bank_connections: "FULL",
    team_management: "NONE",
    billing: "NONE",
    ai_automation: "VIEW",
    snapshots: "FULL",
    exports: "FULL",
    roles_policy: "NONE",
  },
  ACCOUNTANT: {
    dashboard: "VIEW",
    ledger: "VIEW",
    reconcile: "FULL",
    issues: "FULL",
    vendors: "VIEW",
    invoices: "VIEW",
    reports: "FULL",
    settings: "VIEW",
    bank_connections: "FULL",
    team_management: "NONE",
    billing: "NONE",
    ai_automation: "VIEW",
    snapshots: "FULL",
    exports: "FULL",
    roles_policy: "NONE",
  },
  MEMBER: {
    dashboard: "VIEW",
    ledger: "VIEW",
    reconcile: "VIEW",
    issues: "VIEW",
    vendors: "NONE",
    invoices: "NONE",
    reports: "VIEW",
    settings: "NONE",
    bank_connections: "NONE",
    team_management: "NONE",
    billing: "NONE",
    ai_automation: "NONE",
    snapshots: "VIEW",
    exports: "NONE",
    roles_policy: "NONE",
  },
};

export const ROLE_POLICY_ROLES = Object.freeze(Object.keys(DEFAULTS));
export const ROLE_POLICY_KEYS = Object.freeze(Object.keys(DEFAULTS.OWNER));
const ROLE_POLICY_KEY_SET = new Set<string>(ROLE_POLICY_KEYS);

export function defaultRolePolicyFor(role: string): Record<string, PolicyValue> {
  const R = String(role ?? "").toUpperCase();
  return { ...(DEFAULTS[R] ?? DEFAULTS["MEMBER"]) };
}

/**
 * Map actionKey -> policy key (not endpoint-based).
 * Handlers provide actionKey + requiredLevel explicitly.
 */
export const ACTION_POLICY_KEY: Record<string, string> = {
  // Team
  "team.invite.create": "team_management",
  "team.invite.revoke": "team_management",
  "team.invite.accept": "team_management",
  "team.member.role_change": "team_management",
  "team.member.remove": "team_management",

  // Role policies
  "roles.policy.update": "roles_policy",

  // Reconcile
  "ledger.transfer.write": "ledger",
  "ledger.entry.update": "ledger",
  "ledger.entry.create": "ledger",
  "ledger.entry.delete": "ledger",
  "ledger.entry.restore": "ledger",
  "checks.write": "ledger",
  "ledger.entry.hardDelete": "ledger",
  "ledger.categories.write": "ledger",
  "ledger.closedPeriods.write": "ledger",
  "ledger.categoryMigration.write": "ledger",
  "uploads.write": "ledger",
  "budgets.write": "ledger",
  "goals.write": "ledger",
  "bookkeeping.preferences.write": "settings",
  "business.settings.write": "settings",
  "issues.resolve": "issues",
  "bank_connections.manage": "bank_connections",
  "bank_connections.sync": "bank_connections",
  "vendors.write": "vendors",
  "ap.bills.write": "invoices",
  "ap.payments.write": "invoices",
  "reconcile.match.create": "reconcile",
  "reconcile.match.batch": "reconcile",
  "reconcile.match.void": "reconcile",
  "reconcile.entry.create": "reconcile",
  "reconcile.entry.create.batch": "reconcile",
  "reconcile.bank.cleanupPlaidOverlap": "reconcile",
  "reconcile.matchGroup.create": "reconcile",
  "reconcile.matchGroup.batchCreate": "reconcile",
  "reconcile.matchGroup.void": "reconcile",
  "reconcile.matchGroup.revertGenerated": "reconcile",
  "reconcile.adjustment.mark": "reconcile",
  "reconcile.adjustment.unmark": "reconcile",

  // Snapshots
  "snapshots.create": "snapshots",
  "snapshots.export.download": "exports",

  // AI/category automation
  "category.review.bulk.apply": "ai_automation",
};

export const ACTION_WAVE: Record<string, number> = {
  // Wave 1: business admin writes (team + role policies)
  "team.invite.create": 1,
  "team.invite.revoke": 1,
  "team.invite.accept": 1,
  "team.member.role_change": 1,
  "team.member.remove": 1,
  "roles.policy.update": 1,

  // Wave 2: core financial writes (ledger + reconcile)
  "ledger.transfer.write": 2,
  "ledger.entry.update": 2,
  "ledger.entry.create": 2,
  "ledger.entry.delete": 2,
  "ledger.entry.restore": 2,
  "checks.write": 2,
  "ledger.entry.hardDelete": 2,
  "ledger.categories.write": 2,
  "ledger.closedPeriods.write": 2,
  "ledger.categoryMigration.write": 2,
  "uploads.write": 2,
  "budgets.write": 2,
  "goals.write": 2,
  "bookkeeping.preferences.write": 2,
  "business.settings.write": 2,
  "issues.resolve": 2,
  "bank_connections.manage": 2,
  "bank_connections.sync": 2,
  "vendors.write": 2,
  "ap.bills.write": 2,
  "ap.payments.write": 2,
  "reconcile.match.create": 2,
  "reconcile.match.batch": 2,
  "reconcile.match.void": 2,
  "reconcile.entry.create": 2,
  "reconcile.entry.create.batch": 2,
  "reconcile.bank.cleanupPlaidOverlap": 2,
  "reconcile.matchGroup.create": 2,
  "reconcile.matchGroup.batchCreate": 2,
  "reconcile.matchGroup.void": 2,
  "reconcile.matchGroup.revertGenerated": 2,
  "reconcile.adjustment.mark": 2,
  "reconcile.adjustment.unmark": 2,

  // Wave 3: snapshots/exports
  "snapshots.create": 3,
  "snapshots.export.download": 3,

  // Wave 4: AI/category automation writes
  "category.review.bulk.apply": 4,
};

function normalizeMode(m: any): AuthzMode {
  const v = String(m ?? "").trim().toUpperCase() as AuthzMode;
  return MODES.has(v) ? v : "ENFORCE";
}

function normalizeLevel(v: any): RequiredLevel {
  const s = String(v ?? "").trim().toUpperCase() as RequiredLevel;
  return LEVELS.has(s) ? s : "FULL";
}

function normalizePolicyValue(v: any): PolicyValue {
  const s = String(v ?? "").trim().toUpperCase() as PolicyValue;
  return POLICY_VALUES.has(s) ? s : "NONE";
}

function policyAllows(policyValue: PolicyValue, required: RequiredLevel): boolean {
  if (required === "VIEW") return policyValue === "VIEW" || policyValue === "FULL";
  return policyValue === "FULL";
}

async function getPolicyForRole(prisma: any, businessId: string, role: string): Promise<Record<string, PolicyValue>> {
  const R = String(role ?? "").toUpperCase();
  const fallback = defaultRolePolicyFor(R);

  if (typeof prisma.businessRolePolicy?.findFirst !== "function") return fallback;

  const row = await prisma.businessRolePolicy.findFirst({
    where: { business_id: businessId, role: R },
    select: { policy_json: true },
  });

  if (!row?.policy_json || typeof row.policy_json !== "object") return fallback;

  const obj = row.policy_json as Record<string, any>;
  const merged: Record<string, PolicyValue> = { ...fallback };
  for (const [k, v] of Object.entries(obj)) {
    if (!ROLE_POLICY_KEY_SET.has(k)) continue;
    merged[k] = normalizePolicyValue(v);
  }
  return merged;
}

export function actionWave(actionKey: string): number {
  return ACTION_WAVE[actionKey] ?? 0;
}

async function getBusinessAuthz(prisma: any, businessId: string): Promise<{ mode: AuthzMode; wave: number }> {
  // Optional emergency override: AUTHZ_FORCE_MODE=OFF|SOFT only
  const forced = process.env.AUTHZ_FORCE_MODE?.trim();
  if (forced) {
    const fm = normalizeMode(forced);
    if (fm === "OFF" || fm === "SOFT") return { mode: fm, wave: 0 };
  }

  if (typeof prisma.business?.findFirst !== "function") {
    // Tests and isolated utility callers may provide a partial Prisma mock. Keep
    // that compatibility without weakening real businesses, which always have
    // an authz row.
    return { mode: "OFF", wave: 0 };
  }

  const row = await prisma.business.findFirst({
    where: { id: businessId },
    select: { authz_mode: true, authz_enforce_wave: true },
  });

  return {
    mode: normalizeMode(row?.authz_mode),
    wave: Number(row?.authz_enforce_wave ?? 0) || 0,
  };
}

/**
 * Phase 7.2: authorizeWrite()
 * - MUST be called only after allowlist passes (so allowlist is logged as PASS).
 * - Uses explicit actionKey + requiredLevel passed by handler (no endpoint mapping for decision).
 * - team.invite.accept is excluded from policy blocking (still logged).
 */
export async function authorizeWrite(prisma: any, args: {
  businessId: string;
  scopeAccountId?: string | null;
  actorUserId: string;
  actorRole: string;
  actionKey: string;
  requiredLevel: RequiredLevel;
  endpointForLog: string; // log-only
}) {
  const { mode, wave } = await getBusinessAuthz(prisma, args.businessId);

  const required = normalizeLevel(args.requiredLevel);
  const policyKey = ACTION_POLICY_KEY[args.actionKey] ?? null;
  const policy = await getPolicyForRole(prisma, args.businessId, args.actorRole);
  const policyValue = normalizePolicyValue(policyKey ? policy[policyKey] : "NONE");
  const wouldAllow = policyAllows(policyValue, required);

  // Always log allowlist PASS because callers invoke only after allowlist passes.
  const allowlist = "PASS";

  // Exclusion: never policy-block invite accept (onboarding safety)
  const excludedFromEnforce = args.actionKey === "team.invite.accept";

  // Determine if enforcement applies at current wave
  const akWave = actionWave(args.actionKey);
  // ENFORCE_ONLY is a legacy value that previously bypassed policy checks.
  // Treat it as all-waves enforcement so no stored mode silently disables
  // authorization. ENFORCE continues to honor the explicit rollout wave.
  const enforced =
    !excludedFromEnforce &&
    akWave > 0 &&
    (mode === "ENFORCE_ONLY" || (mode === "ENFORCE" && wave >= akWave));

  if (mode === "SOFT") {
    await logActivity(prisma, {
      businessId: args.businessId,
      actorUserId: args.actorUserId,
      scopeAccountId: args.scopeAccountId ?? null,
      eventType: "AUTHZ_SOFT_EVALUATED",
      payloadJson: {
        mode: "SOFT",
        endpoint: args.endpointForLog,
        actionKey: args.actionKey,
        requiredLevel: required,
        policyKey,
        policyValue,
        result: wouldAllow ? "WOULD_ALLOW" : "WOULD_DENY",
        role: String(args.actorRole ?? "").toUpperCase(),
        allowlist,
      },
    });

    return { mode, enforced: false, allowed: true as const };
  }

  if (mode !== "ENFORCE" && mode !== "ENFORCE_ONLY") {
    // OFF remains an explicit emergency/rollback state.
    return { mode, enforced: false, allowed: true as const };
  }

  if (!enforced) {
    // In ENFORCE mode, but not enforced due to wave gating or exclusions
    await logActivity(prisma, {
      businessId: args.businessId,
      actorUserId: args.actorUserId,
      scopeAccountId: args.scopeAccountId ?? null,
      eventType: "AUTHZ_ENFORCED_SKIPPED",
      payloadJson: {
        mode,
        wave,
        actionWave: akWave,
        enforced: false,
        endpoint: args.endpointForLog,
        actionKey: args.actionKey,
        requiredLevel: required,
        policyKey,
        policyValue,
        result: "SKIPPED",
        role: String(args.actorRole ?? "").toUpperCase(),
        allowlist,
        excluded: excludedFromEnforce ? "YES" : "NO",
      },
    });

    return { mode, enforced: false, allowed: true as const };
  }

  if (!wouldAllow) {
    await logActivity(prisma, {
      businessId: args.businessId,
      actorUserId: args.actorUserId,
      scopeAccountId: args.scopeAccountId ?? null,
      eventType: "AUTHZ_ENFORCED_DENIED",
      payloadJson: {
        mode: "ENFORCE",
        wave,
        enforced: true,
        endpoint: args.endpointForLog,
        actionKey: args.actionKey,
        requiredLevel: required,
        policyKey,
        policyValue,
        result: "DENY",
        role: String(args.actorRole ?? "").toUpperCase(),
        allowlist,
      },
    });

    return {
      mode,
      enforced: true,
      allowed: false as const,
      code: "POLICY_DENIED",
      policyKey,
      policyValue,
      requiredLevel: required,
    };
  }

  // Allowed under enforcement (no log to avoid noise)
  return { mode, enforced: true, allowed: true as const };
}

/** Data visibility is enforced independently of write-rollout settings. */
export async function canReadFeatures(prisma: any, businessId: string, role: string, features: string[]) {
  const policy = await getPolicyForRole(prisma, businessId, role);
  return features.every((feature) => policyAllows(policy[feature] ?? "NONE", "VIEW"));
}

export async function ledgerAccess(prisma: any, businessId: string, role: string) {
  const policy = await getPolicyForRole(prisma, businessId, role);
  return { view: policyAllows(policy.ledger, "VIEW"), write: policyAllows(policy.ledger, "FULL") };
}
