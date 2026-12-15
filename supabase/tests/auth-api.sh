#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
suffix="$$"
pg="mp-pg-$suffix"
auth="mp-auth-$suffix"
api="mp-api-$suffix"
cleanup() {
  docker rm -f -v "$api" "$auth" "$pg" >/dev/null 2>&1 || true

}
trap cleanup EXIT
trap 'docker logs --tail 7 "$auth" 2>&1 || true' ERR
docker run -d --name "$pg" --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine >/dev/null
sql() { docker exec -i "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
for attempt in {1..30}; do
  if docker exec "$pg" sh -c '[ "$(cat /proc/1/comm)" = postgres ] && pg_isready -q'; then break; fi
  if [[ "$attempt" == 30 ]]; then docker logs "$pg"; exit 1; fi
  sleep 1
done
sql -q <<'SQL'
create role supabase_auth_admin login;
create role authenticator login noinherit;
create schema auth authorization supabase_auth_admin;
create extension if not exists pgcrypto;
create extension if not exists "uuid-ossp";
create role anon nologin;
create role authenticated nologin;
grant usage on schema auth to anon, authenticated;
grant anon, authenticated to authenticator;
SQL
fixture_jwt_secret=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
docker run -d --name "$auth" --network "container:$pg" \
  -e API_EXTERNAL_URL="http://127.0.0.1:9999" -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 \
  -e GOTRUE_SITE_URL=http://localhost:4200 -e GOTRUE_DB_DRIVER=postgres \
  -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin@127.0.0.1:5432/postgres?sslmode=disable&search_path=auth,public" \
  -e GOTRUE_DB_NAMESPACE=auth -e GOTRUE_JWT_SECRET="$fixture_jwt_secret" \
  -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_JWT_EXP=3600 \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
  supabase/gotrue:v2.189.0 >/dev/null
for attempt in {1..25}; do
  if docker exec "$pg" wget -Y off -qO /dev/null "http://127.0.0.1:9999/health" 2>/dev/null; then break; fi
  if [[ "$attempt" == 25 ]]; then docker logs "$auth"; exit 1; fi
  sleep 1
done
signup() {
  docker exec "$pg" wget -Y off -qO- --header='Content-Type: application/json' \
    --post-data="{\"email\":\"$1@example.test\",\"password\":\"synthetic-fixture-password\"}" \
    "http://127.0.0.1:9999/signup"
}

first_id=$(signup preexisting | python3 -c 'import json,sys; print(json.load(sys.stdin)["user"]["id"])')
sql -q <<'SQL'
create or replace function auth.uid()
returns uuid language sql stable set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid;
$$;
grant execute on function auth.uid() to anon, authenticated;
SQL
for migration in "$root"/supabase/migrations/*.sql; do
  sql -q < "$migration"
done
fixture_signup=$(signup newuser)
second_id=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["user"]["id"])' <<< "$fixture_signup")
[[ "$(sql -qAtc 'select count(*) from auth.users u join public.profiles p on p.user_id = u.id join public.user_preferences f on f.user_id = p.user_id')" == 2 ]]

# Model a provider identity linked to the existing Auth UUID in the real Auth schema.
# GoTrue then authenticates the user's email and returns both identities.
sql -q -v user_id="$second_id" <<'SQL'
insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at, last_sign_in_at)
values ('synthetic-google-subject', :'user_id',
  jsonb_build_object('sub', 'synthetic-google-subject', 'email', 'newuser@example.test',
    'email_verified', true), 'google', now(), now(), now());
SQL
fixture_token=$(
  docker exec "$pg" wget -Y off -qO- --header='Content-Type: application/json' \
    --post-data='{"email":"newuser@example.test","password":"synthetic-fixture-password"}' \
    'http://127.0.0.1:9999/token?grant_type=password' |
    python3 -c 'import json,sys; result=json.load(sys.stdin); user=result["user"]; assert user["id"]==sys.argv[1]; assert {x["provider"] for x in user["identities"]}=={"email","google"}; print(result["access_token"])' "$second_id"
)
[[ "$(sql -qAtc 'select count(*) from public.profiles')" == 2 ]]

docker run -d --name "$api" --network "container:$pg" \
  -e PGRST_DB_URI="postgres://authenticator@127.0.0.1:5432/postgres" -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$fixture_jwt_secret" \
  postgrest/postgrest:v13.0.4 >/dev/null
for attempt in {1..25}; do
  if docker exec "$pg" wget -Y off -qO /dev/null "http://127.0.0.1:3000/" 2>/dev/null; then break; fi
  if [[ "$attempt" == 25 ]]; then docker logs "$api"; exit 1; fi
  sleep 1
done
docker exec "$pg" wget -Y off -qO- --header="Authorization: Bearer $fixture_token" "http://127.0.0.1:3000/profiles" | \
  python3 -c 'import json,sys; rows=json.load(sys.stdin); assert len(rows)==1 and rows[0]["user_id"]==sys.argv[1]' "$second_id"
docker exec "$pg" wget -Y off -qO- --header="Authorization: Bearer $fixture_token" "http://127.0.0.1:3000/profiles?user_id=eq.$first_id" | \
  python3 -c 'import json,sys; assert json.load(sys.stdin)==[]'
if denial=$(docker exec "$pg" wget -Y off -qO /dev/null "http://127.0.0.1:3000/profiles" 2>&1); then
  echo 'Anonymous profile read unexpectedly succeeded.' >&2
  exit 1
fi
[[ "$denial" == *'401 Unauthorized'* ]]
# PostgREST must switch to the signed-in browser role for writes too.
docker exec "$pg" wget -Y off -qO /dev/null \
  --header="Authorization: Bearer $fixture_token" --header='Content-Type: application/json' \
  --post-data='{"name":"API fixture","kind":"cash","currency":"USD"}' \
  "http://127.0.0.1:3000/financial_accounts"
[[ "$(sql -qAtc "select user_id from public.financial_accounts where name = 'API fixture'")" == "$second_id" ]]

if denial=$(docker exec "$pg" wget -Y off -qO /dev/null \
  --header="Authorization: Bearer $fixture_token" --header='Content-Type: application/json' \
  --post-data="{\"user_id\":\"$first_id\",\"name\":\"Forged fixture\",\"kind\":\"cash\",\"currency\":\"USD\"}" \
  "http://127.0.0.1:3000/financial_accounts" 2>&1); then
  echo 'Authenticated cross-user insert unexpectedly succeeded.' >&2
  exit 1
fi
[[ "$denial" == *'403 Forbidden'* ]]
[[ "$(sql -qAtc 'select count(*) from public.financial_accounts')" == 1 ]]
account_id=$(sql -qAtc "select id from public.financial_accounts where name = 'API fixture'")
fixture_payload=$(python3 -c 'import json,sys; print(json.dumps({"p_id":None,"p_version":None,"p_key":"10000000-0000-0000-0000-000000000099","p_kind":"income","p_account":sys.argv[1],"p_destination":None,"p_currency":"USD","p_amount":"101","p_date":"2026-02-02","p_description":"Synthetic API transaction","p_category":None,"p_subcategory":None,"p_splits":[]}))' "$account_id")
rpc() {
  docker exec "$pg" wget -Y off -qO- \
    --header="Authorization: Bearer $fixture_token" --header='Content-Type: application/json' \
    --post-data="$2" "http://127.0.0.1:3000/rpc/$1"
}
first_post=$(rpc save_finance_transaction "$fixture_payload")
[[ -n "$first_post" && "$(rpc save_finance_transaction "$fixture_payload")" == "$first_post" ]]
rpc finance_dashboard '{"p_start":"2026-02-01","p_end":"2026-03-01"}' | \
  python3 -c 'import json,sys; assert json.load(sys.stdin)["monthly"][0]["income"]=="101"'
docker exec "$pg" wget -Y off -qO- --header="Authorization: Bearer $fixture_token" \
  'http://127.0.0.1:3000/account_balances?select=account_id,balance_minor%3A%3Atext' | \
  python3 -c 'import json,sys; assert json.load(sys.stdin)[0]["balance_minor"]=="101"'
echo 'Finance RPC writes, exact balance read, and dashboard totals passed through signed PostgREST.'
echo 'GoTrue signup, backfill, linked identity, and signed PostgREST isolation passed.'
