import {
  Bill,
  Budget,
  Contribution,
  Goal,
  Payment,
  commitments,
  endDate,
  months,
  occurrences,
  progress,
  utilization,
} from './planning';

describe('Planning periods', () => {
  it('uses exclusive UTC ends and clamps leap days', () => {
    expect(endDate('2024-02-29', 'week', '')).toBe('2024-03-07');
    expect(endDate('2024-01-31', 'month', '')).toBe('2024-02-29');
    expect(endDate('2024-01-01', 'custom', '2024-02-29')).toBe('2024-03-01');
    expect(months('2024-02-29', 12)).toBe('2025-02-28');
  });
  const prior = {
    id: 'prior',
    updated_at: '',
    name: 'Home',
    archived_at: null,
    starts_on: '2026-01-01',
    cadence: 'month',
    warning_pct: 80,
    rollover: false,
    allocations: {},
    currency: 'CAD',
    match_name: 'home',
    limit_minor: 100,
    ends_before: '2026-02-01',
    spending: { food: '60' },
  } as Budget;
  const current = {
    ...prior,
    starts_on: prior.ends_before,
    ends_before: '2026-03-01',
    allocations: { food: '70' },
    spending: { food: '100', other: '26' },
    rollover: true,
  };
  it('only carries positive unused base limits from a unique matching period', () => {
    expect(utilization(current, [prior])).toMatchObject({ carry: 40n, left: 14n, pct: 90 });
    expect(utilization({ ...current, rollover: false }, [prior]).left).toBe(-26n);
    expect(utilization(current, [{ ...prior, currency: 'USD' }]).carry).toBe(0n);
    expect(utilization(current, [prior, prior]).ambiguous).toBe(true);
    expect(utilization(current, [{ ...prior, spending: { food: '101' } }]).carry).toBe(0n);
  });
  it('does not round large spending totals', () => {
    expect(
      utilization({ ...current, spending: { food: '9007199254740991', other: '2' } }, []).used,
    ).toBe(9007199254740993n);
  });
});
describe('Recurring costs', () => {
  const first = '2024-02-01';
  const b = {
    next_due_on: '2024-01-31',
    repeat_unit: 'day',
    repeat_every: 1,
    currency: 'USD',
    expected_amount_minor: 123,
    kind: 'subscription',
  } as Bill;
  it('counts due dates within the calendar month', () => {
    expect(occurrences(b, first)).toBe(29);
    expect(occurrences({ ...b, repeat_unit: 'week' }, first)).toBe(4);
    expect(occurrences({ ...b, repeat_unit: 'month' }, first)).toBe(1);
    expect(occurrences({ ...b, repeat_unit: 'month', repeat_every: 2 }, first)).toBe(0);
    expect(occurrences({ ...b, repeat_unit: 'year' }, first)).toBe(0);
    expect(occurrences({ ...b, repeat_unit: null }, first)).toBe(0);
  });
  it('includes paid recurring occurrences without combining currencies', () => {
    const p = {
      currency: 'CAD',
      kind: 'bill',
      recurring: true,
      amount_minor: 22,
      due_on: first,
    } as Payment;
    expect(commitments([b], [p, { ...p, recurring: false }], first)).toEqual([
      ['USD', { all: 3567n, subs: 3567n }],
      ['CAD', { all: 22n, subs: 0n }],
    ]);
  });
});
it('isolates contributions and rounds required monthly savings up', () => {
  const g = { id: 'a', target_on: '2026-04-20', target_minor: 100 } as Goal;
  const rows = [
    { goal_id: 'a', amount_minor: 21 },
    { goal_id: 'b', amount_minor: 500 },
  ] as Contribution[];
  expect(progress(g, rows, '2026-02-11')).toMatchObject({
    saved: 21n,
    monthly: 27n,
    remaining: 79n,
    pct: 21,
  });
  expect(progress({ ...g, target_minor: 20 }, rows, '2026-02-11').remaining).toBe(0n);
});
