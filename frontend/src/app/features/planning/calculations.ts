export interface Piece {
  category_id: string | null;
  amount_minor: number;
}
export interface Expense extends Piece {
  id: string;
  currency: string;
  account_id: string;
  occurred_at: string;
  description: string | null;
  transaction_splits: Piece[];
}
export interface Plan {
  id: string;
  updated_at: string;
  name: string;
  currency: string;
  archived_at: string | null;
}
export interface Budget extends Plan {
  starts_on: string;
  ends_before: string;
  limit_minor: number;
  period: string;
  warning_pct: number;
  rollover: boolean;
  budget_allocations: Piece[];
}
export interface Bill extends Plan {
  next_due_on: string;
  schedule_anchor: string | null;
  expected_amount_minor: number;
  kind: string;
  account_id: string | null;
  repeat_unit: string | null;
  repeat_every: number | null;
}
export interface Contribution {
  id: string;
  updated_at: string;
  amount_minor: number;
  contributed_at: string;
}
export interface Goal extends Plan {
  target_on: string | null;
  target_minor: number;
}
export function shift(day: string, months = 0, days = 0) {
  const d = new Date(day + 'T00:00:00Z'),
    original = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months, 1);
  const last = new Date(d);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  d.setUTCDate(Math.min(original, last.getUTCDate()) + days);
  return d.toISOString().slice(0, 10);
}
function index(day: string) {
  return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
}
export function monthlyCount(b: Bill, today: string) {
  if (!b.repeat_unit) return 0;
  const start = today.slice(0, 7) + '-01',
    end = shift(start, 1),
    anchor = b.schedule_anchor || b.next_due_on;
  const n = b.repeat_every || 1;
  if (['year', 'month'].includes(b.repeat_unit)) {
    const diff = index(start) - index(anchor);
    return +(diff >= 0 && diff % (n * (b.repeat_unit === 'year' ? 12 : 1)) === 0);
  }
  const step = n * (b.repeat_unit === 'week' ? 7 : 1);
  const before = (date: string) =>
    Math.max(0, Math.ceil((Date.parse(date) - Date.parse(anchor)) / 86400000 / step));
  return before(end) - before(start);
}
export function progress(value: bigint, target: bigint) {
  const left = target - value;
  return {
    value,
    target,
    left: left > 0n ? left : 0n,
    over: left < 0n ? -left : 0n,
    pct: (value * 100n) / target,
  };
}
export function savings(g: Goal, entries: Contribution[], today: string) {
  const p = progress(
    entries.reduce((v, c) => v + BigInt(c.amount_minor), 0n),
    BigInt(g.target_minor),
  );
  const months = BigInt(Math.max(1, index(g.target_on || today) - index(today) + 1));
  return { ...p, monthly: (p.left + months - 1n) / months };
}
export function budgets(rows: Budget[], expenses: Expense[]) {
  const history = new Map<string, bigint>();
  return [...rows]
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on))
    .map((b) => {
      const totals = new Map<string | null, bigint>();
      for (const t of expenses) {
        const date = new Date(t.occurred_at).toISOString().slice(0, 10);
        if (t.currency !== b.currency || date < b.starts_on || date >= b.ends_before) continue;
        for (const part of t.transaction_splits.length ? t.transaction_splits : [t]) {
          totals.set(
            part.category_id,
            (totals.get(part.category_id) || 0n) + BigInt(part.amount_minor),
          );
        }
      }
      const lines = b.budget_allocations.map((a) => ({
        ...a,
        ...progress(totals.get(a.category_id) || 0n, BigInt(a.amount_minor)),
      }));
      const spent = lines.length
        ? lines.reduce((s, l) => s + l.value, 0n)
        : [...totals.values()].reduce((s, v) => s + v, 0n);
      const key = b.currency + b.name.trim().toLowerCase();
      const carry = b.rollover ? history.get(key + b.starts_on) || 0n : 0n;
      const p = progress(spent, BigInt(b.limit_minor) + carry);
      history.set(key + b.ends_before, p.left);
      return { ...b, ...p, carry, lines };
    })
    .reverse();
}
