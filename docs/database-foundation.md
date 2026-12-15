# MoneyPilot database foundation

The migration introduces the storage layer for the financial modules. Supabase Auth supplies the user UUID. Angular continues to use the existing Auth flows and does not yet read or write these tables.

## Schema and relationships

Every row below except the currency catalogue belongs to one Auth user. Application-owned rows have independent UUID primary keys, except profiles and preferences, which each use the Auth UUID as their primary key.

| Relation | Purpose and relationships |
| --- | --- |
| `profiles`, `user_preferences` | One profile and one preference row per Auth user. Preferences include a reporting currency and time zone. The profile name is optional and user-editable. |
| `currencies` | Read-only catalogue for the initial supported ISO 4217 currencies and their decimal minor units. |
| `financial_accounts`, `account_balances` | Accounts carry a currency and signed opening balance. The invoker view adds posted activity to the opening balance. |
| `transaction_categories`, `transaction_subcategories` | Per-user income and expense hierarchies with two levels. A subcategory belongs to one category and inherits its direction. |
| `transactions` | Income, expense, or a transfer from one account to another. A transfer is one row carrying a single amount and currency for both sides. |
| `transaction_splits` | Ordered category amounts for a single income or expense. A split replaces the parent category and the sum must equal the parent amount. Balances count the parent once. |
| `budgets`, `budget_allocations` | Budget periods use inclusive start dates and exclusive end dates. Single-currency allocations cover expense categories and cannot exceed the parent limit. Independent named plans may overlap. |
| `bills` | Bill or subscription schedule with next due date, amount, optional payment account and expense category, and a recurrence interval. Schedules do not post transactions. |
| `savings_goals`, `goal_contributions` | Same-currency target and contribution history. A contribution earmarks savings and does not post ledger cash. Contributions can exceed a target. |
| `debts`, `debt_repayments` | Debt principal and optional annual rate in basis points. A repayment references one posted expense of the same amount and currency. Principal and interest reconcile to that expense. Principal paid cannot exceed the original principal. |

### Amounts and posting

- Store money as integer minor units in `bigint`. USD 12.34 is `1234`, JPY 12 is `12`, and KWD 1.234 is `1234`. Values are capped at JavaScript’s maximum safe integer per input. SQL sums return exact `numeric`, and totals can exceed that input bound. Future API clients should preserve large totals as decimal strings or use an exact decimal transport.
- The initial ISO 4217 allowlist supports the currencies seeded in the migration. Add currencies and their official exponent through a reviewed migration before accepting them. Persist the currency on each monetary record. Currency is immutable through browser update grants. Reporting preferences never convert or relabel stored amounts.
- Income and expense amounts are positive. Account signs come from entry direction. Negative balances are valid for credit accounts and overdrafts. Pending and void entries have zero balance effect. Transfers require two distinct accounts in the same currency. FX movements require a future model with explicit amounts, rates and valuation.
- Supply a stable, per-owner UUID idempotency key when retrying ledger or contribution writes. A repeated key raises a unique violation. Look up the prior row as the same authenticated user and compare the intended operation before treating it as completed. Similar amounts and timestamps may represent genuine separate transactions.
- Use one SQL transaction when adding or replacing a split, rebalancing allocations, or posting an expense and its repayment together. A browser integration can wrap each multi-row operation in a single security-invoker RPC. Separate REST requests have separate commit boundaries. Repayment edits that change the linked transaction amount can defer its foreign key within the same SQL transaction.
- Child edits version the parent row, so concurrent writers serialize and deferred checks evaluate the final totals. When a transaction fails with `40001` or `40P01`, roll back and retry the entire operation with the same idempotency key. Balance queries calculate from indexed ledger activity. Measure representative account histories before introducing a maintained balance cache.

The explicit timestamp, currency, category, and source/destination account fields support reporting and transaction matching. A future import module can map deterministic source identifiers to idempotency keys and track batches separately. Recurring posting, rules, payday planning, FX valuation, analytics, and AI insights can build on the ledger and schedules without changing ownership. These services should receive only the minimum necessary records under per-user authorization.

## Ownership and privileges

| Actor | Capabilities |
| --- | --- |
| Anonymous | No grants on the foundation tables or balance view. |
| Authenticated | Read the shared catalogue. Read own rows and balances. Insert, update, and delete own financial rows subject to constraints. Update own profile and preferences. |
| Auth provisioning | A trigger on `auth.users` initializes profiles and preferences. The migration backfills existing UUIDs with conflict-safe inserts. Linked email and Google identities share the Auth UUID. |
| Database administrators | Manage migrations, Auth-owned lifecycle and recovery. Privileged roles must remain server-side. |

