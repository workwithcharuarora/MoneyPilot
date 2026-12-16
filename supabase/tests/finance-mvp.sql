begin;

create function pg_temp.assert_ok(condition boolean, label text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then raise exception 'Assertion failed: %', label; end if;
end;
$$;

insert into auth.users (id) values ('20000000-0000-0000-0000-000000000002');
set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
insert into public.financial_accounts (id, name, kind, currency, opening_balance_minor) values
  ('10000000-0000-0000-0000-000000000010', 'Fixture cash', 'cash', 'CAD', 1000),
  ('10000000-0000-0000-0000-000000000011', 'Fixture savings', 'savings', 'CAD', 0);
insert into public.transaction_categories (id, kind, name) values
  ('10000000-0000-0000-0000-000000000020', 'expense', 'Food'),
  ('10000000-0000-0000-0000-000000000021', 'expense', 'Other');

select public.save_finance_transaction(
  null, null, '10000000-0000-0000-0000-000000000039', 'expense',
  '10000000-0000-0000-0000-000000000010', null, 'CAD', 100, '2026-02-02', 'Split fixture', null, null,
  '[{"amount":"75","category":"10000000-0000-0000-0000-000000000020"},{"amount":"25","category":"10000000-0000-0000-0000-000000000021"}]'
) as entry_id \gset
select pg_temp.assert_ok(public.save_finance_transaction(
  null, null, '10000000-0000-0000-0000-000000000039', 'expense',
  '10000000-0000-0000-0000-000000000010', null, 'CAD', 100, '2026-02-02', 'Split fixture', null, null,
  '[{"amount":"75","category":"10000000-0000-0000-0000-000000000020"},{"amount":"25","category":"10000000-0000-0000-0000-000000000021"}]'
) = :'entry_id', 'identical retry preserves ID');
select pg_temp.assert_ok((select count(*) = 1 from public.transactions), 'retry preserves one ledger entry');

do $$
begin
  begin
    perform public.save_finance_transaction(null, null, gen_random_uuid(), 'expense',
      '10000000-0000-0000-0000-000000000010', null, 'CAD', 100, '2026-02-02', 'Invalid split', null, null,
      '[{"amount":"75","category":"10000000-0000-0000-0000-000000000020"}]');
    set constraints all immediate;
    raise exception 'Invalid split succeeded';
  exception when check_violation then null;
  end;
end;
$$;
select pg_temp.assert_ok((select count(*) = 1 from public.transactions), 'invalid split rolled back header');
select pg_temp.assert_ok((select count(*) = 2 from public.transaction_splits), 'invalid split rolled back details');

select updated_at as version from public.transactions where id = :'entry_id' \gset
select public.save_finance_transaction(
  :'entry_id', :'version', null, 'expense', '10000000-0000-0000-0000-000000000010', null,
  'CAD', 100, '2026-02-02', 'Updated fixture', null, null,
  '[{"amount":"100","category":"10000000-0000-0000-0000-000000000021"}]'
);
select public.save_finance_transaction(
  null, null, gen_random_uuid(), 'transfer',
  '10000000-0000-0000-0000-000000000010', '10000000-0000-0000-0000-000000000011',
  'CAD', 50, '2026-02-02', 'Transfer fixture', null, null, '[]'
);
set constraints all immediate;
select pg_temp.assert_ok((select balance_minor = 850 from public.account_balances
  where account_id = '10000000-0000-0000-0000-000000000010'), 'account balance');
select public.finance_dashboard('2026-02-01', '2026-03-01') as report \gset
select pg_temp.assert_ok(:'report'::jsonb -> 'monthly' -> 0 ->> 'expense' = '100', 'transfer excluded from period spending');
select pg_temp.assert_ok(:'report'::jsonb -> 'spending' -> 0 ->> 'category' = 'Other', 'dashboard uses current split category');

set local request.jwt.claim.sub = '20000000-0000-0000-0000-000000000002';
select pg_temp.assert_ok(public.finance_dashboard('2026-02-01', '2026-03-01') = '{"monthly":[],"spending":[]}'::jsonb, 'another user receives no totals');
do $$
begin
  begin
    perform public.save_finance_transaction(null, null, gen_random_uuid(), 'income',
      '10000000-0000-0000-0000-000000000010', null, 'CAD', 100, '2026-02-02', null, null, null, '[]');
    raise exception 'Cross-user write succeeded';
  exception when check_violation then null;
  end;
end;
$$;

reset role;
set local role anon;
do $$
begin
  begin
    perform public.finance_dashboard('2026-02-01', '2026-03-01');
    raise exception 'Anonymous dashboard succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;
