import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Accounts } from '../../features/accounts/accounts';
import { Dashboard } from '../../features/dashboard/dashboard';
import { Transactions } from '../../features/transactions/transactions';
import { Account, FinanceService, Transaction } from './finance.service';
import { moneyLabel, parseMoney, totalByCurrency } from './money';
import { SupabaseService } from '../supabase/supabase.service';

const cash: Account = {
  id: 'account-a',
  name: 'Cash',
  kind: 'checking',
  currency: 'CAD',
  opening_balance_minor: '0',
  archived_at: null,
  updated_at: '2026-02-01T00:00:00Z',
};
const savings: Account = { ...cash, id: 'account-b', name: 'Savings', kind: 'savings' };
const foreign: Account = { ...cash, id: 'account-c', name: 'US cash', currency: 'USD' };
const transaction: Transaction = {
  id: 'transaction-a',
  account_id: cash.id,
  destination_account_id: null,
  currency: 'CAD',
  amount_minor: '100',
  kind: 'expense',
  occurred_at: '2026-02-01T00:00:00Z',
  description: null,
  category_id: null,
  subcategory_id: null,
  status: 'posted',
  updated_at: cash.updated_at,
};

describe('Exact financial amounts', () => {
  it('converts decimal text without floating point rounding', () => {
    expect(parseMoney('12.03', 2)).toBe('1203');
    expect(parseMoney('-5.005', 3, true)).toBe('-5005');
    expect(() => parseMoney('1.01', 0)).toThrow();
    expect(() => parseMoney('90071992547409.92', 2)).toThrow();
    expect(() => parseMoney('0', 2)).toThrow();
  });

  it('keeps different currencies separate and precisely sums amounts above the JS safe integer limit', () => {
    const result = totalByCurrency(
      [
        { currency: 'CAD', value: '9007199254740991' },
        { currency: 'USD', value: '24' },
        { currency: 'CAD', value: '12' },
      ],
      (row) => row.currency,
      (row) => row.value,
    );
    expect(result).toEqual([
      ['CAD', 9007199254741003n],
      ['USD', 24n],
    ]);
    expect(moneyLabel('9007199254741003', 'CAD', 2)).toMatch(/^CAD .*\.03$/);
  });
});

