# MoneyPilot finance MVP

Accounts, Transactions, and Dashboard are lazy-loaded Angular features behind the existing session guard. The public landing page and Auth flows keep their existing behavior. The frontend uses the public Supabase configuration and the signed-in user’s session. Financial APIs and the balance view enforce the Milestone 3 RLS policies.

## Workflows

- **Accounts** supports creation, edits, and confirmed archival. The currency catalogue comes from the database. Opening balances are signed. Archived accounts remain in history and in the current balance totals until their ledger balances are cleared.
- **Transactions** supports income, expenses, same-currency transfers, and categorized splits with optional existing subcategories. Users can create categories from the form. UTC dates, description search, type and account filters, and pages of 20 rows are supported. Voiding preserves history and removes the balance effect. Deletion is confirmed and related repayment constraints can reject edits, voids, and deletes. Editing a historical transaction may require selecting an active account in its original currency.
- **Dashboard** shows account balances by currency, posted activity for a selected UTC date range, recent posted activity, category spending, and monthly income and expense charts. Transfers affect individual account balances but do not count as income or spending. Category spending uses split allocations when present.

## Database contract

Review `20261219000100_finance_mvp_rpc.sql` alongside the original foundation. It adds two security-invoker functions with execute granted only to authenticated users. Neither changes the Milestone 3 tables, ownership policies, or grants.

- `save_finance_transaction` inserts or updates the ledger entry and replaces its splits in one database transaction. It checks active, compatible accounts and keeps the original timestamp when editing without changing the date. A single create retry key is reused while the form stays open. The function serializes retries for the same user and key and rejects a conflicting payload. Edits use the observed `updated_at` to prevent overwriting newer changes. The original constraints remain authoritative.
- `finance_dashboard` aggregates the signed-in user’s posted activity for at most 366 days per request. Aggregate amounts are decimal strings. The client requests balance and amount columns as text and uses exact integer arithmetic for displayed totals. Currency conversion and cross-currency transfers require a future FX model.

Current-date input and report boundaries use UTC. Users can record uncategorized activity, and new accounts start with the entered opening balance. Other financial modules retain their existing screens.

## Rollout and recovery

1. Review the added migration, then apply it explicitly to the separate staging project after confirming Milestone 3 is present. The browser provides an unavailable state when the expected schema or functions are missing.
2. Use synthetic staging users in separate sessions. Verify account creation and archival, split save/edit, transfers, filtering, balances, and dashboard totals. Confirm that one session cannot read or modify the other user’s records.
3. Before a separately approved production rollout, complete the Milestone 3 staging and backup checks. Production needs the reviewed Milestone 3 migration first, followed by this reviewed RPC migration before making the frontend available there.
4. For an app rollback, restore the prior frontend. The two functions are additive. If a database rollback is needed, remove the functions in a separately reviewed migration after reverting the client. The functions do not own financial data.

## Verification

- Frontend commands `npm ci`, `npm run build`, and `npm test` passed. All 70 tests passed. The suite includes mocked workflows for calculation, account operations, transaction CRUD, transfers, dashboard states, and owner-free RPC parameters.
- The disposable PostgreSQL 17 runner verified migration replay, RLS, atomic split writes and rollback, transaction retries, transfers, and dashboard totals.
- Local GoTrue and PostgREST verified signed API access, duplicate-safe RPC writes, the exact balance projection, and dashboard totals against real PostgreSQL. All users and financial entries were synthetic.
- Chromium passed the dashboard, account form, transaction history, and save workflow at 320px dark, 768px light, and 1440px light using mocked API responses.
- The separate hosted staging project was outside the verified run. No hosted credentials were used and no remote migration was applied.
