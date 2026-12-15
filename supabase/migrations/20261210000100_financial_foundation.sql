begin;
set local search_path = pg_catalog, public;

create schema moneypilot_private;
revoke all on schema moneypilot_private from public, anon, authenticated;

create table public.currencies (
  code text primary key check (code ~ '^[A-Z]{3}$'),
  minor_units smallint not null check (minor_units between 0 and 4)
);

insert into public.currencies (code, minor_units) values
  ('AED',2), ('AUD',2), ('BHD',3), ('BRL',2), ('CAD',2), ('CHF',2),
  ('CLP',0), ('CNY',2), ('COP',2), ('CZK',2), ('DKK',2), ('EGP',2),
  ('EUR',2), ('GBP',2), ('GHS',2), ('HKD',2), ('HUF',2), ('IDR',2),
  ('ILS',2), ('INR',2), ('ISK',0), ('JPY',0), ('KES',2), ('KRW',0),
  ('KWD',3), ('MAD',2), ('MXN',2), ('MYR',2), ('NGN',2), ('NOK',2),
  ('NZD',2), ('OMR',3), ('PEN',2), ('PHP',2), ('PKR',2), ('PLN',2),
  ('QAR',2), ('RON',2), ('SAR',2), ('SEK',2), ('SGD',2), ('THB',2),
  ('TND',3), ('TRY',2), ('TWD',2), ('UAH',2), ('USD',2), ('VND',0),
  ('XAF',0), ('XOF',0), ('ZAR',2);

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(btrim(display_name)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_preferences (
  user_id uuid primary key references public.profiles on delete cascade,
  reporting_currency text references public.currencies,
  time_zone text not null default 'UTC' check (char_length(btrim(time_zone)) between 1 and 128),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.financial_accounts (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  kind text not null check (kind in ('cash','checking','savings','credit','investment','other')),
  currency text not null references public.currencies,
  opening_balance_minor bigint not null default 0
    check (opening_balance_minor between -9007199254740991 and 9007199254740991),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id, currency)
);

create unique index financial_accounts_active_name on public.financial_accounts
  (user_id, lower(btrim(name))) where archived_at is null;

create table public.transaction_categories (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  kind text not null check (kind in ('income','expense')),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id, kind)
);

create unique index transaction_categories_active_name on public.transaction_categories
  (user_id, kind, lower(btrim(name))) where archived_at is null;

create table public.transaction_subcategories (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  category_id uuid not null,
  kind text not null,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (user_id, category_id, kind) references public.transaction_categories (user_id, id, kind),
  unique (user_id, category_id, id)
);

create unique index transaction_subcategories_active_name on public.transaction_subcategories
  (user_id, category_id, lower(btrim(name))) where archived_at is null;

create table public.transactions (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  kind text not null check (kind in ('income','expense','transfer')),
  currency text not null references public.currencies,
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  account_id uuid not null,
  destination_account_id uuid,
  category_id uuid,
  subcategory_id uuid,
  status text not null default 'posted' check (status in ('pending','posted','void')),
  occurred_at timestamptz not null check (isfinite(occurred_at)),
  description text check (char_length(description) <= 1000),
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (kind = 'transfer' and destination_account_id is not null and destination_account_id <> account_id
      and category_id is null and subcategory_id is null)
    or (kind <> 'transfer' and destination_account_id is null)
  ),
  check (subcategory_id is null or category_id is not null),
  foreign key (user_id, account_id, currency) references public.financial_accounts (user_id, id, currency),
  foreign key (user_id, destination_account_id, currency) references public.financial_accounts (user_id, id, currency),
  foreign key (user_id, category_id, kind) references public.transaction_categories (user_id, id, kind),
  foreign key (user_id, category_id, subcategory_id)
    references public.transaction_subcategories (user_id, category_id, id),
  unique (user_id, id, kind),
  unique (user_id, id, kind, currency, status, amount_minor),
  unique (user_id, idempotency_key)
);

