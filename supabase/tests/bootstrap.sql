-- Only for a disposable stock PostgreSQL instance.
create role anon nologin;
create role authenticated nologin;
create schema auth;
grant usage on schema auth to anon, authenticated;
create table auth.users (id uuid primary key, raw_app_meta_data jsonb default '{}'::jsonb);
create function auth.uid()
returns uuid language sql stable set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid;
$$;
grant execute on function auth.uid() to anon, authenticated;

-- Model legacy Supabase defaults to test that the migration removes broad grants.
alter default privileges in schema public grant all on tables to anon, authenticated;
insert into auth.users (id) values ('10000000-0000-0000-0000-000000000001');