Every user-owned table enables RLS with owner checks against `auth.uid()`. Update policies check both the existing and proposed rows. Browser grants withhold updates to ownership, UUIDs, currencies, and creation timestamps. Inserting a financial row with a different owner is blocked even if the UUID is known. Composite foreign keys carry ownership and applicable currency, category direction, or posting status. These constraints prevent references to another tenant independently of table visibility. The balance view uses invoker security and inherits the base tables’ RLS.

Provisioning runs as a narrowly scoped security-definer trigger with an empty search path and fully qualified table names. The two idempotent inserts use only the Auth UUID. Private trigger functions have no client execution grants. The definer trigger does not read OAuth identity metadata or create separate provider profiles.

### Retention and deletion

Archive accounts, categories, budgets, schedules, goals, and debts through `archived_at` to keep history. Archival is a presentation/lifecycle marker. Historical balances and references remain valid. An application should exclude archived items when offering new entries.

Referenced accounts, categories, goals, and debts cannot be deleted while dependent history exists. A transaction deletes its split detail and a budget deletes its allocations. A repayment’s posted expense cannot be deleted or voided until the repayment is removed or reassigned. Prefer voiding ledger entries for corrections that should remain visible. Application users have owner-only deletion rights, and this schema is not an immutable audit log. An administrative Auth-user deletion cascades through the profile and its financial rows. Verify the desired retention and export process before invoking it.

## Migration and deployment

1. Review the migration in the PR, including grants, definer ownership, Auth triggers, currency coverage, and deletion semantics. Inspect the intended project for pre-existing objects, legacy role grants, and existing Auth triggers. The migration assumes a fresh MoneyPilot schema and fails on naming collisions inside its transaction.
2. Run `supabase/tests/run.sh` with Docker. The script creates a temporary PostgreSQL 17 container with no external network or published ports. It installs an Auth schema and role fixture, inserts a synthetic pre-migration user, applies all tracked SQL migrations, runs the security and integrity suite, and checks two concurrent budget writers. It removes the container on exit.
3. In a disposable Supabase checkout, set `[auth].enabled = true` for local Auth verification. Replay the migrations with `supabase start` and `supabase db reset --local`. Validate Auth signup, existing-user backfill, real JWT/PostgREST access, and identity linking with synthetic accounts. Verify grants through the API and inspect the query plans with representative synthetic data. Keep the app disconnected from the test financial tables unless its usage is intentional.
4. Take and verify a recoverable backup before any approved production rollout. Confirm the project reference and migration history, inspect the intended changes with `supabase db push --dry-run`, and schedule application around the Auth backfill. The trigger installation and backfill can block writes to `auth.users` during the migration. Compare profile and preference counts with Auth user counts after rollout without exporting user data.

### Rollback and recovery

PostgreSQL rolls back the migration on an error. Review the failure and migration history before retrying. Once successful and before any financial writes, a separately reviewed reversal can remove the Auth trigger first, then the balance view, dependent tables, and private functions. After data exists, prefer a corrective forward migration. A destructive reversal would remove financial records. Confirm retention and restore procedures against a separate database before choosing recovery from backup. If provisioning causes an operational auth issue, review the trigger and current role grants on staging, then backfill missing IDs idempotently after fixing provisioning.

## Implementation and verification report

| Check | Result |
| --- | --- |
| Clean install on PostgreSQL 17 via `supabase/tests/run.sh` | Passed. The test container used synthetic PostgreSQL Auth roles and JWT claims. |
| Provisioning and ownership | Passed for an existing Auth user, a new synthetic Google-identified Auth row, an identity metadata update, an anonymous role, a role with no subject, forged ownership, and cross-user selects, updates, and deletes. Auth-user deletion cascaded only for the selected user. |
| Ledger and referential integrity | Passed for transfer netting and voiding, wrong-currency and cross-owner references, idempotency conflicts, split totals, budget limits, recurring schedules, contributions, and repayment consistency. |
| Concurrent allocations | Passed on two PostgreSQL sessions. One writer committed an allocation of 60 from a budget of 100. The second writer waited on the parent row, then failed its deferred total check. |
| Auth and API smoke test | Passed using local GoTrue v2.189.0 and PostgREST v13.0.4 against PostgreSQL 17. One synthetic email signup preceded the migration and another followed it. Both received profiles and preferences. A signed JWT could read its own profile, returned no rows for the other user's profile, and an anonymous request was denied. |
| Angular regression | `npm ci`, `npm run build`, and `npm test` passed on the branch. All 51 tests passed. |

The full Supabase CLI stack replay did not run. The Cloud executor lacked space for the Supabase PostgreSQL image. The SQL suite and the GoTrue/PostgREST smoke test ran against disposable containers. Google OAuth consent and provider identity linking in a configured Supabase project remain staging checks. The branch was cut from `main` at `e9524e8` and is independent of Google Sign-In PR #4.
