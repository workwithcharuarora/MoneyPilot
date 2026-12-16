import { inject, Injectable } from '@angular/core';
import { SupabaseService } from '../supabase/supabase.service';
import { nextDay } from './money';

export interface Currency {
  code: string;
  minor_units: number;
}
export const accountKinds = [
  'checking',
  'savings',
  'cash',
  'credit',
  'investment',
  'other',
] as const;
export type AccountKind = (typeof accountKinds)[number];
export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  currency: string;
  opening_balance_minor: string;
  archived_at: string | null;
  updated_at: string;
}
export interface Balance {
  account_id: string;
  currency: string;
  balance_minor: string;
}
export type TransactionKind = 'income' | 'expense' | 'transfer';
export interface Transaction {
  id: string;
  kind: TransactionKind;
  account_id: string;
  destination_account_id: string | null;
  currency: string;
  amount_minor: string;
  occurred_at: string;
  description: string | null;
  category_id: string | null;
  subcategory_id: string | null;
  status: 'pending' | 'posted' | 'void';
  updated_at: string;
}
export interface Category {
  id: string;
  name: string;
  kind: 'income' | 'expense';
  archived_at: string | null;
}
export interface Subcategory {
  id: string;
  category_id: string;
  name: string;
  archived_at: string | null;
}
export interface Split {
  amount: string;
  category: string;
  subcategory: string | null;
}
export interface TransactionInput {
  p_id: string | null;
  p_version: string | null;
  p_key: string | null;
  p_kind: TransactionKind;
  p_account: string;
  p_destination: string | null;
  p_currency: string;
  p_amount: string;
  p_date: string;
  p_description: string | null;
  p_category: string | null;
  p_subcategory: string | null;
  p_splits: Split[];
}
export interface DashboardTotals {
  monthly: { month: string; currency: string; income: string; expense: string }[];
  spending: { currency: string; category_id: string | null; category: string; amount: string }[];
}
export interface HistoryFilter {
  search: string;
  kind: string;
  account: string;
  from: string;
  to: string;
}

const accountFields = 'id,name,kind,currency,opening_balance_minor::text,archived_at,updated_at';
const transactionFields =
  'id,kind,account_id,destination_account_id,currency,amount_minor::text,occurred_at,description,category_id,subcategory_id,status,updated_at';
export const pageSize = 20;

function data<T>(response: { data: T | null; error: unknown }): T {
  if (response.error) throw response.error;
  if (response.data === null) throw new Error('missing_data');
  return response.data;
}

@Injectable({ providedIn: 'root' })
export class FinanceService {
  private readonly supabase = inject(SupabaseService);
  private get db() {
    return this.supabase.client;
  }

  async currencies() {
    return data(
      await this.db
        .from('currencies')
        .select('code,minor_units')
        .order('code')
        .returns<Currency[]>(),
    );
  }

  private async collect<T>(
    read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  ) {
    const rows: T[] = [];
    const size = 200;
    for (let offset = 0; ; offset += size) {
      const batch = data(await read(offset, offset + size - 1));
      rows.push(...batch);
      if (batch.length < size) return rows;
    }
  }

  accounts() {
    return this.collect((from, to) =>
      this.db
        .from('financial_accounts')
        .select(accountFields)
        .order('name')
        .order('id')
        .range(from, to)
        .returns<Account[]>(),
    );
  }

  balances() {
    return this.collect((from, to) =>
      this.db
        .from('account_balances')
        .select('account_id,currency,balance_minor::text')
        .order('account_id')
        .range(from, to)
        .returns<Balance[]>(),
    );
  }

  async saveAccount(
    input: Pick<Account, 'name' | 'kind' | 'currency' | 'opening_balance_minor'>,
    previous: Account | null,
    createId: string,
  ) {
    const { currency, ...editable } = input;
    if (previous) {
      this.requireChanged(
        data(
          await this.db
            .from('financial_accounts')
            .update(editable)
            .eq('id', previous.id)
            .eq('updated_at', previous.updated_at)
            .select('id'),
        ),
      );
      return;
    }
    // Retry a lost response with the same UUID. Check the original payload on conflict.
    const response = await this.db.from('financial_accounts').insert({ ...input, id: createId });
    if (!response.error) return;
    if (response.error.code === '23505') {
      const match = data(
        await this.db
          .from('financial_accounts')
          .select(accountFields)
          .eq('id', createId)
          .limit(1)
          .returns<Account[]>(),
      )[0];
      if (
        match &&
        !match.archived_at &&
        match.name === input.name &&
        match.kind === input.kind &&
        match.currency === currency &&
        match.opening_balance_minor === input.opening_balance_minor
      )
        return;
    }
    throw response.error;
  }

