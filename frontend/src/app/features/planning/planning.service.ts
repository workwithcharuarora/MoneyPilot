import { inject, Injectable } from '@angular/core';
import { SupabaseService } from '../../core/supabase/supabase.service';
import { Account, Category, Currency } from '../../core/finance/finance.service';
import { Bill, Budget, Contribution, Expense, Goal } from './calculations';
interface Payment {
  bill_id: string;
  transaction_id: string;
  due_on: string;
  paid_at: string;
}
@Injectable({ providedIn: 'root' })
export class PlanningService {
  private supabase = inject(SupabaseService);
  private get db() {
    return this.supabase.client;
  }
  private async rows<T>(
    table: string,
    fields = '*',
    filters: Record<string, string> = {},
    order = 'id',
  ) {
    const rows: T[] = [];
    while (true) {
      const { data, error, count } = await this.db
        .from(table)
        .select(fields, { count: 'exact' })
        .match(filters)
        .order(order)
        .range(rows.length, rows.length + 499);
      if (error) throw error;
      rows.push(...(data as unknown as T[]));
      if (!data.length || (count == null ? data.length < 500 : rows.length >= count)) return rows;
    }
  }
  async load(section?: 'budgets' | 'goals' | 'bills') {
    const budgetsNeeded = !section || section === 'budgets';
    const billsNeeded = !section || section === 'bills';
    const goalsNeeded = !section || section === 'goals';
    const [currencies, categories, accounts, budgets, bills, payments, goals, entries, expenses] =
      await Promise.all([
        this.rows<Currency>('currencies', 'code,minor_units', {}, 'code'),
        !budgetsNeeded
          ? []
          : this.rows<Category>('transaction_categories', 'id,name,archived_at,kind', {
              kind: 'expense',
            }),
        !billsNeeded
          ? []
          : this.rows<Pick<Account, 'id' | 'currency' | 'name' | 'archived_at'>>(
              'financial_accounts',
              'id,currency,name,archived_at',
            ),
        !budgetsNeeded
          ? []
          : this.rows<Budget>('budgets', '*,budget_allocations(category_id,amount_minor)'),
        !billsNeeded ? [] : this.rows<Bill>('bills'),
        !(section === 'bills')
          ? []
          : this.rows<Payment>('bill_payments', '*', {}, 'transaction_id'),
        !goalsNeeded ? [] : this.rows<Goal>('savings_goals'),
        !goalsNeeded ? [] : this.rows<Contribution & { goal_id: string }>('goal_contributions'),
        !(budgetsNeeded || section === 'bills')
          ? []
          : this.rows<Expense>(
              'transactions',
              'id,account_id,currency,description,occurred_at,category_id,amount_minor,transaction_splits(category_id,amount_minor)',
              { kind: 'expense', status: 'posted' },
            ),
      ]);
    return { currencies, categories, accounts, budgets, bills, payments, goals, entries, expenses };
  }
  async save(table: string, id: string, version: string | null, values: Record<string, unknown>) {
    const db = this.db;
    if (table === 'budgets' && 'p_limit' in values) {
      const { error } = await db.rpc('save_budget', { p_id: id, p_version: version, ...values });
      if (error) throw error;
      return;
    }
    const query = version
      ? db.from(table).update(values).eq('id', id).eq('updated_at', version)
      : db.from(table).insert({ id, ...values });
    const { error } = await query.select('id').single();
    if (error) throw error;
  }
  async remove(c: Contribution) {
    const { error } = await this.db
      .from('goal_contributions')
      .delete()
      .eq('id', c.id)
      .eq('updated_at', c.updated_at)
      .select('id')
      .single();
    if (error) throw error;
  }
  async pay(b: Bill, transaction_id: string) {
    const { error } = await this.db
      .from('bill_payments')
      .insert({ bill_id: b.id, due_on: b.next_due_on, transaction_id });
    if (error) throw error;
  }
}
