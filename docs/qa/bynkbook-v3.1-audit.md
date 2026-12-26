# BynkBook v3.1 local release review

December 26, 2026 Â· Hold for integration verification Â· No production changes

## Owner summary

The working tree contains the v3.1 changes. Closed periods now protect earlier months, including category changes. Owners reopen the latest boundary first. Removing the last marker unlocks all earlier months. Test this policy against historical gaps before rollout. Entry edits carry the version opened by the user. Replayed entry and transfer requests with the same operation ID receive a conflict instead of creating a second record. A new manual submission generates a new ID. Review the ledger after an uncertain response.

The Dashboard offers an account-specific month-end review, bank status, current outstanding checks, a 30-day illustration and a downloadable accountant checklist. The illustration uses three completed months of net activity. It does not model upcoming bills, scheduled transactions or missing bank activity. Outstanding checks are displayed separately and totals are withheld for incomplete lists. No documents are sent automatically.

Ledger changes include scoped page presets, keyboard-accessible actions, clearer incomplete results, guarded bulk category updates, and up to four concurrent delete requests with partial failure reporting. Bulk deletion of a transfer requires both legs to be present and selected. Use the dedicated transfer action for cross-account transfers. Reconcile shows reasons and cautions for suggested one-to-one matches in both directions. The updated search preserves manual approval.

## Evidence

| Local check | Result |
| --- | --- |
| Backend Vitest | 440 passed across 44 files |
| Frontend Vitest | 144 passed across 31 files |
| Web, functions and infrastructure TypeScript | No diagnostics |
| Web ESLint | No warnings or errors |
| Isolated Next.js production build using webpack | Passed, 35 static pages generated |
| Playwright using installed Chrome and mobile emulation | 15 passed, desktop skipped the mobile touch check by design |
| Prisma validation and offline schema generation | Passed with existing driverAdapters deprecation warning |
| Live restore, signed-in journeys, bank provider and physical printer | Unverified |

The initial browser runner stalled on teardown. The rerun used an explicitly managed loopback server and exited successfully. Browser coverage includes public navigation, authentication redirects, form semantics, touch targets and SSLT104 print geometry. The tests use synthetic data. No authenticated business session, bank sync, production data or AWS deployment was used.

## Speed evidence and limits

Five alternating local Node runs used synthetic entries spread over 720 dates with repeated amounts. The same inputs went to both versions of buildReconcileSuggestions. The full ordered suggestion objects were deeply equal. The change indexes posting days for split and combined searches and skips impossible amount combinations.

| Ledger rows | Bank rows | Suggestions | Previous median | New median |
| --- | --- | --- | --- | --- |
| 100 | 25 | 17 | 1.5 ms | 0.5 ms |
| 1,600 | 200 | 144 | 140.3 ms | 4.4 ms |
| 2,000 | 500 | 352 | 376.8 ms | 8.7 ms |

A separate single-run one-to-one stress check against 200 bank rows took 21, 74 and 295 ms at 25,000, 100,000 and 500,000 ledger rows respectively. These are in-memory calculations. Dense same-day candidate lists, rendering, network, database time and real account latency remain unmeasured.

The issue lookup test made 40 mock requests across 20 consecutive 100-row pages with stable 50-ID chunks. Re-fetching every prior chunk would require 420. The cache expires in two minutes and financial writes invalidate the relevant scope. The Needs Reconcile view relies on the backend active-match exclusion and skips duplicate placement reads.

## Follow-up verification

A disposable local build used a synthetic user and browser-intercepted API responses. Requests outside loopback were blocked. These probes exercise the screen components and query handling. They do not exercise Cognito authentication, Plaid connectivity, API permissions or real data persistence.

- Desktop Chrome and mobile emulation passed delayed Needs Reconcile loading, account and business navigation, Dashboard text checks, selection of two different outstanding check totals, and a scoped accountant checklist download.
- A simulated HTTP 503 initially left zero unmatched and a zero remaining amount visible alongside the error. Reconcile now withholds the bank summary and affected list and disables reconciliation and snapshot write controls during the error. Both layouts displayed Unavailable, then displayed zero unmatched after Retry returned an empty successful result.
- Thirty desktop trials used a new browser context per trial, a warm local server, an 80 ms artificial entries delay, 100 rendered input rows per response and a simulated 2,000-row account count. The timings stop when the expected first payee becomes visible. They include Playwright action overhead. The test also waited for the 100-entry queue count before leaving the queue.

| Browser observation | p75 | p95 |
| --- | --- | --- |
| First ledger row from navigation | 408 ms | 458 ms |
| First uncached Needs Reconcile row from click | 223 ms | 297 ms |
| First cached Needs Reconcile row from click | 82 ms | 90 ms |

These results exclude large-database queries and real network conditions. They cannot establish production performance. The test copy was moved outside the release build before rebuilding. Docker Desktop terminated during startup, the local Linux engine pipe was absent and WSL returned access denied. No database restoration or concurrent database transactions were exercised.

## Before a combined release

1. Run the isolated recovery drill with a local Docker daemon and a preloaded postgres:16 image using node infra-sst/scripts/recovery-drill.mjs. Local validation covered --schema-only. Check the backend CI run for the live drill result. It generates the current Prisma schema with no real datasource. The full drill creates a disposable isolated container, dumps a synthetic transfer and closed period and compares the restored records. It cannot certify actual backup retention or point-in-time recovery.
2. On a disposable PostgreSQL integration database, race edits, transfer retries, close versus write, and category batches. Verify one committed operation per key, balanced legs, no silent overwrite and no writes after close. Date checks and writes are not uniformly serialized across endpoints. Validate historical gaps and owner-only reopening before applying the stronger close-through policy.
3. Run authenticated desktop and mobile scenarios with two synthetic businesses and multiple connected sandbox accounts. Switch accounts mid-request, force timeout and retry, and complete a match and reversal. Verify final rows, counts, markers, ledger balances, permissions and absence of cross-account data. Check that a second bank connection leaves the first active. Verify the downloaded checklist and projection against independently computed amounts.
4. Compare cold and warm runs using at least 30 trials per workflow with 2k, 25k and 100k entries. Stress 500k on the server only. Target p75 correct usable data within 2 seconds cold and 1 second warm, visible feedback within 100 ms, LCP at most 2.5 seconds, INP at most 200 ms and CLS at most 0.1. Investigate any p95 regression over 10 percent. Measure payload size for uncapped reports and switch to paginated aggregation if required.
5. Print a VOID sample at zero offsets, Letter and actual size, then verify stock alignment. Physical printer tolerances remain unverified.
6. Review the isolated path manifest against the intended release branch. The local Git baseline predates earlier changes. Avoid staging the entire workspace. The owner authorized deployment on December 26 after the local review.

The accountant checklist is a local handoff. Shared assignment workflows, persistent cross-device presets and live predictive cash management remain future work. No guarantee of defect-free operation is implied.
