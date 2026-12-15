begin;

create function public.save_finance_transaction(
  p_id uuid, p_version timestamptz, p_key uuid, p_kind text, p_account uuid,
  p_destination uuid, p_currency text, p_amount bigint, p_date date, p_description text,
  p_category uuid, p_subcategory uuid, p_splits jsonb
) returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  entry public.transactions%rowtype;
  result_id uuid;
  original_splits jsonb;
  requested_splits jsonb;
begin
  if owner_id is null then raise insufficient_privilege; end if;
  if p_splits is null or jsonb_typeof(p_splits) <> 'array' then
    raise check_violation using message = 'Invalid splits';
  end if;
  if jsonb_array_length(p_splits) > 50 or p_date is null or not isfinite(p_date)
      or (p_kind = 'transfer' and jsonb_array_length(p_splits) > 0) then
    raise check_violation using message = 'Invalid transaction';
  end if;

  select coalesce(jsonb_agg(jsonb_build_array(s.amount, s.category, s.subcategory) order by s.position), '[]'::jsonb)
  into requested_splits
  from rows from (jsonb_to_recordset(p_splits) as (amount bigint, category uuid, subcategory uuid))
  with ordinality as s(amount, category, subcategory, position);

  if p_id is null then
    if p_key is null then raise check_violation using message = 'Retry key required'; end if;
    -- Serialize retries of the same key so a lost response cannot create a second entry.
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text || p_key::text, 0));
    select * into entry from public.transactions where user_id = owner_id and idempotency_key = p_key;
    if found then
      select coalesce(jsonb_agg(jsonb_build_array(amount_minor, category_id, subcategory_id) order by position), '[]'::jsonb)
      into original_splits from public.transaction_splits where user_id = owner_id and transaction_id = entry.id;
      if row(entry.kind, entry.account_id, entry.destination_account_id, entry.currency, entry.amount_minor,
        (entry.occurred_at at time zone 'UTC')::date, entry.description, entry.category_id, entry.subcategory_id, original_splits)
        is distinct from row(p_kind, p_account, p_destination, p_currency, p_amount, p_date, p_description,
          p_category, p_subcategory, requested_splits) then
        raise unique_violation using message = 'Retry key belongs to a different transaction';
      end if;
      return entry.id;
    end if;
  else
    select * into entry from public.transactions where user_id = owner_id and id = p_id for update;
    if not found or entry.updated_at is distinct from p_version or entry.status = 'void'
        or entry.currency is distinct from p_currency then
      raise sqlstate 'PT409' using message = 'Transaction changed or unavailable';
    end if;
  end if;

  perform 1 from public.financial_accounts
  where user_id = owner_id and id in (p_account, p_destination)
    and archived_at is null and currency = p_currency
  order by id for share;
  if (select count(*) from public.financial_accounts where user_id = owner_id
      and id in (p_account, p_destination) and archived_at is null and currency = p_currency)
      <> (case when p_kind = 'transfer' then 2 else 1 end) then
    raise check_violation using message = 'Select active accounts with matching currencies';
  end if;

  if p_id is null then
    insert into public.transactions (kind, account_id, destination_account_id, currency,
      amount_minor, occurred_at, description, category_id, subcategory_id, idempotency_key)
    values (p_kind, p_account, p_destination, p_currency, p_amount, p_date::timestamp at time zone 'UTC',
      p_description, p_category, p_subcategory, p_key)
    returning id into result_id;
  else
    delete from public.transaction_splits where user_id = owner_id and transaction_id = p_id;
    update public.transactions set kind = p_kind, account_id = p_account,
      destination_account_id = p_destination, amount_minor = p_amount,
      occurred_at = case when (entry.occurred_at at time zone 'UTC')::date = p_date
        then entry.occurred_at else p_date::timestamp at time zone 'UTC' end,
      description = p_description,
      category_id = p_category, subcategory_id = p_subcategory
    where user_id = owner_id and id = p_id returning id into result_id;
  end if;

  insert into public.transaction_splits (transaction_id, kind, position, amount_minor, category_id, subcategory_id)
  select result_id, p_kind, s.position, s.amount, s.category, s.subcategory
  from rows from (jsonb_to_recordset(p_splits) as (amount bigint, category uuid, subcategory uuid))
  with ordinality as s(amount, category, subcategory, position);

  return result_id;
end;
$$;

create function public.finance_dashboard(p_start date, p_end date)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  result jsonb;
begin
  if owner_id is null then raise insufficient_privilege; end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_end <= p_start or p_end - p_start > 366 then
    raise check_violation using message = 'Select a period of at most 366 days';
  end if;
  with posted as materialized (
    select t.id, t.kind, t.currency, t.amount_minor, t.category_id,
      date_trunc('month', t.occurred_at at time zone 'UTC')::date as month
    from public.transactions t
    where t.user_id = owner_id and t.status = 'posted' and t.kind in ('income','expense')
      and t.occurred_at >= p_start::timestamp at time zone 'UTC'
      and t.occurred_at < p_end::timestamp at time zone 'UTC'
  ), monthly as (
    select month, currency,
      coalesce(sum(amount_minor) filter (where kind = 'income'), 0)::text as income,
      coalesce(sum(amount_minor) filter (where kind = 'expense'), 0)::text as expense
    from posted group by month, currency
  ), expense_pieces as (
    select p.currency, case when s.id is null then p.category_id else s.category_id end as category_id,
      coalesce(s.amount_minor, p.amount_minor) as amount_minor
    from posted p left join public.transaction_splits s on s.user_id = owner_id and s.transaction_id = p.id
    where p.kind = 'expense'
  ), spending as (
    select e.currency, e.category_id, coalesce(c.name, 'Uncategorized') as category,
      sum(e.amount_minor)::text as amount
    from expense_pieces e left join public.transaction_categories c on c.user_id = owner_id and c.id = e.category_id
    group by e.currency, e.category_id, c.name
  )
  select jsonb_build_object(
    'monthly', coalesce((select jsonb_agg(to_jsonb(m) order by m.month, m.currency) from monthly m), '[]'::jsonb),
    'spending', coalesce((select jsonb_agg(to_jsonb(s) order by s.amount::numeric desc) from spending s), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.save_finance_transaction(uuid,timestamptz,uuid,text,uuid,uuid,text,bigint,date,text,uuid,uuid,jsonb)
from public, anon, authenticated;
revoke all on function public.finance_dashboard(date,date) from public, anon, authenticated;
grant execute on function public.save_finance_transaction(uuid,timestamptz,uuid,text,uuid,uuid,text,bigint,date,text,uuid,uuid,jsonb)
to authenticated;
grant execute on function public.finance_dashboard(date,date) to authenticated;

commit;