create index transactions_timeline on public.transactions (user_id, occurred_at desc, id);
create index transactions_source on public.transactions (user_id, account_id, currency, occurred_at);
create index transactions_destination on public.transactions
  (user_id, destination_account_id, currency, occurred_at) where destination_account_id is not null;
create index transactions_category on public.transactions (user_id, category_id, subcategory_id)
  where category_id is not null;

create table public.transaction_splits (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  transaction_id uuid not null,
  kind text not null check (kind in ('income','expense')),
  position smallint not null check (position > 0),
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  category_id uuid not null,
  subcategory_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (user_id, transaction_id, kind) references public.transactions (user_id, id, kind) on delete cascade,
  foreign key (user_id, category_id, kind) references public.transaction_categories (user_id, id, kind),
  foreign key (user_id, category_id, subcategory_id)
    references public.transaction_subcategories (user_id, category_id, id),
  unique (user_id, transaction_id, position)
);

create index transaction_splits_category on public.transaction_splits (user_id, category_id, subcategory_id);

create table public.budgets (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  currency text not null references public.currencies,
  starts_on date not null,
  ends_before date not null,
  limit_minor bigint not null check (limit_minor between 1 and 9007199254740991),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (isfinite(starts_on) and isfinite(ends_before) and starts_on < ends_before),
  unique (user_id, id, currency)
);

create unique index budgets_period_name on public.budgets
  (user_id, currency, lower(btrim(name)), starts_on, ends_before);
create index budgets_by_period on public.budgets (user_id, starts_on, ends_before);

create table public.budget_allocations (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  budget_id uuid not null,
  currency text not null references public.currencies,
  category_id uuid not null,
  category_kind text generated always as ('expense') stored,
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (user_id, budget_id, currency) references public.budgets (user_id, id, currency) on delete cascade,
  foreign key (user_id, category_id, category_kind) references public.transaction_categories (user_id, id, kind),
  unique (user_id, budget_id, category_id)
);

create index budget_allocations_category on public.budget_allocations (user_id, category_id);

create table public.bills (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  kind text not null check (kind in ('bill','subscription')),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  currency text not null references public.currencies,
  expected_amount_minor bigint not null check (expected_amount_minor between 1 and 9007199254740991),
  account_id uuid,
  category_id uuid,
  category_kind text generated always as ('expense') stored,
  next_due_on date check (isfinite(next_due_on)),
  repeat_every smallint,
  repeat_unit text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (repeat_every is null and repeat_unit is null and kind = 'bill')
    or (repeat_every is not null and repeat_every > 0
      and repeat_unit is not null and repeat_unit in ('day','week','month','year'))
  ),
  check (archived_at is not null or next_due_on is not null),
  foreign key (user_id, account_id, currency) references public.financial_accounts (user_id, id, currency),
  foreign key (user_id, category_id, category_kind) references public.transaction_categories (user_id, id, kind)
);

create index bills_due on public.bills (user_id, next_due_on) where archived_at is null;
create index bills_account on public.bills (user_id, account_id) where account_id is not null;
create index bills_category on public.bills (user_id, category_id) where category_id is not null;

create table public.savings_goals (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  currency text not null references public.currencies,
  target_minor bigint not null check (target_minor between 1 and 9007199254740991),
  target_on date check (isfinite(target_on)),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id, currency)
);

create table public.goal_contributions (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  goal_id uuid not null,
  currency text not null references public.currencies,
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  contributed_at timestamptz not null default now() check (isfinite(contributed_at)),
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (user_id, goal_id, currency) references public.savings_goals (user_id, id, currency),
  unique (user_id, idempotency_key)
);

create index goal_contributions_by_goal on public.goal_contributions (user_id, goal_id, contributed_at);

create table public.debts (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  kind text not null check (kind in ('loan','credit','other')),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  currency text not null references public.currencies,
  principal_minor bigint not null check (principal_minor between 1 and 9007199254740991),
  annual_rate_basis_points integer check (annual_rate_basis_points >= 0),
  opened_on date not null check (isfinite(opened_on)),
  due_on date check (isfinite(due_on) and due_on >= opened_on),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id, currency)
);

