import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  Account,
  Category,
  Currency,
  financeError,
  FinanceService,
  HistoryFilter,
  pageSize,
  Subcategory,
  Transaction,
  TransactionKind,
} from '../../core/finance/finance.service';
import { decimalAmount, moneyLabel, parseMoney, todayUtc } from '../../core/finance/money';

interface DraftSplit {
  amount: string;
  category: string;
  subcategory: string;
}

@Component({
  imports: [FormsModule, RouterLink],
  templateUrl: './transactions.html',
  styleUrl: '../../core/finance/finance.css',
})
export class Transactions {
  private readonly api = inject(FinanceService);
  private readonly route = inject(ActivatedRoute);
  readonly accounts = signal<Account[]>([]);
  readonly currencies = signal<Currency[]>([]);
  readonly categories = signal<Category[]>([]);
  readonly subcategories = signal<Subcategory[]>([]);
  readonly rows = signal<Transaction[]>([]);
  readonly count = signal(0);
  readonly page = signal(0);
  readonly pageSize = pageSize;
  readonly loading = signal(true);
  readonly filtering = signal(false);
  readonly loaded = signal(false);
  readonly historyLoaded = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly status = signal('');
  readonly showingForm = signal(this.route.snapshot.queryParamMap.get('new') === '1');
  readonly editing = signal<Transaction | null>(null);
  readonly confirmation = signal<{ transaction: Transaction; action: 'void' | 'delete' } | null>(
    null,
  );
  readonly types: TransactionKind[] = ['expense', 'income', 'transfer'];
  filters: HistoryFilter = { search: '', kind: '', account: '', from: '', to: '' };
  private appliedFilters = { ...this.filters };
  private historyRequest = 0;
  kind: TransactionKind = 'expense';
  account = '';
  destination = '';
  category = '';
  subcategory = '';
  amount = '';
  date = todayUtc();
  description = '';
  newCategory = '';
  splitRows: DraftSplit[] = [];
  private key = '';

  constructor() {
    void this.load();
  }

  hasActiveAccounts() {
    return this.accounts().some((row) => !row.archived_at);
  }

  activeAccounts() {
    const editing = this.editing();
    return this.accounts().filter(
      (row) => !row.archived_at && (!editing || row.currency === editing.currency),
    );
  }

  destinations() {
    return this.activeAccounts().filter(
      (row) => row.id !== this.account && row.currency === this.source()?.currency,
    );
  }

  source() {
    return this.accounts().find((row) => row.id === this.account);
  }

  categoryOptions() {
    return this.categories().filter((row) => row.kind === this.kind && !row.archived_at);
  }

  subcategoryOptions(categoryId: string) {
    return this.subcategories().filter((row) => row.category_id === categoryId && !row.archived_at);
  }

  async load() {
    this.loading.set(true);
    this.error.set('');
    try {
      const [accounts, currencies, categories, subcategories] = await Promise.all([
        this.api.accounts(),
        this.api.currencies(),
        this.api.categories(),
        this.api.subcategories(),
      ]);
      this.accounts.set(accounts);
      this.currencies.set(currencies);
      this.categories.set(categories);
      this.subcategories.set(subcategories);
      this.loaded.set(true);
      await this.loadHistory(this.page());
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.loading.set(false);
    }
  }

  applyFilters() {
    if (this.filters.from && this.filters.to && this.filters.from > this.filters.to) {
      this.error.set('The end date must be on or after the start date.');
      return;
    }
    this.appliedFilters = { ...this.filters };
    void this.loadHistory(0);
  }

  async loadHistory(page: number) {
    const request = ++this.historyRequest;
    this.error.set('');
    this.filtering.set(true);
    try {
      const result = await this.api.history(this.appliedFilters, page);
      if (request !== this.historyRequest) return;
      if (page > 0 && !result.rows.length && result.count <= page * pageSize) {
        await this.loadHistory(Math.max(0, Math.ceil(result.count / pageSize) - 1));
        return;
      }
      this.rows.set(result.rows);
      this.count.set(result.count);
      this.page.set(page);
      this.historyLoaded.set(true);
    } catch (error) {
      if (request === this.historyRequest) this.error.set(financeError(error));
    } finally {
      if (request === this.historyRequest) this.filtering.set(false);
    }
  }

