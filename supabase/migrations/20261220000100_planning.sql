begin;
alter table public.budgets
 add column warning_pct smallint not null default 80 check(warning_pct between 1 and 100),
 add column rollover boolean not null default false,
 add column period text not null default 'custom' check(period in ('month','week','custom'));
grant insert(warning_pct,rollover,period), update(warning_pct,rollover,period) on public.budgets to authenticated;

create function public.save_budget(p_id uuid,p_version timestamptz,p_name text,p_currency text,
 p_start date,p_end date,p_limit bigint,p_warning smallint,p_roll boolean,p_period text,p_lines jsonb)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if p_version is null then
  insert into public.budgets(id,name,currency,starts_on,ends_before,limit_minor,warning_pct,rollover,period)
  values(p_id,p_name,p_currency,p_start,p_end,p_limit,p_warning,p_roll,p_period);
 else
  update public.budgets set name=p_name,starts_on=p_start,ends_before=p_end,limit_minor=p_limit,
   warning_pct=p_warning,rollover=p_roll,period=p_period
   where id=p_id and user_id=auth.uid() and updated_at=p_version and currency=p_currency and archived_at is null;
  if not found then raise exception 'Refresh budget'; end if;
  delete from public.budget_allocations where budget_id=p_id and user_id=auth.uid();
 end if;
 insert into public.budget_allocations(budget_id,currency,category_id,amount_minor)
 select p_id,p_currency,category_id,amount_minor from jsonb_to_recordset(p_lines) as x(category_id uuid,amount_minor bigint);
end $$;
revoke all on function public.save_budget from public,anon;
grant execute on function public.save_budget to authenticated;

alter table public.bills add column schedule_anchor date check(isfinite(schedule_anchor));
grant insert(schedule_anchor),update(schedule_anchor) on public.bills to authenticated;
create table public.bill_payments(
 user_id uuid not null default auth.uid(),
 bill_id uuid not null,
 due_on date not null,
 transaction_id uuid not null,
 paid_at timestamptz not null default now(),
 primary key(user_id,bill_id,due_on),
 unique(user_id,transaction_id),
 foreign key(user_id,bill_id) references public.bills(user_id,id) on delete cascade,
 foreign key(user_id,transaction_id) references public.transactions(user_id,id) on delete cascade
);
alter table public.bill_payments enable row level security;
revoke all on public.bill_payments from public,anon,authenticated;
grant select,insert(bill_id,due_on,transaction_id) on public.bill_payments to authenticated;
create policy owner_read on public.bill_payments for select to authenticated using(user_id=(select auth.uid()));
create policy owner_add on public.bill_payments for insert to authenticated with check(user_id=(select auth.uid()));

create function moneypilot_private.verify_payment() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 b public.bills%rowtype;
 anchor date;
 following date;
 months int;
begin
 select * into strict b from public.bills where user_id=auth.uid() and id=new.bill_id
  and archived_at is null and next_due_on=new.due_on for update;
 perform 1 from public.transactions where user_id=b.user_id and id=new.transaction_id
  and status='posted' and kind='expense' and currency=b.currency
  and (b.account_id is null or account_id=b.account_id) for share;
 if not found then raise check_violation using message='Invalid expense'; end if;
 anchor:=coalesce(b.schedule_anchor,b.next_due_on);
 if b.repeat_unit in ('month','year') then
  months:=(extract(year from new.due_on)-extract(year from anchor))*12+
   extract(month from new.due_on)-extract(month from anchor)+b.repeat_every*
   case when b.repeat_unit='year' then 12 else 1 end;
  following:=(anchor+make_interval(months=>months))::date;
 elsif b.repeat_unit is not null then
  following:=new.due_on+b.repeat_every*case when b.repeat_unit='week' then 7 else 1 end;
 end if;
 update public.bills set schedule_anchor=anchor,next_due_on=following,
  archived_at=case when following is null then now() end
  where user_id=b.user_id and id=b.id;
 return new;
end $$;
create trigger reconcile after insert on public.bill_payments
 for each row execute function moneypilot_private.verify_payment();
commit;
