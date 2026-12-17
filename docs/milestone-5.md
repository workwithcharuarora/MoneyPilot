# Planning rollout

## Staging

1. Confirm the destination is an isolated staging Supabase project with both the foundation and finance MVP migrations applied. Back up staging and inspect its migration history.
2. Manually apply `supabase/migrations/20261220000100_planning.sql` once using the staging SQL editor or the existing migration runner. Wait for PostgREST to reload its schema. This adds budget settings, an invoker RPC, a schedule anchor, and owner-scoped payment history with a verification trigger. Existing budgets default to custom periods, 80% warnings and no rollover.
3. Build from `frontend` with staging's public URL and publishable key using `npm ci` and `npm run build`. Keep Netlify publishing locked. Use an isolated staging frontend for acceptance.
4. With two synthetic accounts, check that each user sees only their own plans. Create a split expense, allocate one category, and compare dashboard usage. Retry a contribution and a payment. Verify only one write per request and no account balance changes. Check that a posted matching expense advances a January 31 bill through February and back to March 31. Check rejected references leave the due date unchanged.
5. If issues arise, revert the frontend release and retain the additive schema and data. Review any corrective migration separately. Production rollout requires separate authorization.

## Behavior

- Dates use UTC. A budget spans one period starting on the selected date. Custom end dates are inclusive in the form and exclusive in storage. Allocated budgets count only selected categories. Rollover uses the preceding contiguous period with the same trimmed, case-insensitive name and currency, including archived history. Avoid multiple matching predecessors. The dashboard shows full periods intersecting this month.
- Monthly commitments count scheduled occurrences in the current UTC calendar month, including paid occurrences on active schedules. Amounts stay grouped by currency. Reminders appear in the app within seven days. Each bill shows its earliest unpaid date. Mark paid links one existing posted expense in the same currency and associated account. Actual amounts can differ from estimates. One-time payments archive the bill. Verification occurs at link time. Later ledger edits do not rewind schedules. Deleting an expense cascades to its payment link.
- Goal progress includes contributions only. Monthly targets divide the remaining amount over calendar months including the current and target months, rounding up in minor units. Overfunding is shown. Currency is immutable after creation.
- Planning reads posted expenses in pages and calculates totals in the browser. Check performance with representative ledger sizes before rollout. Reload for changes made elsewhere or after UTC midnight.

## Verification

Run `bash supabase/tests/run.sh` from the repository root with Docker. It runs real PostgreSQL in a disposable container with synthetic Auth roles and users. Run `npm test` from `frontend` for the configuration, unit and component tests. These checks do not exercise hosted Auth or PostgREST. Verify the staging API and permissions separately before release.
