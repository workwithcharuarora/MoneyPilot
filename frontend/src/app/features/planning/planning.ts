import { nextDay } from '../../core/finance/money';
export type Area = 'Budgets' | 'Bills' | 'Goals' | 'Dashboard';
export interface Row {
  id: string;
  updated_at: string;
}
export interface Plan extends Row {
  name: string;
  currency: string;
  archived_at: string | null;
}
export interface Budget extends Plan {
  match_name: string;
  limit_minor: number;
  starts_on: string;
  ends_before: string;
  cadence: string;
  warning_pct: number;
  rollover: boolean;
  spending: Record<string, string>;
  allocations: Record<string, string>;
}
export interface Bill extends Plan {
  kind: string;
  expected_amount_minor: number;
  account_id: string | null;
  next_due_on: string;
  repeat_unit: string | null;
  repeat_every: number | null;
  anchor_day: number | null;
}
export interface Payment {
  id: string;
  bill_id: string;
  transaction_id: string;
  due_on: string;
  currency: string;
  amount_minor: number;
  kind: string;
  recurring: boolean;
}
export interface Goal extends Plan {
  target_on: string | null;
  target_minor: number;
}
export interface Contribution extends Row {
  goal_id: string;
  amount_minor: number;
  currency: string;
  contributed_at: string;
}

export function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}
export function months(date: string, n: number, anchor = Number(date.slice(8))) {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() + n + 1, 0);
  d.setUTCDate(Math.min(anchor, d.getUTCDate()));
  return d.toISOString().slice(0, 10);
}
export function endDate(start: string, cadence: string, last: string) {
  return cadence === 'month'
    ? months(start, 1)
    : cadence === 'week'
      ? shift(start, 7)
      : nextDay(last);
}
function monthIndex(d: string) {
  return Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
}
export function occurrences(b: Bill, first: string) {
  if (!b.repeat_every || !b.repeat_unit || b.archived_at) return 0;
  const step = b.repeat_every,
    start = b.next_due_on,
    end = months(first, 1);
  if (start >= end) return 0;
  if (b.repeat_unit === 'week' || b.repeat_unit === 'day') {
    const period = 86400000 * step * (b.repeat_unit === 'week' ? 7 : 1);
    const before = (day: string) =>
      Math.max(0, Math.ceil((Date.parse(day) - Date.parse(start)) / period));
    return before(end) - before(first);
  }
  return (monthIndex(first) - monthIndex(start)) % (step * (b.repeat_unit === 'year' ? 12 : 1)) ===
    0
    ? 1
    : 0;
}
export function commitments(bills: Bill[], payments: Payment[], first: string) {
  const totals = new Map<string, { all: bigint; subs: bigint }>();
  function add(c: string, kind: string, value: bigint) {
    if (!value) return;
    const row = totals.get(c) ?? { all: 0n, subs: 0n };
    row.all += value;
    if (kind === 'subscription') row.subs += value;
    totals.set(c, row);
  }
  for (const b of bills)
    add(b.currency, b.kind, BigInt(occurrences(b, first)) * BigInt(b.expected_amount_minor));
  for (const p of payments)
    if (p.recurring && p.due_on >= first && p.due_on < months(first, 1))
      add(p.currency, p.kind, BigInt(p.amount_minor));
  return [...totals];
}
function spent(b: Budget) {
  return Object.values(b.spending).reduce((s, v) => s + BigInt(v), 0n);
}
const percent = (value: bigint, total: bigint) => Number((value * 1000n) / total) / 10;
export function utilization(b: Budget, all: Budget[]) {
  const prior = b.rollover
    ? all.filter(
        (p) =>
          p.currency === b.currency &&
          p.match_name === b.match_name &&
          p.ends_before === b.starts_on,
      )
    : [];
  const unused = prior.length === 1 ? BigInt(prior[0].limit_minor) - spent(prior[0]) : 0n;
  const carry = unused > 0n ? unused : 0n,
    limit = BigInt(b.limit_minor) + carry,
    used = spent(b);
  return {
    carry,
    limit,
    used,
    left: limit - used,
    pct: percent(used, limit),
    ambiguous: prior.length > 1,
    categories: [...new Set([...Object.keys(b.allocations), ...Object.keys(b.spending)])].map(
      (id) => ({ id, used: b.spending[id] ?? '0', limit: b.allocations[id] }),
    ),
  };
}
export function progress(g: Goal, entries: Contribution[], today: string) {
  const rows = entries.filter((e) => e.goal_id === g.id);
  const saved = rows.reduce((s, e) => s + BigInt(e.amount_minor), 0n),
    target = BigInt(g.target_minor);
  const remaining = target > saved ? target - saved : 0n;
  const count = g.target_on
    ? BigInt(Math.max(1, monthIndex(g.target_on) - monthIndex(today) + 1))
    : 1n;
  return {
    rows,
    saved,
    remaining,
    pct: percent(saved, target),
    monthly: (remaining + count - 1n) / count,
  };
}
