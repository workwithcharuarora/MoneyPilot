begin;
alter table public.budgets
  add column cadence text not null default 'custom' check(cadence in ('month','week','custom')),
  add column warning_pct smallint not null default 80 check(warning_pct between 1 and 100),
  add column rollover boolean not null default false;
grant insert(cadence,warning_pct,rollover), update(cadence,warning_pct,rollover)
  on public.budgets to authenticated;

-- Replace allocations and the versioned header together under the caller's RLS.
create function public.save_budget(p_id uuid,p_version timestamptz,p_currency text,p_name text,
  p_limit bigint,p_start date,p_end date,p_cadence text,p_warning smallint,p_roll boolean,p_items jsonb)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_version is null then
    insert into public.budgets(id,currency,name,limit_minor,starts_on,ends_before,cadence,warning_pct,rollover)
      values(p_id,p_currency,p_name,p_limit,p_start,p_end,p_cadence,p_warning,p_roll);
  else
    update public.budgets set name=p_name,limit_minor=p_limit,starts_on=p_start,
      ends_before=p_end,cadence=p_cadence,warning_pct=p_warning,rollover=p_roll
      where id=p_id and updated_at=p_version and currency=p_currency and archived_at is null;
    if not found then raise exception 'stale_budget'; end if;
    delete from public.budget_allocations where budget_id=p_id;
  end if;
  insert into public.budget_allocations(budget_id,currency,category_id,amount_minor)
    select p_id,p_currency,category_id,amount_minor
    from jsonb_to_recordset(p_items) as x(category_id uuid,amount_minor bigint);
end $$;
revoke all on function public.save_budget from public,anon;
grant execute on function public.save_budget to authenticated;

create view public.budget_progress with (security_invoker=true) as
select b.*, lower(btrim(b.name)) as match_name,
  coalesce((select jsonb_object_agg(coalesce(s.category_id::text,'other'),s.total::text)
    from (
      select coalesce(x.category_id,t.category_id) category_id,
        sum(coalesce(x.amount_minor,t.amount_minor)) total
      from public.transactions t left join public.transaction_splits x
        on (x.user_id,x.transaction_id)=(t.user_id,t.id)
      where t.user_id=b.user_id and t.currency=b.currency and t.kind='expense' and t.status='posted'
        and t.occurred_at >= (b.starts_on::timestamp at time zone 'UTC')
        and t.occurred_at < (b.ends_before::timestamp at time zone 'UTC')
      group by 1
    ) s),'{}') as spending,
  coalesce((select jsonb_object_agg(a.category_id,a.amount_minor::text)
    from public.budget_allocations a where (a.user_id,a.budget_id)=(b.user_id,b.id)),'{}') as allocations
from public.budgets b;
revoke all on public.budget_progress from public,anon,authenticated;
grant select on public.budget_progress to authenticated;

alter table public.bills add column anchor_day smallint check(anchor_day between 1 and 31);
grant update(anchor_day) on public.bills to authenticated;
create table public.bill_payments (
  user_id uuid not null default auth.uid(),
  id uuid not null default gen_random_uuid(),
  bill_id uuid not null,
  due_on date not null,
  transaction_id uuid not null,
  currency text not null,
  amount_minor bigint not null,
  kind text not null,
  recurring boolean not null,
  paid_at timestamptz not null default now(),
  expense text generated always as ('expense'::text) stored,
  posted text generated always as ('posted'::text) stored,
  primary key(user_id,id),
  unique(user_id,bill_id,due_on),
  unique(user_id,transaction_id),
  foreign key(user_id,bill_id) references public.bills(user_id,id),
  foreign key(user_id,transaction_id,expense,currency,posted,amount_minor)
    references public.transactions(user_id,id,kind,currency,status,amount_minor)
);
alter table public.bill_payments enable row level security;
revoke all on public.bill_payments from public,anon,authenticated;
grant select,insert(bill_id,due_on,transaction_id) on public.bill_payments to authenticated;
create policy own_read on public.bill_payments for select to authenticated using(user_id=(select auth.uid()));
create policy own_payment on public.bill_payments for insert to authenticated with check(user_id=(select auth.uid()));

create function moneypilot_private.record_payment() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  b public.bills;
begin
  select * into strict b from public.bills where user_id=new.user_id and id=new.bill_id
    and archived_at is null and next_due_on=new.due_on for update;
  perform 1 from public.transactions where user_id=new.user_id and id=new.transaction_id
    and kind='expense' and status='posted' and currency=b.currency
    and amount_minor=b.expected_amount_minor and (b.account_id is null or account_id=b.account_id)
    for share;
  if not found then raise exception 'unmatched_expense'; end if;
  new.currency:=b.currency;
  new.amount_minor:=b.expected_amount_minor;
  new.kind:=b.kind;
  new.recurring:=b.repeat_unit is not null;
  return new;
end $$;

-- An ignored unique conflict must never advance the schedule.
create function moneypilot_private.advance_payment() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  b public.bills;
  d date;
  anchor integer;
begin
  select * into strict b from public.bills where user_id=new.user_id and id=new.bill_id
    and next_due_on=new.due_on;
  anchor:=coalesce(b.anchor_day,extract(day from new.due_on)::integer);
  case b.repeat_unit
    when 'day' then d:=new.due_on+b.repeat_every;
    when 'week' then d:=new.due_on+7*b.repeat_every;
    when 'month','year' then
      d:=date_trunc('month',new.due_on::timestamp)::date +
        make_interval(months=>b.repeat_every*case b.repeat_unit when 'year' then 12 else 1 end);
      d:=least(d+anchor-1,(d+interval '1 month')::date-1);
    else d:=null;
  end case;
  update public.bills set next_due_on=d,anchor_day=anchor,
    archived_at=case when d is null then now() end
    where user_id=new.user_id and id=b.id;
  return new;
end $$;
revoke all on function moneypilot_private.record_payment from public,anon,authenticated;
create trigger verify_payment before insert on public.bill_payments
  for each row execute function moneypilot_private.record_payment();
revoke all on function moneypilot_private.advance_payment from public,anon,authenticated;
create trigger advance_payment after insert on public.bill_payments
  for each row execute function moneypilot_private.advance_payment();
commit;
