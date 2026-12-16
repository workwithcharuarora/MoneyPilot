import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import {
  Account,
  AccountKind,
  accountKinds,
  Balance,
  Currency,
  financeError,
  FinanceService,
} from '../../core/finance/finance.service';
import { decimalAmount, moneyLabel, parseMoney } from '../../core/finance/money';

@Component({
  imports: [FormsModule],
  templateUrl: './accounts.html',
  styleUrl: '../../core/finance/finance.css',
})
export class Accounts {
  private readonly api = inject(FinanceService);
  private readonly route = inject(ActivatedRoute);
  readonly kinds = accountKinds;
  readonly accounts = signal<Account[]>([]);
  readonly currencies = signal<Currency[]>([]);
  readonly balances = signal(new Map<string, Balance>());
  readonly loading = signal(true);
  readonly ready = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly status = signal('');
  readonly showingForm = signal(this.route.snapshot.queryParamMap.get('new') === '1');
  readonly editing = signal<Account | null>(null);
  readonly archive = signal<Account | null>(null);
  readonly showArchived = signal(false);
  readonly toggle = (value: boolean) => !value;
  hasActiveAccounts() {
    return this.accounts().some((row) => !row.archived_at);
  }
  name = '';
  kind: AccountKind = 'checking';
  currency = '';
  opening = '0';
  private createId = '';

  constructor() {
    void this.load();
  }

  async load() {
    this.loading.set(true);
    this.error.set('');
    try {
      const [accounts, currencies, balances] = await Promise.all([
        this.api.accounts(),
        this.api.currencies(),
        this.api.balances(),
      ]);
      this.accounts.set(accounts);
      this.currencies.set(currencies);
      this.balances.set(new Map(balances.map((row) => [row.account_id, row])));
      this.currency ||= currencies.some((row) => row.code === 'CAD')
        ? 'CAD'
        : (currencies[0]?.code ?? '');
      this.ready.set(true);
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.loading.set(false);
    }
  }

  open(account: Account | null) {
    this.editing.set(account);
    this.archive.set(null);
    this.error.set('');
    this.status.set('');
    this.name = account?.name ?? '';
    this.kind = account?.kind ?? 'checking';
    this.currency =
      account?.currency ??
      (this.currencies().some((row) => row.code === 'CAD')
        ? 'CAD'
        : (this.currencies()[0]?.code ?? ''));
    this.opening = account
      ? decimalAmount(account.opening_balance_minor, this.scale(account.currency))
      : '0';
    this.createId = crypto.randomUUID();
    this.showingForm.set(true);
  }

  scale(currency: string) {
    return this.currencies().find((row) => row.code === currency)?.minor_units ?? 2;
  }

  balance(account: Account) {
    const value = this.balances().get(account.id);
    return value
      ? moneyLabel(value.balance_minor, value.currency, this.scale(value.currency))
      : 'Balance unavailable';
  }

  async save() {
    if (this.saving() || this.loading()) return;
    this.error.set('');
    this.status.set('');
    const name = this.name.trim();
    const previous = this.editing();
    if (
      !name ||
      name.length > 120 ||
      !this.currencies().some((row) => row.code === this.currency)
    ) {
      this.error.set('Enter an account name and choose a currency.');
      return;
    }
    if (
      this.accounts().some(
        (row) =>
          !row.archived_at &&
          row.id !== previous?.id &&
          row.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      this.error.set('An active account already uses that name.');
      return;
    }
    let amount: string;
    try {
      amount = parseMoney(this.opening, this.scale(this.currency), true);
    } catch {
      this.error.set('Enter an opening balance with the correct number of decimal places.');
      return;
    }
    this.saving.set(true);
    try {
      this.createId ||= crypto.randomUUID();
      await this.api.saveAccount(
        { name, kind: this.kind, currency: this.currency, opening_balance_minor: amount },
        previous,
        this.createId,
      );
      this.showingForm.set(false);
      this.status.set(previous ? 'Account updated.' : 'Account created.');
      await this.load();
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.saving.set(false);
    }
  }

  async confirmArchive() {
    const account = this.archive();
    if (!account || this.saving()) return;
    this.saving.set(true);
    this.error.set('');
    try {
      await this.api.archiveAccount(account);
      this.archive.set(null);
      if (this.editing()?.id === account.id) this.showingForm.set(false);
      this.status.set('Account archived.');
      await this.load();
    } catch (error) {
      this.error.set(financeError(error));
    } finally {
      this.saving.set(false);
    }
  }
}