  async open(transaction: Transaction | null) {
    if (this.busy()) return;
    this.error.set('');
    this.status.set('');
    this.confirmation.set(null);
    this.busy.set(true);
    this.showingForm.set(false);
    try {
      const splits = transaction ? await this.api.splits(transaction) : [];
      this.editing.set(transaction);
      this.kind = transaction?.kind ?? 'expense';
      this.account = transaction?.account_id ?? '';
      this.destination = transaction?.destination_account_id ?? '';
      this.category = transaction?.category_id ?? '';
      this.subcategory = transaction?.subcategory_id ?? '';
      this.description = transaction?.description ?? '';
      this.date = transaction?.occurred_at.slice(0, 10) ?? todayUtc();
      this.amount = transaction
        ? decimalAmount(transaction.amount_minor, this.scale(transaction.currency))
        : '';
      this.newCategory = '';
      this.splitRows = splits.map((row) => ({
        amount: decimalAmount(row.amount, this.scale(transaction!.currency)),
        category: row.category,
        subcategory: row.subcategory ?? '',
      }));
      this.key = crypto.randomUUID();
      this.showingForm.set(true);
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  changeKind() {
    this.category = '';
    this.subcategory = '';
    this.destination = '';
    this.splitRows = [];
  }

  addSplit() {
    this.category = '';
    this.subcategory = '';
    this.splitRows.push({ amount: '', category: '', subcategory: '' });
  }

  scale(currency: string) {
    return this.currencies().find((row) => row.code === currency)?.minor_units ?? 2;
  }

  accountName(id: string) {
    return this.accounts().find((row) => row.id === id)?.name ?? 'Account';
  }

  categoryName(transaction: Transaction) {
    if (transaction.kind === 'transfer') return '—';
    return (
      this.categories().find((row) => row.id === transaction.category_id)?.name ??
      'Uncategorized or split'
    );
  }

  label(row: Transaction) {
    return moneyLabel(row.amount_minor, row.currency, this.scale(row.currency));
  }

  async addCategory() {
    const name = this.newCategory.trim();
    if (this.busy() || !name || name.length > 120 || this.kind === 'transfer') return;
    this.busy.set(true);
    this.error.set('');
    try {
      const category = await this.api.createCategory(name, this.kind);
      this.categories.update((rows) => [...rows, category]);
      this.newCategory = '';
      if (!this.splitRows.length) {
        this.category = category.id;
        this.subcategory = '';
      }
      this.status.set('Category added.');
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  async save() {
    if (this.busy()) return;
    this.error.set('');
    this.status.set('');
    const account = this.source();
    const destination = this.kind === 'transfer' ? this.destination : null;
    if (
      !account ||
      account.archived_at ||
      !this.date ||
      (this.kind === 'transfer' && !this.destinations().some((row) => row.id === destination))
    ) {
      this.error.set(
        'Choose an active account, a date, and a compatible destination for transfers.',
      );
      return;
    }
    const scale = this.scale(account.currency);
    let amount: string;
    let splits;
    try {
      amount = parseMoney(this.amount, scale);
      splits = this.splitRows.map((row) => ({
        amount: parseMoney(row.amount, scale),
        category: row.category,
        subcategory: row.subcategory || null,
      }));
    } catch {
      this.error.set('Enter positive amounts with the correct number of decimal places.');
      return;
    }
    if (
      splits.length &&
      (splits.some((row) => !row.category) ||
        splits.reduce((sum, row) => sum + BigInt(row.amount), 0n) !== BigInt(amount))
    ) {
      this.error.set('Select a category for each split and make sure splits add up to the total.');
      return;
    }
    const editing = this.editing();
    this.key ||= crypto.randomUUID();
    this.busy.set(true);
    try {
      await this.api.saveTransaction({
        p_id: editing?.id ?? null,
        p_version: editing?.updated_at ?? null,
        p_key: editing ? null : this.key,
        p_kind: this.kind,
        p_account: this.account,
        p_destination: destination,
        p_currency: account.currency,
        p_amount: amount,
        p_date: this.date,
        p_description: this.description.trim() || null,
        p_category: splits.length || this.kind === 'transfer' ? null : this.category || null,
        p_subcategory: splits.length || this.kind === 'transfer' ? null : this.subcategory || null,
        p_splits: splits,
      });
      this.showingForm.set(false);
      this.status.set(editing ? 'Transaction updated.' : 'Transaction added.');
      await this.loadHistory(0);
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  async confirmRemoval() {
    const request = this.confirmation();
    if (!request || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.removeTransaction(request.transaction, request.action);
      this.confirmation.set(null);
      if (this.editing()?.id === request.transaction.id) this.showingForm.set(false);
      this.status.set(request.action === 'void' ? 'Transaction voided.' : 'Transaction deleted.');
      await this.loadHistory(this.page());
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