describe('Finance workflows with a mocked repository', () => {
  const api = {
    accounts: vi.fn(),
    balances: vi.fn(),
    currencies: vi.fn(),
    saveAccount: vi.fn(),
    archiveAccount: vi.fn(),
    categories: vi.fn(),
    subcategories: vi.fn(),
    history: vi.fn(),
    splits: vi.fn(),
    saveTransaction: vi.fn(),
    removeTransaction: vi.fn(),
    recent: vi.fn(),
    dashboard: vi.fn(),
  };
  beforeEach(() => {
    vi.resetAllMocks();
    api.accounts.mockResolvedValue([cash, savings, foreign]);
    api.balances.mockResolvedValue([]);
    api.currencies.mockResolvedValue([
      { code: 'CAD', minor_units: 2 },
      { code: 'USD', minor_units: 2 },
    ]);
    api.categories.mockResolvedValue([]);
    api.subcategories.mockResolvedValue([]);
    api.history.mockResolvedValue({ rows: [transaction], count: 45 });
    api.splits.mockResolvedValue([]);
    api.recent.mockResolvedValue([]);
    api.dashboard.mockResolvedValue({ monthly: [], spending: [] });
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: FinanceService, useValue: api }],
    });
  });

  it('creates, edits, and archives an account with exact opening balances', async () => {
    const fixture = TestBed.createComponent(Accounts);
    const page = fixture.componentInstance;
    await vi.waitFor(() => expect(page.ready()).toBe(true));
    page.open(null);
    page.name = 'New checking';
    page.opening = '-25.33';
    await page.save();
    expect(api.saveAccount).toHaveBeenLastCalledWith(
      {
        name: 'New checking',
        kind: 'checking',
        currency: 'CAD',
        opening_balance_minor: '-2533',
      },
      null,
      expect.any(String),
    );
    page.open(cash);
    page.name = 'Renamed';
    await page.save();
    expect(api.saveAccount).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Renamed' }),
      cash,
      expect.any(String),
    );
    page.archive.set(cash);
    await page.confirmArchive();
    expect(api.archiveAccount).toHaveBeenCalledWith(cash);
  });

  it('rejects a duplicate active account name without writing', async () => {
    const page = TestBed.createComponent(Accounts).componentInstance;
    await vi.waitFor(() => expect(page.ready()).toBe(true));
    page.open(null);
    page.name = ' cash ';
    await page.save();
    expect(page.error()).toContain('already uses');
    expect(api.saveAccount).not.toHaveBeenCalled();
  });

  it('rejects a cross-currency transfer and submits a valid transfer once', async () => {
    const page = TestBed.createComponent(Transactions).componentInstance;
    await vi.waitFor(() => expect(page.loaded()).toBe(true));
    await page.open(null);
    page.kind = 'transfer';
    page.account = cash.id;
    page.destination = foreign.id;
    page.amount = '10.25';
    await page.save();
    expect(api.saveTransaction).not.toHaveBeenCalled();
    page.destination = savings.id;
    await Promise.all([page.save(), page.save()]);
    expect(api.saveTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        p_kind: 'transfer',
        p_amount: '1025',
        p_currency: 'CAD',
        p_destination: savings.id,
        p_key: expect.any(String),
        p_splits: [],
      }),
    );
  });

  it('reuses the create retry key and sends a split edit as one operation', async () => {
    api.saveTransaction.mockRejectedValueOnce(new Error('offline'));
    const page = TestBed.createComponent(Transactions).componentInstance;
    await vi.waitFor(() => expect(page.loaded()).toBe(true));
    await page.open(null);
    page.account = cash.id;
    page.amount = '1';
    await page.save();
    await page.save();
    expect(api.saveTransaction.mock.calls[0][0].p_key).toBe(
      api.saveTransaction.mock.calls[1][0].p_key,
    );
    await page.open(transaction);
    page.splitRows = [
      { amount: '0.40', category: 'category-a', subcategory: '' },
      { amount: '0.60', category: 'category-b', subcategory: '' },
    ];
    await page.save();
    expect(api.saveTransaction).toHaveBeenLastCalledWith(
      expect.objectContaining({
        p_id: transaction.id,
        p_version: transaction.updated_at,
        p_category: null,
        p_splits: [
          { amount: '40', category: 'category-a', subcategory: null },
          { amount: '60', category: 'category-b', subcategory: null },
        ],
      }),
    );
  });

  it('paginates history and sends confirmations for voiding and deletion', async () => {
    const page = TestBed.createComponent(Transactions).componentInstance;
    await vi.waitFor(() => expect(page.historyLoaded()).toBe(true));
    await page.loadHistory(1);
    expect(api.history).toHaveBeenLastCalledWith(expect.any(Object), 1);
    page.confirmation.set({ transaction, action: 'void' });
    await page.confirmRemoval();
    page.confirmation.set({ transaction, action: 'delete' });
    await page.confirmRemoval();
    expect(api.removeTransaction.mock.calls).toEqual([
      [transaction, 'void'],
      [transaction, 'delete'],
    ]);
  });

  it('renders dashboard loading, empty data, and a retryable error', async () => {
    api.accounts.mockResolvedValue([]);
    const fixture = TestBed.createComponent(Dashboard);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading your financial overview');
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No account balances yet');
    expect(fixture.nativeElement.textContent).toContain('No posted transactions yet');
    api.balances.mockRejectedValueOnce(new Error('private vendor message'));
    await fixture.componentInstance.load();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'could not be completed',
    );
    expect(fixture.nativeElement.textContent).not.toContain('private vendor message');
  });
});

it('calls finance RPCs on the existing Supabase client without a client owner parameter', async () => {
  const rpc = vi.fn().mockResolvedValue({ data: { monthly: [], spending: [] }, error: null });
  TestBed.configureTestingModule({
    providers: [{ provide: SupabaseService, useValue: { client: { rpc } } }],
  });
  await TestBed.inject(FinanceService).dashboard('2026-02-01', '2026-03-01');
  expect(rpc).toHaveBeenCalledExactlyOnceWith('finance_dashboard', {
    p_start: '2026-02-01',
    p_end: '2026-03-01',
  });
});
