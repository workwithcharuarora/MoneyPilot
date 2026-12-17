import { ChangeDetectorRef, Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { decimalAmount, moneyLabel, parseMoney, todayUtc } from '../../core/finance/money';
import { Transaction } from '../../core/finance/finance.service';
import {
  Area,
  Bill,
  Budget,
  Contribution,
  Goal,
  Plan,
  commitments,
  progress,
  utilization,
  shift,
  months,
  endDate,
} from './planning';
import { PlanningService } from './planning.service';

const tables = { Budgets: 'budgets', Bills: 'bills', Goals: 'savings_goals' };
const titles = { Budgets: 'budget', Bills: 'bill', Goals: 'goal' };
type Mode = 'plan' | 'archive' | 'payment' | 'contribution' | 'remove';
@Component({
  selector: 'app-planner',
  imports: [RouterLink],
  templateUrl: './planner.html',
  styleUrls: ['../../core/finance/finance.css', './planner.css'],
})
export class Planner {
  private changes = inject(ChangeDetectorRef);
  private api = inject(PlanningService);
  private route = inject(ActivatedRoute);
  area: Area = this.route.snapshot.data['heading'] ?? 'Dashboard';
  dashboard = this.area === 'Dashboard';
  section = this.area === 'Dashboard' ? 'Budgets' : this.area;
  title = titles[this.section];
  dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  data = signal<Awaited<ReturnType<PlanningService['load']>> | null>(null);
  loading = signal(false);
  busy = signal(false);
  error = signal('');
  message = signal('');
  matches = signal<Transaction[]>([]);
  today = todayUtc();
  first = this.today.slice(0, 7) + '-01';
  next = months(this.first, 1);
  shift = shift;
  view = 'All';
  mode: Mode = 'plan';
  editing = false;
  selected?: Plan;
  budget?: Budget;
  bill?: Bill;
  goal?: Goal;
  entry?: Contribution;
  currency = '';
  cadence = '';
  kind = '';
  key = '';
  archived = false;
  budgets: { b: Budget; stats: ReturnType<typeof utilization> }[] = [];
  goals: { g: Goal; stats: ReturnType<typeof progress> }[] = [];
  bills: Bill[] = [];
  totals: ReturnType<typeof commitments> = [];
  names = new Map<string, string>();
  constructor() {
    void this.load(true);
  }
  async load(initial = false) {
    this.loading.set(true);
    this.error.set('');
    try {
      const d = await this.api.load(this.area);
      this.data.set(d);
      this.names = new Map([...d.categories, ...d.bills, ...d.accounts].map((x) => [x.id, x.name]));
      this.budgets = d.budgets
        .filter(
          (b) =>
            !this.dashboard ||
            (!b.archived_at && b.starts_on < this.next && b.ends_before > this.first),
        )
        .sort((a, b) => b.starts_on.localeCompare(a.starts_on))
        .map((b) => ({ b, stats: utilization(b, d.budgets) }));
      this.goals = d.goals
        .filter((g) => !this.dashboard || !g.archived_at)
        .map((g) => ({ g, stats: progress(g, d.entries, this.today) }));
      d.payments.sort((a, b) => b.due_on.localeCompare(a.due_on));
      this.bills = d.bills.sort((a, b) => (a.next_due_on ?? '').localeCompare(b.next_due_on ?? ''));
      this.totals = commitments(d.bills, d.payments, this.first);
      if (initial && !this.dashboard && this.route.snapshot.queryParamMap.has('new'))
        this.open('plan');
    } catch {
      this.data.set(null);
      this.error.set('Could not load plans. Retry to refresh your data.');
    } finally {
      this.loading.set(false);
    }
  }
  get visibleBills() {
    return this.bills.filter((b) =>
      this.view === 'Archived'
        ? !!b.archived_at
        : !b.archived_at &&
          (this.view === 'All' ||
            (this.view === 'Overdue' ? b.next_due_on < this.today : b.next_due_on >= this.today)),
    );
  }
  scale(code: string) {
    const c = this.data()?.currencies.find((c) => c.code === code);
    if (!c) throw Error('currency');
    return c.minor_units;
  }
  money(v: string | number | bigint, c: string) {
    return moneyLabel(String(v), c, this.scale(c));
  }
  decimal(v?: number | string) {
    return v ? decimalAmount(String(v), this.scale(this.currency)) : '';
  }
  async open(mode: Mode, p?: Plan, e?: Contribution) {
    if (this.busy()) return;
    this.mode = mode;
    this.selected = p;
    this.entry = e;
    this.editing = mode === 'contribution' ? !!e : !!p;
    this.budget = this.area === 'Budgets' ? (p as Budget) : undefined;
    this.goal = this.area === 'Goals' ? (p as Goal) : undefined;
    this.bill = this.area === 'Bills' ? (p as Bill) : undefined;
    this.currency =
      p?.currency ??
      this.data()!.currencies.find((c) => c.code === 'USD')?.code ??
      this.data()!.currencies[0]?.code ??
      '';
    this.cadence = this.budget?.cadence ?? 'month';
    this.kind = this.bill?.kind ?? 'bill';
    this.key = crypto.randomUUID();
    this.message.set('');
    this.changes.detectChanges();
    this.dialog().nativeElement.showModal();
    if (mode === 'payment' && this.bill) {
      this.busy.set(true);
      this.matches.set([]);
      try {
        const used = new Set(this.data()!.payments.map((p) => p.transaction_id));
        this.matches.set(
          (await this.api.expenses(this.bill))
            .filter((t) => !used.has(t.id))
            .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)),
        );
      } catch {
        this.message.set('Could not load expenses. Close and try again.');
      } finally {
        this.busy.set(false);
      }
    }
  }
  async save(form: HTMLFormElement) {
    if (this.busy() || !form.reportValidity()) return;
    this.busy.set(true);
    this.message.set('');
    const values = new FormData(form),
      get = (k: string) => String(values.get(k) ?? '').trim();
    const currency = this.currency,
      p = this.selected,
      table = tables[this.section];
    const amount = (k = 'amount') => parseMoney(get(k), this.scale(currency));
    try {
      if (this.mode === 'archive')
        await this.api.write(table, { archived_at: new Date().toISOString() }, p);
      else if (this.mode === 'remove') await this.api.write('goal_contributions', null, this.entry);
      else if (this.mode === 'payment') {
        await this.api.write('bill_payments', {
          bill_id: p!.id,
          due_on: this.bill!.next_due_on,
          transaction_id: get('transaction'),
        });
        this.view = 'All';
      } else if (this.mode === 'contribution') {
        await this.api.write(
          'goal_contributions',
          {
            amount_minor: amount(),
            ...(this.entry ? {} : { goal_id: p!.id, currency, idempotency_key: this.key }),
          },
          this.entry,
        );
      } else {
        const name = get('name');
        if (!name) throw Error('Enter a name.');
        const base = { name, ...(p ? {} : { id: this.key, currency }) };
        if (this.area === 'Budgets') {
          const start = get('date'),
            end = endDate(start, this.cadence, get('last'));
          if (end <= start || end.length !== 10) throw Error('Check the budget dates.');
          const items = this.data()!
            .categories.filter((c) => get(c.id))
            .map((c) => ({ category_id: c.id, amount_minor: amount(c.id) }));
          if (items.reduce((s, i) => s + BigInt(i.amount_minor), 0n) > BigInt(amount()))
            throw Error('Allocations exceed the limit.');
          await this.api.budget({
            p_id: p?.id ?? this.key,
            p_version: p?.updated_at ?? null,
            p_currency: currency,
            p_name: name,
            p_limit: amount(),
            p_start: start,
            p_end: end,
            p_cadence: this.cadence,
            p_warning: Number(get('warning')),
            p_roll: !!get('roll'),
            p_items: items,
          });
        } else if (this.area === 'Bills') {
          const unit = get('unit') || null;
          if (!unit && this.kind === 'subscription') throw Error('Select a recurring schedule.');
          await this.api.write(
            table,
            {
              ...base,
              kind: this.kind,
              expected_amount_minor: amount(),
              account_id: get('account') || null,
              next_due_on: get('date'),
              repeat_unit: unit,
              repeat_every: unit ? Number(get('every')) : null,
              ...(p && (this.bill?.next_due_on !== get('date') || this.bill?.repeat_unit !== unit)
                ? { anchor_day: null }
                : {}),
            },
            p,
          );
          this.view = 'All';
        } else
          await this.api.write(
            table,
            { ...base, target_minor: amount(), target_on: get('date') || null },
            p,
          );
        this.archived = false;
      }
      this.dialog().nativeElement.close();
      await this.load();
    } catch (e) {
      this.message.set(
        e instanceof Error && e.message === 'invalid_amount'
          ? 'Use a positive amount with the correct currency precision.'
          : e instanceof Error && /^(Enter |Select |Check |Allocations )/.test(e.message)
            ? e.message
            : 'Could not save. Check for duplicates or changes in another session and refresh before retrying.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