  async archiveAccount(account: Account) {
    this.requireChanged(
      data(
        await this.db
          .from('financial_accounts')
          .update({ archived_at: new Date().toISOString() })
          .eq('id', account.id)
          .eq('updated_at', account.updated_at)
          .select('id'),
      ),
    );
  }

  categories() {
    return this.collect((from, to) =>
      this.db
        .from('transaction_categories')
        .select('id,name,kind,archived_at')
        .order('name')
        .order('id')
        .range(from, to)
        .returns<Category[]>(),
    );
  }

  subcategories() {
    return this.collect((from, to) =>
      this.db
        .from('transaction_subcategories')
        .select('id,category_id,name,archived_at')
        .order('name')
        .order('id')
        .range(from, to)
        .returns<Subcategory[]>(),
    );
  }

  async createCategory(name: string, kind: Category['kind']) {
    return data(
      await this.db
        .from('transaction_categories')
        .insert({ name, kind })
        .select('id,name,kind,archived_at')
        .single<Category>(),
    );
  }

  async history(filter: HistoryFilter, page: number) {
    let query = this.db.from('transactions').select(transactionFields, { count: 'exact' });
    if (filter.kind) query = query.eq('kind', filter.kind);
    if (filter.account && /^[a-f\d-]{36}$/i.test(filter.account)) {
      query = query.or(
        'account_id.eq.' + filter.account + ',destination_account_id.eq.' + filter.account,
      );
    }
    if (filter.from) query = query.gte('occurred_at', filter.from + 'T00:00:00Z');
    if (filter.to) query = query.lt('occurred_at', nextDay(filter.to) + 'T00:00:00Z');
    if (filter.search.trim())
      query = query.ilike(
        'description',
        '%' + filter.search.trim().replace(/[\\%_]/g, '\\$&') + '%',
      );
    const response = await query
      .order('occurred_at', { ascending: false })
      .order('id', { ascending: false })
      .range(page * pageSize, (page + 1) * pageSize - 1)
      .returns<Transaction[]>();
    return { rows: data(response), count: response.count ?? 0 };
  }

  async recent() {
    return data(
      await this.db
        .from('transactions')
        .select(transactionFields)
        .eq('status', 'posted')
        .order('occurred_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(6)
        .returns<Transaction[]>(),
    );
  }

  async splits(transaction: Transaction) {
    const result = data(
      await this.db
        .from('transaction_splits')
        .select('amount_minor::text,category_id,subcategory_id')
        .eq('transaction_id', transaction.id)
        .order('position')
        .returns<{ amount_minor: string; category_id: string; subcategory_id: string | null }[]>(),
    );
    return result.map((row) => ({
      amount: row.amount_minor,
      category: row.category_id,
      subcategory: row.subcategory_id,
    }));
  }

  async saveTransaction(input: TransactionInput) {
    data(await this.db.rpc('save_finance_transaction', input).returns<string>());
  }

  async removeTransaction(transaction: Transaction, action: 'void' | 'delete') {
    const table = this.db.from('transactions');
    const write = action === 'void' ? table.update({ status: 'void' }) : table.delete();
    this.requireChanged(
      data(
        await write.eq('id', transaction.id).eq('updated_at', transaction.updated_at).select('id'),
      ),
    );
  }

  async dashboard(start: string, end: string) {
    return data(
      await this.db.rpc('finance_dashboard', { p_start: start, p_end: end }),
    ) as DashboardTotals;
  }

  private requireChanged(rows: readonly unknown[]) {
    if (!rows.length) throw { code: 'PT409' };
  }
}

export function financeError(error: unknown) {
  const value = error as { code?: string; status?: number } | null;
  if (value?.status === 401 || value?.code === 'PGRST301' || value?.code === '42501') {
    return 'Your session may have ended or access was denied. Sign in again and retry.';
  }
  switch (value?.code) {
    case '23505':
      return 'That name or retry key already exists. Refresh before trying again.';
    case '23503':
      return 'That change conflicts with a related record. Refresh and check the selected account, category, or repayment.';
    case 'PT409':
      return 'This record changed or is unavailable. Refresh before editing again.';
    case '23514':
      return 'Check the selected accounts, category, and amounts. Split amounts must match the transaction total.';
    case 'PGRST202':
    case 'PGRST205':
    case '42P01':
      return 'Financial features are unavailable on this environment. Check the database migration setup.';
    default:
      return 'The request could not be completed. Check your connection and try again.';
  }
}
