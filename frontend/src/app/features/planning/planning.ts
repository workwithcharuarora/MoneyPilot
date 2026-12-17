import { Component, computed, inject, signal, viewChild, ElementRef } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { decimalAmount, moneyLabel, parseMoney, todayUtc } from '../../core/finance/money';
import { PlanningService } from './planning.service';
import {
  Budget,
  Bill,
  Goal,
  Contribution,
  Plan,
  budgets,
  monthlyCount,
  savings,
  shift,
} from './calculations';
type Section = 'budgets' | 'bills' | 'goals';
@Component({
  selector: 'app-planning',
  imports: [RouterLink],
  templateUrl: './planning.html',
  styleUrl: './planning.css',
})
export class Planning {
  private route = inject(ActivatedRoute);
  private api = inject(PlanningService);
  section = this.route.snapshot.data['section'] as Section | undefined;
  tables = { budgets: 'budgets', goals: 'savings_goals', bills: 'bills' };
  titles = { budgets: 'Budgets', goals: 'Savings goals', bills: 'Bills & subscriptions' };
  names = { budgets: 'budget', goals: 'goal', bills: 'bill or subscription' };
  sections: Section[] = ['budgets', 'bills', 'goals'];
  data = signal<Awaited<ReturnType<PlanningService['load']>> | null>(null);
  loading = signal(true);
  busy = signal(false);
  error = signal('');
  today = todayUtc();
  shift = shift;
  view = signal('Upcoming');
  dialog = viewChild.required<ElementRef<HTMLDialogElement>>('editor');
  draft = signal<{
    id: string;
    record?: Budget | Bill | Goal;
    goal?: Goal;
    entry?: Contribution;
    payment?: Bill;
  } | null>(null);
  currency = signal('');
  period = signal('month');
  kind = signal('bill');
  budgetRows = computed(() => {
    const d = this.data()!;
    return budgets(d.budgets, d.expenses).filter(
      (b) =>
        !b.archived_at &&
        (this.section ||
          (b.starts_on < shift(this.today.slice(0, 7) + '-01', 1) &&
            b.ends_before > this.today.slice(0, 7) + '-01')),
    );
  });
  goalRows = computed(() => {
    const d = this.data()!;
    return d.goals
      .filter((g) => !g.archived_at)
      .map((g) => {
        const entries = d.entries.filter((c) => c.goal_id === g.id);
        return { ...g, entries, ...savings(g, entries, this.today) };
      });
  });
  bills = computed(() =>
    this.data()!
      .bills.filter((b) => !b.archived_at)
      .sort((a, b) => a.next_due_on.localeCompare(b.next_due_on)),
  );
  visibleBills = computed(() =>
    this.bills().filter(
      (b) => !this.section || b.next_due_on < this.today === (this.view() === 'Overdue'),
    ),
  );
  commitments = computed(() => {
    const totals = new Map<string, { all: bigint; subs: bigint }>();
    for (const b of this.bills()) {
      if (!b.repeat_unit) continue;
      const cost = BigInt(b.expected_amount_minor) * BigInt(monthlyCount(b, this.today));
      const row = totals.get(b.currency) || { all: 0n, subs: 0n };
      row.all += cost;
      if (b.kind === 'subscription') row.subs += cost;
      totals.set(b.currency, row);
    }
    return [...totals];
  });
  payments = computed(() => {
    const d = this.data()!;
    return d.payments
      .map((p) => ({
        ...p,
        bill: d.bills.find((b) => b.id === p.bill_id),
        expense: d.expenses.find((t) => t.id === p.transaction_id),
      }))
      .sort((a, b) => b.paid_at.localeCompare(a.paid_at));
  });
  matches = computed(() => {
    const b = this.draft()?.payment,
      d = this.data()!;
    return b
      ? d.expenses
          .filter(
            (t) =>
              t.currency === b.currency &&
              (!b.account_id || b.account_id === t.account_id) &&
              !d.payments.some((p) => p.transaction_id === t.id),
          )
          .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
      : [];
  });
  async ngOnInit() {
    await this.load();
    if (this.data() && this.section && this.route.snapshot.queryParamMap.has('new')) this.open();
  }
  async load() {
    this.loading.set(true);
    this.error.set('');
    try {
      this.data.set(await this.api.load(this.section));
    } catch {
      this.data.set(null);
      this.error.set('Could not load planning data. Check your connection and retry.');
    } finally {
      this.loading.set(false);
    }
  }
  scale(code: string) {
    return this.data()!.currencies.find((c) => c.code === code)!.minor_units;
  }
  money(n: number | bigint, c: string) {
    return moneyLabel(String(n), c, this.scale(c));
  }
  decimal(n?: number) {
    return n ? decimalAmount(String(n), this.scale(this.currency())) : '';
  }
  allocation(b: Budget | undefined, id: string) {
    return this.decimal(b?.budget_allocations.find((a) => a.category_id === id)?.amount_minor);
  }
  category(id: string | null) {
    return this.data()!.categories.find((c) => c.id === id)?.name;
  }
  account(id: string | null) {
    return this.data()!.accounts.find((c) => c.id === id)?.name;
  }
  open(record?: Budget | Bill | Goal, goal?: Goal, entry?: Contribution, payment?: Bill) {
    this.error.set('');
    this.currency.set(
      record?.currency ||
        goal?.currency ||
        this.data()!.currencies.find((c) => c.code === 'USD')?.code ||
        this.data()!.currencies[0].code,
    );
    this.period.set(record && 'period' in record ? record.period : 'month');
    this.kind.set(record && 'kind' in record ? record.kind : 'bill');
    this.draft.set({
      record,
      goal,
      entry,
      payment,
      id: entry?.id || record?.id || crypto.randomUUID(),
    });
    this.dialog().nativeElement.showModal();
  }
  close() {
    this.dialog().nativeElement.close();
    this.draft.set(null);
    this.error.set('');
  }
  async commit(action: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
      this.close();
      await this.load();
    } catch (e) {
      this.error.set(
        e instanceof RangeError
          ? e.message
          : e instanceof Error && e.message === 'invalid_amount'
            ? 'Enter a positive amount with the correct currency precision.'
            : 'Could not save. Check dates, references and allocation totals, or refresh to check for changes.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  archive(row: Plan) {
    if (confirm('Archive ' + row.name + '?'))
      this.commit(() =>
        this.api.save(this.tables[this.section!], row.id, row.updated_at, {
          archived_at: new Date().toISOString(),
        }),
      );
  }
  remove(c: Contribution) {
    if (confirm('Remove this contribution?')) this.commit(() => this.api.remove(c));
  }
  submit(form: HTMLFormElement) {
    const f = new FormData(form),
      get = (key: string) => String(f.get(key) || '').trim();
    const { id, record: r, entry, goal, payment } = this.draft()!;
    const code = this.currency(),
      parse = (key: string) => parseMoney(get(key), this.scale(code));
    this.commit(async () => {
      if (payment) return this.api.pay(payment, get('transaction'));
      const amount = parse('amount');
      if (goal)
        return this.api.save('goal_contributions', id, entry?.updated_at || null, {
          amount_minor: amount,
          ...(!entry && { goal_id: goal.id, currency: code, idempotency_key: id }),
        });
      const name = get('name'),
        date = get('date'),
        version = r?.updated_at || null;
      const common = { name, ...(!r && { currency: code }) };
      if (this.section === 'budgets') {
        const period = this.period();
        const end =
          period === 'custom'
            ? shift(get('end'), 0, 1)
            : period === 'week'
              ? shift(date, 0, 7)
              : shift(date, 1);
        if (end <= date) {
          throw new RangeError('Choose an end date on or after the start date.');
        }
        const lines = this.data()!
          .categories.filter((c) => get(c.id))
          .map((c) => ({ category_id: c.id, amount_minor: parse(c.id) }));
        if (lines.reduce((sum, l) => sum + BigInt(l.amount_minor), 0n) > BigInt(amount))
          throw new RangeError('Category allocations exceed the budget limit.');
        return this.api.save('budgets', id, version, {
          p_name: name,
          p_currency: code,
          p_start: date,
          p_end: end,
          p_period: period,
          p_roll: f.has('roll'),
          p_warning: Number(get('warning')),
          p_limit: amount,
          p_lines: lines,
        });
      }
      if (this.section === 'goals')
        return this.api.save('savings_goals', id, version, {
          ...common,
          target_minor: amount,
          target_on: date || null,
        });
      const unit = get('unit') || null;
      const anchor =
        r && 'next_due_on' in r && r.next_due_on === date && r.repeat_unit === unit
          ? r.schedule_anchor || date
          : date;
      return this.api.save('bills', id, version, {
        ...common,
        kind: this.kind(),
        expected_amount_minor: amount,
        account_id: get('account') || null,
        next_due_on: date,
        schedule_anchor: anchor,
        repeat_unit: unit,
        repeat_every: unit ? Number(get('interval')) : null,
      });
    });
  }
}
