-- Run after the migrations in an isolated PostgreSQL/Supabase database.
-- The runner injects an existing synthetic user before applying the migration.
begin;

create function pg_temp.assert_ok(condition boolean, label text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'Assertion failed: %', label;
  end if;
end;
$$;

create function pg_temp.reject(command text, expected_state text)
returns void language plpgsql as $$
begin
  begin
    execute command;
  exception when others then
    if sqlstate = expected_state then return; end if;
    raise exception 'Expected SQLSTATE %, got %: %', expected_state, sqlstate, sqlerrm;
  end;
  raise exception 'Expected SQLSTATE %, but command succeeded', expected_state;
end;
$$;

create function pg_temp.reject_deferred(command text)
returns void language plpgsql as $$
begin
  begin
    execute command;
    set constraints all immediate;
  exception when check_violation then
    return;
  end;
  raise exception 'Expected deferred integrity check to fail';
end;
$$;

select pg_temp.assert_ok((select count(*) = 1 from public.profiles), 'existing user was backfilled');
select pg_temp.assert_ok((select count(*) = 1 from public.user_preferences), 'preferences were backfilled');

insert into auth.users (id, raw_app_meta_data) values
  ('20000000-0000-0000-0000-000000000002', '{"provider":"google"}');
update auth.users set raw_app_meta_data = '{"providers":["email","google"]}'
where id = '10000000-0000-0000-0000-000000000001';
select pg_temp.assert_ok((select count(*) = 2 from public.profiles), 'registration and linked identities');
select pg_temp.assert_ok((select count(*) = 2 from public.user_preferences), 'one preference row per Auth user');

set local role anon;
select pg_temp.reject('select * from public.financial_accounts', '42501');
select pg_temp.reject('select * from public.account_balances', '42501');
select pg_temp.reject('insert into public.profiles default values', '42501');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '', true);
select pg_temp.assert_ok((select count(*) = 0 from public.profiles), 'missing subject cannot read');
select pg_temp.reject($sql$
  insert into public.financial_accounts (user_id, name, kind, currency)
  values ('10000000-0000-0000-0000-000000000001', 'Unknown', 'cash', 'USD')
$sql$, '42501');

select set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000002', true);
insert into public.financial_accounts (id, name, kind, currency)
values ('20000000-0000-0000-0000-000000000010', 'Other user', 'cash', 'USD');
insert into public.transaction_categories (id, kind, name)
values ('20000000-0000-0000-0000-000000000020', 'expense', 'Other user');

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
select pg_temp.assert_ok((select count(*) = 1 from public.profiles), 'profile owner isolation');
select pg_temp.assert_ok((select count(*) = 0 from public.financial_accounts), 'account owner isolation');
select pg_temp.assert_ok((select count(*) = 0 from public.account_balances), 'invoker view owner isolation');
update public.profiles set display_name = 'Synthetic';
update public.user_preferences set reporting_currency = 'USD';
select pg_temp.reject('delete from public.profiles', '42501');
select pg_temp.reject('delete from public.currencies', '42501');
select pg_temp.reject('update public.profiles set user_id = gen_random_uuid()', '42501');
select pg_temp.reject('select moneypilot_private.provision_user()', '42501');

insert into public.financial_accounts (id, name, kind, currency, opening_balance_minor) values
  ('10000000-0000-0000-0000-000000000010', 'Cash', 'cash', 'USD', 1000),
  ('10000000-0000-0000-0000-000000000011', 'Savings', 'savings', 'USD', 0),
  ('10000000-0000-0000-0000-000000000012', 'Foreign cash', 'cash', 'JPY', 0);
select pg_temp.reject($sql$
  insert into public.financial_accounts (name, kind, currency) values (' CASH ', 'cash', 'USD')
$sql$, '23505');
select pg_temp.reject($sql$
  insert into public.financial_accounts (name, kind, currency) values ('Unknown', 'cash', 'ZZZ')
$sql$, '23503');
select pg_temp.reject($sql$
  insert into public.financial_accounts (user_id, name, kind, currency)
  values ('20000000-0000-0000-0000-000000000002', 'Spoof', 'cash', 'USD')
$sql$, '42501');
-- A caller-supplied UUID cannot reveal existence under another owner.
insert into public.financial_accounts (id, name, kind, currency)
values ('20000000-0000-0000-0000-000000000010', 'Collision fixture', 'cash', 'USD');
select pg_temp.assert_ok((select name = 'Collision fixture' from public.financial_accounts
  where id = '20000000-0000-0000-0000-000000000010'), 'UUID uniqueness is tenant-scoped');
