# Milestone 5 staging guide

## Manual staging migration

1. Verify that the selected **staging** Supabase project has both the financial foundation and finance MVP RPC migrations. Take a staging backup. Keep Netlify publishing locked.
2. Run [20261220000100_planning.sql](../supabase/migrations/20261220000100_planning.sql) once as the staging migration owner, before running the updated frontend. It adds budget settings, an invoker view and atomic save function, a bill anchor day and owner-scoped payment history with validation and advancement triggers. No data import or ledger backfill is needed.
3. After PostgREST reloads the schema, use the existing public staging URL and publishable key with the frontend. No new environment variables or service credentials are needed. Verify with two disposable staging identities. Confirm each sees only their own plans, expenses and payment history.
4. Exercise a split expense at a UTC boundary, an over-limit budget, a 31st-of-month subscription, a duplicate payment attempt and an edited goal contribution. Check dashboard data after navigating back. Check both themes and keyboard dialog navigation.
5. If the frontend needs rollback, revert to the previous frontend version and leave the additive objects and payment references intact. Investigate any migration error before retrying. The SQL runs in one transaction. Keep production changes, merging and publishing separate from this review.

## Financial rules

- All periods use UTC. Custom end dates are inclusive in the UI. A weekly period covers seven days, and monthly ends at the corresponding day of the next month, clamped to month end and exclusive. Each budget covers one period. Create the next period explicitly. Each tracks all posted expenses of its currency, with category allocations as sublimits. Split rows replace their parent. Overlapping budgets are displayed separately.
- Rollover is opt-in on the receiving budget. It adds the unused positive **base** limit from a single contiguous previous period with matching trimmed, case-insensitive name and currency, including archived history. Missing or ambiguous matches add zero. Rollover does not compound. Editing prior expenses recalculates the credit.
- Bills show the earliest unpaid occurrence, with in-app reminders within seven days. Pay in sequence. Monthly recurring totals include scheduled and already linked occurrences due in that UTC month. A payment requires an unused posted expense of equal amount and currency, matching any assigned account. Enter an expense separately in Transactions if necessary. Nothing creates a charge. Confirm carefully as payment history is append-only and the referenced transaction cannot be deleted, voided or changed to another amount. A paid one-time bill is archived. Changing the scheduled date or frequency unit resets the day anchor.
- Contributions are progress records. They cannot change account balances. Monthly requirements include the current and target calendar months and round up to the next minor unit. Overfunding is visible with zero remaining. Currency is fixed after creation, matching the existing column privileges.
- Figures refresh on page load and after writes. Reminders are in-app only. Very large histories may need additional performance testing because planning lists are paginated through all matching records.

## Verification

Run `npm ci`, `npm run build`, and `npm test` in `frontend/`. Run `bash supabase/tests/run.sh` from the repository root with Docker. It creates an isolated PostgreSQL 17 instance and synthetic auth schema. Never run the test bootstrap against a hosted database.

The Angular suite uses local calculations and test doubles. The SQL suite executes migrations, triggers, constraints and RLS in PostgreSQL. Additional Chromium checks used synthetic Supabase responses at 320, 768 and 1440 pixels. A separate browser smoke test used a simulated session and local PostgREST against disposable PostgreSQL for creating and editing plans, adding/removing a contribution, linking a payment and checking the dashboard. Hosted Supabase Auth and Netlify were not exercised.
