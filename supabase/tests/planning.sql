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
select public.save_budget(gen_random_uuid(),null,'Monthly','CAD','2026-01-01','2026-02-01',
  500,80::smallint,false,'month','[{"category_id":"10000000-0000-0000-0000-000000000020","amount_minor":"400"}]');
select pg_temp.assert_ok((select count(*)=1 from public.budget_allocations where currency='CAD'),'allocation saved');

insert into public.bills(id,name,kind,currency,expected_amount_minor,next_due_on,repeat_every,repeat_unit)
values ('30000000-0000-0000-0000-000000000001','Streaming','subscription','CAD',100,'2028-01-31',1,'month');
do $$
declare
 bill uuid:='30000000-0000-0000-0000-000000000001';
 expense uuid;
 due date;
begin
 insert into public.transactions(kind,account_id,currency,amount_minor,occurred_at,category_id,status)
 values ('expense','10000000-0000-0000-0000-000000000010','CAD',100,now(),'10000000-0000-0000-0000-000000000020','pending')
 returning id into expense;
 begin
  insert into public.bill_payments(bill_id,due_on,transaction_id) values(bill,'2028-01-31',expense);
  raise exception 'Pending payment accepted';
 exception when check_violation then null; end;
 foreach due in array array[date '2028-01-31',date '2028-02-29'] loop
  insert into public.transactions(kind,account_id,currency,amount_minor,occurred_at,category_id)
  values ('expense','10000000-0000-0000-0000-000000000010','CAD',100,due,'10000000-0000-0000-0000-000000000020')
  returning id into expense;
  insert into public.bill_payments(bill_id,due_on,transaction_id) values(bill,due,expense);
  begin
   insert into public.bill_payments(bill_id,due_on,transaction_id)
   select bill,next_due_on,expense from public.bills where id=bill;
   raise exception 'Duplicate expense accepted';
  exception when unique_violation then null; end;
 end loop;
 perform pg_temp.assert_ok((select next_due_on='2028-03-31' from public.bills where id=bill),'restores anchor');
end $$;
insert into public.savings_goals(name,target_minor,currency) values('House',500,'CAD') returning id as goal \gset
insert into public.goal_contributions(goal_id,amount_minor,currency) values(:'goal',200,'CAD');
do $$
declare
 goal uuid;
 token uuid:=gen_random_uuid();
begin
 select id into strict goal from public.savings_goals where name='House' and currency='CAD';
 insert into public.goal_contributions(goal_id,amount_minor,currency,idempotency_key) values(goal,50,'CAD',token);
 begin
  insert into public.goal_contributions(goal_id,amount_minor,currency,idempotency_key) values(goal,50,'CAD',token);
  raise exception 'Duplicate contribution accepted';
 exception when unique_violation then null; end;
 begin
  insert into public.goal_contributions(goal_id,amount_minor,currency) values(goal,50,'USD');
  raise exception 'Wrong currency accepted';
 exception when foreign_key_violation then null; end;
end $$;
set constraints all immediate;
set local request.jwt.claim.sub='20000000-0000-0000-0000-000000000002';
select pg_temp.assert_ok(not exists(select from public.bill_payments),'payment privacy');
select pg_temp.assert_ok(not exists(select from public.goal_contributions),'savings privacy');
do $$
begin
 begin
  insert into public.bill_payments(bill_id,due_on,transaction_id)
  values('30000000-0000-0000-0000-000000000001','2028-03-31',gen_random_uuid());
  raise exception 'Cross owner payment accepted';
 exception when foreign_key_violation or no_data_found then null; end;
end $$;
rollback;