delete from public.financial_accounts where name = 'Collision fixture';

select pg_temp.reject('update public.financial_accounts set user_id = gen_random_uuid()', '42501');
select pg_temp.reject('update public.financial_accounts set currency = ''JPY''', '42501');
with changed as (
  update public.financial_accounts set name = 'Spoof' where id = '20000000-0000-0000-0000-000000000010'
  returning id
)
select pg_temp.assert_ok((select count(*) = 0 from changed), 'cross-user update affects no rows');
with removed as (
  delete from public.financial_accounts where id = '20000000-0000-0000-0000-000000000010' returning id
)
select pg_temp.assert_ok((select count(*) = 0 from removed), 'cross-user delete affects no rows');

insert into public.transaction_categories (id, kind, name) values
  ('10000000-0000-0000-0000-000000000020', 'expense', 'Food'),
  ('10000000-0000-0000-0000-000000000021', 'expense', 'Travel'),
  ('10000000-0000-0000-0000-000000000022', 'income', 'Pay');
insert into public.transaction_subcategories (id, category_id, kind, name) values
  ('10000000-0000-0000-0000-000000000025', '10000000-0000-0000-0000-000000000020', 'expense', 'Produce');

insert into public.transactions
  (id, kind, currency, amount_minor, account_id, destination_account_id, occurred_at, idempotency_key)
values
  ('10000000-0000-0000-0000-000000000030', 'transfer', 'USD', 250,
   '10000000-0000-0000-0000-000000000010', '10000000-0000-0000-0000-000000000011', now(),
   '10000000-0000-0000-0000-000000000039');

select pg_temp.assert_ok(
  (select array_agg(balance_minor order by account_id) = array[750,250,0]::numeric[]
   from public.account_balances), 'transfer posts an equal debit and credit');
update public.transactions set status = 'void' where id = '10000000-0000-0000-0000-000000000030';
select pg_temp.assert_ok(
  (select array_agg(balance_minor order by account_id) = array[1000,0,0]::numeric[]
   from public.account_balances), 'void transfer has no balance effect');
update public.transactions set status = 'posted' where id = '10000000-0000-0000-0000-000000000030';

select pg_temp.reject($sql$
  update public.transactions set destination_account_id = account_id
$sql$, '23514');
select pg_temp.reject($sql$
  update public.transactions set destination_account_id = '10000000-0000-0000-0000-000000000012'
$sql$, '23503');
select pg_temp.reject($sql$
  update public.transactions set destination_account_id = '20000000-0000-0000-0000-000000000010'
$sql$, '23503');
select pg_temp.reject($sql$
  insert into public.transactions (kind, currency, amount_minor, account_id, occurred_at, idempotency_key)
  values ('expense', 'USD', 10, '10000000-0000-0000-0000-000000000010', now(),
          '10000000-0000-0000-0000-000000000039')
$sql$, '23505');
select pg_temp.reject('update public.transactions set idempotency_key = null', '42501');
select pg_temp.reject($sql$
  delete from public.financial_accounts where id = '10000000-0000-0000-0000-000000000010'
$sql$, '23503');

insert into public.transactions (id, kind, currency, amount_minor, account_id, occurred_at) values
  ('10000000-0000-0000-0000-000000000031', 'expense', 'USD', 100, '10000000-0000-0000-0000-000000000010', now()),
  ('10000000-0000-0000-0000-000000000032', 'expense', 'USD', 40, '10000000-0000-0000-0000-000000000010', now()),
  ('10000000-0000-0000-0000-000000000033', 'income', 'USD', 50, '10000000-0000-0000-0000-000000000010', now());
insert into public.transaction_splits (transaction_id, kind, position, amount_minor, category_id) values
  ('10000000-0000-0000-0000-000000000031', 'expense', 1, 40, '10000000-0000-0000-0000-000000000020'),
  ('10000000-0000-0000-0000-000000000031', 'expense', 2, 60, '10000000-0000-0000-0000-000000000021');
set constraints all immediate;
set constraints all deferred;
select pg_temp.assert_ok(
  (select balance_minor = 660 from public.account_balances where account_id = '10000000-0000-0000-0000-000000000010'),
  'split detail does not double-count ledger cash');
