#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
container=$(docker run --detach --rm --network none \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  --env POSTGRES_INITDB_ARGS=--auth-local=trust postgres:17-alpine)
trap 'docker stop "$container" >/dev/null' EXIT

for attempt in {1..60}; do
  # Wait for the final server rather than the temporary initdb server.
  if docker exec "$container" sh -c '[ "$(cat /proc/1/comm)" = postgres ] && pg_isready -q'; then
    break
  fi
  if [[ "$attempt" == 60 ]]; then
    docker logs "$container" >&2
    exit 1
  fi
  sleep 1
done

sql() {
  docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"
}

sql < "$root/supabase/tests/bootstrap.sql"
for migration in "$root"/supabase/migrations/*.sql; do
  sql < "$migration"
done
sql < "$root/supabase/tests/foundation.sql"
sql < "$root/supabase/tests/finance-mvp.sql"
sql < "$root/supabase/tests/planning.sql"

# Prove two individually valid allocations cannot jointly exceed a limit.
sql -q <<'SQL'
insert into public.budgets (id, user_id, name, currency, starts_on, ends_before, limit_minor)
values ('a0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001',
  'Concurrency fixture', 'USD', '2026-01-01', '2026-02-01', 100);
insert into public.transaction_categories (id, user_id, name, kind) values
  ('a0000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'One', 'expense'),
  ('a0000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'Two', 'expense');
SQL

test_output=$(mktemp)
trap 'rm -f "$test_output"; docker stop "$container" >/dev/null' EXIT
coproc first_writer { sql -qAt; }
first_pid=$first_writer_PID
exec {first_input}>&"${first_writer[1]}"
exec {first_output}<&"${first_writer[0]}"
printf '%s\n' "
  begin;
  set local role authenticated;
  set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
  insert into public.budget_allocations (budget_id, currency, category_id, amount_minor)
  values ('a0000000-0000-0000-0000-000000000001', 'USD', 'a0000000-0000-0000-0000-000000000002', 60);
  select 'ready';
" >&"$first_input"
read -r -t 10 marker <&"$first_output"
[[ "$marker" == ready ]]

sql -q >"$test_output" 2>&1 <<'SQL' &
set application_name = 'moneypilot_second_writer';
begin;
set local statement_timeout = '15s';
set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
insert into public.budget_allocations (budget_id, currency, category_id, amount_minor)
values ('a0000000-0000-0000-0000-000000000001', 'USD', 'a0000000-0000-0000-0000-000000000003', 60);
commit;
SQL
second_pid=$!
for attempt in {1..50}; do
  blocked=$(sql -qAtc "select count(*) from pg_stat_activity
    where application_name = 'moneypilot_second_writer' and wait_event_type = 'Lock'")
  if [[ "$blocked" == 1 ]]; then break; fi
  if [[ "$attempt" == 50 ]]; then
    cat "$test_output" >&2
    echo 'The second writer did not block on the budget row.' >&2
    exit 1
  fi
  sleep 0.1
done

printf '%s\n' 'commit;' '\q' >&"$first_input"
wait "$first_pid"
if wait "$second_pid" || ! grep -q 'ERROR: *Allocations exceed the budget limit' "$test_output"; then
  cat "$test_output" >&2
  echo 'The second writer did not fail with the allocation limit.' >&2
  exit 1
fi
[[ "$(sql -qAtc 'select sum(amount_minor) from public.budget_allocations')" == 60 ]]
echo 'Concurrent budget writes preserve the allocation limit.'