create table public.debt_repayments (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  primary key (user_id, id),
  debt_id uuid not null,
  transaction_id uuid not null,
  currency text not null references public.currencies,
  principal_minor bigint not null check (principal_minor between 0 and 9007199254740991),
  interest_minor bigint not null default 0 check (interest_minor between 0 and 9007199254740991),
  total_minor bigint generated always as (principal_minor + interest_minor) stored,
  transaction_kind text generated always as ('expense') stored,
  transaction_status text generated always as ('posted') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (total_minor between 1 and 9007199254740991),
  foreign key (user_id, debt_id, currency) references public.debts (user_id, id, currency),
  foreign key (user_id, transaction_id, transaction_kind, currency, transaction_status, total_minor)
    references public.transactions (user_id, id, kind, currency, status, amount_minor)
    deferrable initially immediate,
  unique (user_id, transaction_id)
);

create index debt_repayments_by_debt on public.debt_repayments (user_id, debt_id);
create index savings_goals_by_owner on public.savings_goals (user_id);
create index debts_by_owner on public.debts (user_id);
create index bills_by_owner on public.bills (user_id);
create index transaction_subcategories_by_category on public.transaction_subcategories (user_id, category_id);

-- Provision one application identity per Supabase user, independent of provider identities.
create function moneypilot_private.provision_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id) values (new.id) on conflict (user_id) do nothing;
  insert into public.user_preferences (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;

create trigger moneypilot_provision_user
after insert on auth.users
for each row execute function moneypilot_private.provision_user();

insert into public.profiles (user_id)
select id from auth.users on conflict (user_id) do nothing;

insert into public.user_preferences (user_id)
select user_id from public.profiles on conflict (user_id) do nothing;

create function moneypilot_private.stamp_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

-- Each child write versions its parent in the same transaction. Concurrent
-- writers serialize on that row, or fail with a serialization error at
-- stronger isolation levels. Deferred checks see the final aggregate.
create function moneypilot_private.touch_parent()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent record;
begin
  for parent in
    select distinct (item ->> 'user_id')::uuid as owner_id,
                    (item ->> tg_argv[1])::uuid as parent_id
    from unnest(array[
      case when tg_op <> 'INSERT' then to_jsonb(old) end,
      case when tg_op <> 'DELETE' then to_jsonb(new) end
    ]) as items(item)
    where item is not null
    order by 1, 2
  loop
    execute format('update public.%I set updated_at = clock_timestamp() where user_id = $1 and id = $2',
      tg_argv[0]) using parent.owner_id, parent.parent_id;
  end loop;
  return null;
end;
$$;

create trigger touch_split_transaction after insert or update or delete on public.transaction_splits
for each row execute function moneypilot_private.touch_parent('transactions', 'transaction_id');
create trigger touch_allocation_budget after insert or update or delete on public.budget_allocations
for each row execute function moneypilot_private.touch_parent('budgets', 'budget_id');
create trigger touch_repayment_debt after insert or update or delete on public.debt_repayments
for each row execute function moneypilot_private.touch_parent('debts', 'debt_id');

create function moneypilot_private.check_totals()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent record;
  child_total numeric;
begin
  case tg_table_name
    when 'transactions' then
      select amount_minor, category_id into parent from public.transactions
      where user_id = new.user_id and id = new.id;
      if not found then return null; end if;
      select sum(amount_minor) into child_total from public.transaction_splits
      where user_id = new.user_id and transaction_id = new.id;
      if child_total is not null and (child_total <> parent.amount_minor or parent.category_id is not null) then
        raise check_violation using message = 'Splits must equal the transaction amount and replace its category';
      end if;
    when 'budgets' then
      select limit_minor into parent from public.budgets where user_id = new.user_id and id = new.id;
      if not found then return null; end if;
      select sum(amount_minor) into child_total from public.budget_allocations
      where user_id = new.user_id and budget_id = new.id;
      if child_total > parent.limit_minor then
        raise check_violation using message = 'Allocations exceed the budget limit';
      end if;
    when 'debts' then
      select principal_minor into parent from public.debts where user_id = new.user_id and id = new.id;
      if not found then return null; end if;
      select sum(principal_minor) into child_total from public.debt_repayments
      where user_id = new.user_id and debt_id = new.id;
      if child_total > parent.principal_minor then
        raise check_violation using message = 'Repayments exceed the debt principal';
      end if;
  end case;
  return null;
end;
$$;

create constraint trigger transaction_split_total
after insert or update on public.transactions deferrable initially deferred
for each row execute function moneypilot_private.check_totals();
create constraint trigger budget_allocation_total
after insert or update on public.budgets deferrable initially deferred
for each row execute function moneypilot_private.check_totals();
create constraint trigger debt_principal_total
after insert or update on public.debts deferrable initially deferred
for each row execute function moneypilot_private.check_totals();

-- Browser-facing balance query. Invoker permissions and underlying RLS apply.
create view public.account_balances with (security_invoker = true) as
select a.user_id, a.id as account_id, a.currency,
  a.opening_balance_minor + coalesce(source.total_minor, 0)
    + coalesce(destination.total_minor, 0) as balance_minor
from public.financial_accounts a
left join lateral (
  select sum(case when t.kind = 'income' then t.amount_minor else -t.amount_minor end) as total_minor
  from public.transactions t
  where (t.user_id, t.account_id, t.currency) = (a.user_id, a.id, a.currency)
    and t.status = 'posted'
) source on true
left join lateral (
  select sum(t.amount_minor) as total_minor from public.transactions t
  where (t.user_id, t.destination_account_id, t.currency) = (a.user_id, a.id, a.currency)
    and t.status = 'posted'
) destination on true;

-- Supabase projects may have default table grants. Replace the client grants
-- explicitly and derive the writable columns from each table's column list.
do $$
declare
  table_name text;
  writable_columns text;
begin
  foreach table_name in array array[
    'profiles', 'user_preferences', 'financial_accounts', 'transaction_categories',
    'transaction_subcategories', 'transactions', 'transaction_splits', 'budgets',
    'budget_allocations', 'bills', 'savings_goals', 'goal_contributions', 'debts', 'debt_repayments'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
    execute format('create policy owner_select on public.%I for select to authenticated using ((select auth.uid()) = user_id)', table_name);
    execute format('create policy owner_update on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', table_name);
    execute format(
      'create trigger stamp_update before update on public.%I for each row execute function moneypilot_private.stamp_update()', table_name
    );

    select string_agg(quote_ident(attname), ', ' order by attnum) into writable_columns
    from pg_catalog.pg_attribute
    where attrelid = format('public.%I', table_name)::regclass and attnum > 0 and not attisdropped
      and attgenerated = '' and attname not in ('user_id', 'id', 'currency', 'idempotency_key', 'created_at');
    execute format('grant update (%s) on public.%I to authenticated', writable_columns, table_name);

    if table_name not in ('profiles', 'user_preferences') then
      select string_agg(quote_ident(attname), ', ' order by attnum) into writable_columns
      from pg_catalog.pg_attribute
      where attrelid = format('public.%I', table_name)::regclass and attnum > 0 and not attisdropped
        and attgenerated = '' and attname not in ('created_at', 'updated_at');
      execute format('grant insert (%s), delete on public.%I to authenticated', writable_columns, table_name);
      execute format('create policy owner_insert on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', table_name);
      execute format('create policy owner_delete on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', table_name);
    end if;
  end loop;
end;
$$;

alter table public.currencies enable row level security;
revoke all on public.currencies, public.account_balances from public, anon, authenticated;
grant select on public.currencies, public.account_balances to authenticated;
create policy currency_read on public.currencies for select to authenticated using (true);
revoke all on all functions in schema moneypilot_private from public, anon, authenticated;

commit;
