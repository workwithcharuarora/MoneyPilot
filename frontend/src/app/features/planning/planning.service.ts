import { inject, Injectable } from '@angular/core';
import { SupabaseService } from '../../core/supabase/supabase.service';
import { FinanceService, Transaction } from '../../core/finance/finance.service';
import { Area, Bill, Budget, Contribution, Goal, Payment, Row } from './planning';

@Injectable({ providedIn: 'root' })
export class PlanningService {
  private client = inject(SupabaseService);
  private finance = inject(FinanceService);
  private get db() {
    return this.client.client;
  }
  private async rows<T>(table: string, filters: Record<string, string | number> = {}) {
    const result: T[] = [];
    for (;;) {
      const { data, error, count } = await this.db
        .from(table)
        .select('*', { count: 'exact' })
        .match(filters)
        .order('id')
        .range(result.length, result.length + 199);
      if (error) throw error;
      result.push(...(data as T[]));
      if (result.length === (count ?? result.length)) return result;
      if (!data.length || result.length > (count ?? Infinity)) throw Error('reload');
    }
  }
  async load(area: Area) {
    const full = area === 'Dashboard',
      budget = full || area === 'Budgets',
      bill = full || area === 'Bills',
      goal = full || area === 'Goals';
    const [currencies, budgets, bills, payments, goals, entries, categories, accounts] =
      await Promise.all([
        this.finance.currencies(),
        budget ? this.rows<Budget>('budget_progress') : [],
        bill ? this.rows<Bill>('bills') : [],
        bill ? this.rows<Payment>('bill_payments') : [],
        goal ? this.rows<Goal>('savings_goals') : [],
        goal ? this.rows<Contribution>('goal_contributions') : [],
        area === 'Budgets' ? this.finance.categories() : [],
        area === 'Bills' ? this.finance.accounts() : [],
      ]);
    return {
      currencies,
      budgets,
      bills,
      payments,
      goals,
      entries,
      categories: categories.filter((c) => c.kind === 'expense'),
      accounts,
    };
  }
  expenses(b: Bill) {
    return this.rows<Transaction>('transactions', {
      kind: 'expense',
      status: 'posted',
      currency: b.currency,
      amount_minor: b.expected_amount_minor,
      ...(b.account_id ? { account_id: b.account_id } : {}),
    });
  }
  async budget(params: Record<string, unknown>) {
    const { error } = await this.db.rpc('save_budget', params);
    if (error) throw error;
  }
  async write(table: string, values: Record<string, unknown> | null, row?: Row) {
    const source = this.db.from(table);
    const query = row
      ? (values ? source.update(values) : source.delete())
          .eq('id', row.id)
          .eq('updated_at', row.updated_at)
      : source.insert(values!);
    const { error } = await query.select('id').single();
    if (error) throw error;
  }
}
