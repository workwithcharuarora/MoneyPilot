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
select public.save_budget(gen_random_uuid(),null,'CAD','February',200,'2026-02-01','2026-03-01','month',80::smallint,false,
 '[{"category_id":"10000000-0000-0000-0000-000000000020","amount_minor":"85"}]');
insert into public.transactions(kind,currency,amount_minor,account_id,occurred_at,status)
select 'expense','CAD',100,'10000000-0000-0000-0000-000000000010',d::timestamptz,s
from (values ('2026-02-01 UTC','posted'),('2026-03-01 UTC','posted'),('2026-02-10 UTC','pending')) t(d,s);
select pg_temp.assert_ok((select spending='{"10000000-0000-0000-0000-000000000020":"75","10000000-0000-0000-0000-000000000021":"25","other":"100"}'::jsonb
 and allocations->>'10000000-0000-0000-0000-000000000020'='85' from public.budget_progress),'split and UTC boundaries');

insert into public.bills(kind,name,currency,expected_amount_minor,next_due_on,repeat_unit,repeat_every)
values ('subscription','Stream','CAD',100,'2026-01-31','month',1) returning id as bill \gset
insert into public.bill_payments(bill_id,due_on,transaction_id) values (:'bill','2026-01-31',:'entry_id');
insert into public.bill_payments(bill_id,due_on,transaction_id) values (:'bill','2026-02-28',:'entry_id') on conflict do nothing;
select pg_temp.assert_ok((select next_due_on='2026-02-28' from public.bills),'duplicate cannot advance');
do $$
begin
  begin
    insert into public.bill_payments(bill_id,due_on,transaction_id)
      select b.id,b.next_due_on,t.id from public.bills b,public.transactions t where t.status='pending';
    raise exception 'pending accepted';
  exception when raise_exception then if sqlerrm <> 'unmatched_expense' then raise; end if;
  end;
  begin
    update public.transactions set status='void' where id in(select transaction_id from public.bill_payments);
    raise exception 'voided linked expense';
  exception when foreign_key_violation then null;
  end;
end $$;
insert into public.bill_payments(bill_id,due_on,transaction_id)
 select :'bill','2026-02-28',id from public.transactions where occurred_at='2026-02-01 UTC';
select pg_temp.assert_ok((select next_due_on='2026-03-31' from public.bills),'month-end restored');
insert into public.savings_goals(name,currency,target_minor) values ('Reserve','CAD',500) returning id as goal \gset
insert into public.goal_contributions(goal_id,currency,amount_minor,idempotency_key)
 values (:'goal','CAD',100,gen_random_uuid());
insert into public.goal_contributions(goal_id,currency,amount_minor,idempotency_key)
 select goal_id,currency,amount_minor,idempotency_key from public.goal_contributions on conflict do nothing;
select pg_temp.assert_ok((select count(*)=1 from public.goal_contributions),'contribution retry');
select pg_temp.assert_ok((select balance_minor=700 from public.account_balances where account_id='10000000-0000-0000-0000-000000000010'),'ledger unchanged');
-- Invalid contributions cannot be attached to a goal in another currency.
do $$
begin
  begin
    insert into public.goal_contributions(goal_id,currency,amount_minor)
      select id,'USD',1 from public.savings_goals;
    raise exception 'wrong currency accepted';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.goal_contributions(goal_id,currency,amount_minor)
      select id,currency,0 from public.savings_goals;
    raise exception 'zero accepted';
  exception when check_violation then null; end;
end $$;
update public.goal_contributions set amount_minor=150;
select pg_temp.assert_ok((select sum(amount_minor)=150 from public.goal_contributions),'edited contribution');
delete from public.goal_contributions;
select pg_temp.assert_ok(not exists(select from public.goal_contributions),'removed contribution');
insert into public.goal_contributions(goal_id,currency,amount_minor) values (:'goal','CAD',50);

-- Exercise the database advancement path, including one-time retirement.
do $$
declare
  fixture record;
  bill uuid;
  txn uuid;
begin
  for fixture in select * from (values
    ('day',date '2024-02-29',date '2024-03-01'),
    ('week',date '2024-02-29',date '2024-03-07'),
    ('year',date '2024-02-29',date '2025-02-28'),
    (null,date '2024-02-29',null)) as cases(unit,due,expected)
  loop
    insert into public.bills(kind,name,currency,expected_amount_minor,next_due_on,repeat_unit,repeat_every)
      values ('bill','Fixture','CAD',42,fixture.due,fixture.unit,case when fixture.unit is not null then 1 end)
      returning id into bill;
    insert into public.transactions(kind,currency,amount_minor,account_id,occurred_at)
      values ('expense','CAD',42,'10000000-0000-0000-0000-000000000010',fixture.due)
      returning id into txn;
    insert into public.bill_payments(bill_id,due_on,transaction_id) values (bill,fixture.due,txn);
    perform pg_temp.assert_ok((select (next_due_on is not distinct from fixture.expected)
      and (archived_at is not null)=(fixture.unit is null) from public.bills where id=bill),'schedule advancement');
  end loop;
end $$;
set constraints all immediate;
select set_config('test.goal',:'goal',true),set_config('test.bill',:'bill',true),set_config('test.tx',:'entry_id',true);
set local request.jwt.claim.sub = '20000000-0000-0000-0000-000000000002';
select pg_temp.assert_ok(not exists(select from public.bill_payments) and not exists(select from public.budget_progress)
 and not exists(select from public.goal_contributions),'isolated reads');
do $$
begin
  begin
    insert into public.goal_contributions(goal_id,currency,amount_minor) values(current_setting('test.goal')::uuid,'CAD',1);
    raise exception 'foreign goal accepted';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.bill_payments(bill_id,due_on,transaction_id)
      values(current_setting('test.bill')::uuid,'2026-03-31',current_setting('test.tx')::uuid);
    raise exception 'foreign bill accepted';
  exception when no_data_found then null; end;
end $$;
rollback;