select pg_temp.reject_deferred('update public.transaction_splits set amount_minor = 1 where position = 1');
select pg_temp.reject_deferred($sql$
  update public.transactions set amount_minor = 200 where id = '10000000-0000-0000-0000-000000000031'
$sql$);
select pg_temp.reject_deferred($sql$
  update public.transactions set category_id = '10000000-0000-0000-0000-000000000020'
  where id = '10000000-0000-0000-0000-000000000031'
$sql$);
select pg_temp.reject($sql$
  update public.transaction_splits set subcategory_id = '10000000-0000-0000-0000-000000000025' where position = 2
$sql$, '23503');
set constraints all immediate;
select pg_temp.reject($sql$
  update public.transaction_splits set category_id = '20000000-0000-0000-0000-000000000020' where position = 2
$sql$, '23503');
set constraints all deferred;

insert into public.budgets (id, name, currency, starts_on, ends_before, limit_minor)
values ('10000000-0000-0000-0000-000000000040', 'Monthly', 'USD', '2026-01-01', '2026-02-01', 100);
insert into public.budget_allocations (budget_id, currency, category_id, amount_minor)
values ('10000000-0000-0000-0000-000000000040', 'USD', '10000000-0000-0000-0000-000000000020', 90);
select pg_temp.reject_deferred($sql$
  insert into public.budget_allocations (budget_id, currency, category_id, amount_minor)
  values ('10000000-0000-0000-0000-000000000040', 'USD', '10000000-0000-0000-0000-000000000021', 11)
$sql$);
select pg_temp.reject_deferred('update public.budgets set limit_minor = 89');
set constraints all immediate;
select pg_temp.reject($sql$
  insert into public.budget_allocations (budget_id, currency, category_id, amount_minor)
  values ('10000000-0000-0000-0000-000000000040', 'JPY', '10000000-0000-0000-0000-000000000021', 1)
$sql$, '23503');
set constraints all deferred;
select pg_temp.reject($sql$
  insert into public.budget_allocations (budget_id, currency, category_id, amount_minor)
  values ('10000000-0000-0000-0000-000000000040', 'USD', '10000000-0000-0000-0000-000000000020', 1)
$sql$, '23505');
select pg_temp.reject($sql$
  update public.budgets set starts_on = ends_before
$sql$, '23514');

insert into public.bills (kind, name, currency, expected_amount_minor, next_due_on, repeat_every, repeat_unit)
values ('subscription', 'Synthetic plan', 'USD', 1500, '2026-02-01', 1, 'month');
select pg_temp.reject('update public.bills set repeat_unit = null', '23514');

insert into public.savings_goals (id, name, currency, target_minor)
values ('10000000-0000-0000-0000-000000000050', 'Synthetic goal', 'USD', 200);
insert into public.goal_contributions (goal_id, currency, amount_minor)
values ('10000000-0000-0000-0000-000000000050', 'USD', 20);
set constraints all immediate;
select pg_temp.reject($sql$
  insert into public.goal_contributions (goal_id, currency, amount_minor)
  values ('10000000-0000-0000-0000-000000000050', 'JPY', 20)
$sql$, '23503');

insert into public.debts (id, kind, name, currency, principal_minor, opened_on)
values ('10000000-0000-0000-0000-000000000060', 'loan', 'Synthetic loan', 'USD', 50, '2026-01-01');
insert into public.debt_repayments (debt_id, transaction_id, currency, principal_minor, interest_minor)
values ('10000000-0000-0000-0000-000000000060', '10000000-0000-0000-0000-000000000032', 'USD', 35, 5);
select pg_temp.reject('update public.debt_repayments set interest_minor = 1', '23503');
select pg_temp.reject($sql$
  update public.transactions set status = 'void' where id = '10000000-0000-0000-0000-000000000032'
$sql$, '23503');
set constraints all deferred;
select pg_temp.reject_deferred('update public.debts set principal_minor = 34');
set constraints all immediate;

select set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000002', true);
do $$
declare relation text;
declare count_rows bigint;
begin
  foreach relation in array array['transaction_subcategories','transactions','transaction_splits',
    'budgets','budget_allocations','bills','savings_goals','goal_contributions','debts','debt_repayments']
  loop
    execute format('select count(*) from public.%I', relation) into count_rows;
    perform pg_temp.assert_ok(count_rows = 0, relation || ' owner isolation');
  end loop;
end;
$$;

reset role;
delete from auth.users where id = '10000000-0000-0000-0000-000000000001';
select pg_temp.assert_ok(
  (select count(*) = 1 from public.financial_accounts)
  and (select count(*) = 1 from public.profiles)
  and (select count(*) = 0 from public.transactions)
  and (select count(*) = 0 from public.debt_repayments), 'Auth deletion cascades only to its owner');
rollback;
