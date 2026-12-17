import {Planning} from '../planning/planning';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  Account,
  Balance,
  Currency,
  DashboardTotals,
  financeError,
  FinanceService,
  Transaction,
} from '../../core/finance/finance.service';
import { moneyLabel, nextDay, todayUtc, totalByCurrency } from '../../core/finance/money';

@Component({
  imports: [Planning, FormsModule, RouterLink],
  templateUrl: './dashboard.html',
  styleUrl: '../../core/finance/finance.css',
})
export class Dashboard {
  private readonly api = inject(FinanceService);
  readonly accounts = signal<Account[]>([]);
  readonly recent = signal<Transaction[]>([]);
  readonly balances = signal<Balance[]>([]);
  readonly currencies = signal<Currency[]>([]);
  readonly report = signal<DashboardTotals>({ monthly: [], spending: [] });
  readonly loading = signal(true);
  readonly reportLoading = signal(false);
  readonly loaded = signal(false);
  readonly error = signal('');
  readonly reportError = signal('');
  readonly selectedPeriod = signal('');
  readonly balanceTotals = computed(() =>
    totalByCurrency(
      this.balances(),
      (row) => row.currency,
      (row) => row.balance_minor,
    ),
  );
  readonly balanceLookup = computed(
    () => new Map(this.balances().map((row) => [row.account_id, row])),
  );
  readonly periodTotals = computed(() => {
    const income = totalByCurrency(
      this.report().monthly,
      (row) => row.currency,
      (row) => row.income,
    );
    const expenses = new Map(
      totalByCurrency(
        this.report().monthly,
        (row) => row.currency,
        (row) => row.expense,
      ),
    );
    return income.map(([currency, total]) => ({
      currency,
      income: total,
      expense: expenses.get(currency) ?? 0n,
    }));
  });
  readonly charts = computed(() =>
    this.periodTotals().map(({ currency }) => {
      const rows = this.report().monthly.filter((row) => row.currency === currency);
      const peak = rows.reduce((largest, row) => {
        const income = BigInt(row.income);
        const expense = BigInt(row.expense);
        return [income, expense].reduce((max, value) => (value > max ? value : max), largest);
      }, 1n);
      return {
        currency,
        rows: rows.map((row) => ({
          ...row,
          incomeShare: Number((BigInt(row.income) * 10000n) / peak) / 100,
          expenseShare: Number((BigInt(row.expense) * 10000n) / peak) / 100,
        })),
      };
    }),
  );
  through = todayUtc();
  from = this.defaultStart();

  constructor() {
    void this.load();
  }

  private defaultStart() {
    const date = new Date();
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 5, 1))
      .toISOString()
      .slice(0, 10);
  }

  async load() {
    this.loading.set(true);
    this.error.set('');
    try {
      const [accounts, balances, currencies, recent] = await Promise.all([
        this.api.accounts(),
        this.api.balances(),
        this.api.currencies(),
        this.api.recent(),
      ]);
      this.accounts.set(accounts);
      this.balances.set(balances);
      this.currencies.set(currencies);
      this.recent.set(recent);
      this.loaded.set(true);
      await this.loadReport();
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.loading.set(false);
    }
  }

  async loadReport() {
    if (this.reportLoading()) return;
    this.reportError.set('');
    const start = this.from;
    const end = this.through;
    if (!start || !end || start > end || (Date.parse(end) - Date.parse(start)) / 86400000 >= 366) {
      this.reportError.set('Choose a valid period of up to 366 days.');
      return;
    }
    this.reportLoading.set(true);
    try {
      this.report.set(await this.api.dashboard(start, nextDay(end)));
      this.selectedPeriod.set(start + ' through ' + end + ' (UTC)');
    } catch (error) {
      this.reportError.set(financeError(error));
    } finally {
      this.reportLoading.set(false);
    }
  }

  label(amount: string | bigint, currency: string) {
    return moneyLabel(
      amount.toString(),
      currency,
      this.currencies().find((row) => row.code === currency)?.minor_units ?? 2,
    );
  }
}
