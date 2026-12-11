# BynkBook V3 product and release plan

December 9, 2026 • Proposed competitive release scope

## Customer and buying decision

Start with US owner-operated wholesalers and distributors whose owner shares the books with a bookkeeper. Their bank statements contain deposits, card settlements, transfers, vendor checks and partial bill payments. A useful first promise is that either person can see which transactions need evidence, who needs to act, and how a reported balance was reached. LED World is a representative workflow for product design. Use synthetic records for development.

The repository already has a September release labeled V3. This plan builds on its mobile, bank-feed and reliability changes. It uses the owner's requested V3 name for the competitive release. Milestones below describe new work separately from existing features.

## Where to compete

| Market evidence | Implication for BynkBook |
|---|---|
| QuickBooks suggests matches and categories and shows review signals. | Basic AI categorization is expected. Put source evidence, the reason to review and the correction action next to the transaction. |
| Wave learns categorization from past activity and merges eligible duplicates. | Measure how much repeated review disappears after corrections. Give bookkeepers a way to see what was applied and trace a decision. |
| Plaid has improved merchant normalization and expanded categories for fees, transfers and lending. | Use enrichment as evidence alongside the original statement and the company's category history. Test eligibility, sign and replay before adding credit products. |

[QuickBooks banking workflow](https://quickbooks.intuit.com/learn-support/en-us/help-article/banking/use-ai-powered-banking-page/L32Cu7ioh_US_en_US) · [Wave transaction automation](https://support.waveapps.com/hc/en-us/articles/4988928647188-Automated-bookkeeping-with-auto-updates) · [Plaid transaction improvements](https://plaid.com/blog/plaid-data-updates-personalized-finance/) · [Plaid category migration](https://plaid.com/docs/transactions/pfc-migration/)

## Build, simplify and defer

| Decision | Product behavior |
|---|---|
| Build an actionable close checklist | Start with business-wide review counts in Operations. Separate work users can do from transactions waiting on bank posting. Later add period-specific evidence and an owner/bookkeeper handoff. |
| Build an evidence view inside the current review workflow | Show the statement description, merchant, amount, date, proposed category or match, supporting history, and competing candidates when available. Let reviewers correct or skip a suggestion using existing authorization and audit paths. |
| Build vendor payment tracing | From one bill show its invoice, applied checks, partial payments, unapplied balance and linked bank transactions. Prioritize workflows with several invoices paid by one check. |
| Build a close package | Export period, account coverage, opening and ending balances, reconciled activity, differences, outstanding items and sign-off. Verify each subtotal against its source. |
| Remove duplicated summaries | This slice removes the summed blocker tile and the second, passive list of the same counts. Keep the Dashboard focused on cash and recent changes. Put detailed exception work in its existing destination. |
| Reduce routine navigation | Prototype Home, Transactions, Vendors and Close as the essential paths. Keep Reports, Planning, Checks and administrative tools accessible. Test navigation with owners and bookkeepers before removing any entry point. Preserve deep links and historical records. |
| Defer | Payroll, tax filing, lending, full inventory management, open-ended AI chat and a public accountant marketplace. Reconsider each only when customer demand and support cost justify it. |

## Delivery sequence and exit criteria

The sequence is ordered by dependency. Calendar estimates need a baseline from the first staging cycle and a confirmed team.

| Milestone | Implementation | Exit criterion |
|---|---|---|
| 1. Establish trust | Ship the checklist locally. Set up a dedicated sandbox business, test bank, fixture workbook and known totals. Exercise connect, initial sync, repeated sync, pending-to-posted, reconnect, match, report and close. | Every expected balance ties to the cent. Replaying the cycle produces zero extra entries or matches. A closed period rejects changes. Record failures and rerun from a clean fixture. |
| 2. Cut review time | Add evidence and uncertainty to the existing category and match review. Group repeated decisions with a batch preview. Present transfers, ambiguous splits, conflicting evidence and unfamiliar merchants for individual review. | Blind comparison against adjudicated examples; target at least 98% precision among suggestions labeled high confidence and report coverage, overrides and per-class errors. Time at least five bookkeepers on equivalent batches. Target 30% lower median review time at equal or better accuracy. |
| 3. Complete the vendor-to-close workflow | Build payment tracing, missing-evidence requests, a period-scoped checklist and the accountant export. Requests need an assignee, due date and completion status. | A bookkeeper can explain a partially paid bill and reproduce the close from exported records. Owner and accountant permissions are tested independently. |
| 4. Improve speed and accessibility | Trace typing, selecting and confirming matches on 5k, 25k and 100k-entry businesses. Reuse the scoped cache, paginate evidence, and move expensive matching off the interaction path if traces justify it. Test keyboard and touch, dark mode, empty states and retries. | Proposed targets at p95: filter feedback under 150 ms and first useful data under 2 s on an agreed midrange device and staging network. Publish device, dataset, cache state and sample size with each result. |
| 5. Pilot and launch | Recruit five owner/bookkeeper pairs for two real close cycles with explicit consent. Offer assisted import and a supported exit/export path. Release by business cohort and retain the previous UI during rollout. | Target four of five businesses finishing the second close without developer assistance, no unresolved balance discrepancies, and at least three willing to continue at an explicitly tested price. Roll back on scope leakage, duplicate posting or unexplained balance changes. |

## AI, data and cost

Use exact arithmetic and deterministic matching for amounts, totals and close checks. Retrieve the business's own approved history before calling a model. Pass only the fields needed for the suggestion. Provide a short explanation linked to actual source records. A user correction becomes a scoped feedback event. Evaluate the effect of conflicting corrections before reusing a rule.

Maintain a holdout set covering repeated vendors, new merchants, refunds, transfers, fees, partial payments, recurring equal amounts and ambiguous deposits. Measure precision and coverage separately so the system cannot appear more accurate merely by declining everything. Track model calls, latency, provider cost per 100 reviewed transactions, override rate and cost per accepted suggestion. Start with on-demand AI and cache against the transaction, evidence and model version.

## Design and go-to-market

The desktop review layout should keep a compact queue beside a selected transaction's evidence. On a phone, show the transaction, amount and primary decision together, with supporting documents one tap away. Make pending, stale, incomplete and permission-limited states distinguishable in words and color. Validate five core tasks with screen recordings and observed completion time.

Demonstrate one complete workflow to buyers: import a statement, identify a vendor check paying two bills, resolve a discrepancy, and hand the reconciled period to an accountant. Recruit the first firms through local wholesalers and independent bookkeepers. Test a per-business subscription that includes accountant access against a multi-client bookkeeper plan. Interview against the customer's current monthly bookkeeping cost and measure onboarding, support, bank connections and AI costs before setting a public price.

## Starting measurements and release status

On this Windows workstation the existing one-to-one suggestion function took a median of 5 ms for 500 bank rows against 5,000 ledger entries with unique amounts, and 65 ms with only 100 distinct amounts. Both returned 500 suggestions. Each number is the median of five warm Node runs on synthetic rows across eight dates. Browser rendering, network, split matching and database queries were outside this measurement. Repeated amounts belong in the performance suite.

The live sandbox cycle is outstanding. The shell could not resolve the Plaid sandbox hostname and no dedicated staging business or sandbox credentials were identified in the checked runtime configuration. Development configuration defaults to sandbox, but the repository also documents live deployments. Use a verified sandbox deployment and isolated test business before executing the write cycle. No production changes are part of this plan.
