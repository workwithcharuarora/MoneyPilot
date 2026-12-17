import {
  Bill,
  Budget,
  Contribution,
  Expense,
  Goal,
  budgets,
  monthlyCount,
  savings,
  shift,
} from './calculations';
describe('Planning calculations', () => {
  const jan = {
    name: 'Home',
    currency: 'USD',
    limit_minor: 100,
    starts_on: '2028-01-01',
    ends_before: '2028-02-01',
    budget_allocations: [{ category_id: 'rent', amount_minor: 100 }],
  } as Budget;
  const expense = {
    currency: 'USD',
    amount_minor: 100,
    occurred_at: '2028-01-31T23:59:59Z',
    transaction_splits: [
      { category_id: 'rent', amount_minor: 80 },
      { category_id: 'fee', amount_minor: 20 },
    ],
  } as Expense;
  it('uses split pieces exactly once, respecting exclusive UTC boundaries and currencies', () => {
    const [row] = budgets(
      [jan],
      [expense, { ...expense, currency: 'CAD' }, { ...expense, occurred_at: '2028-02-01T00:00Z' }],
    );
    expect(row.pct).toBe(80n);
    expect(budgets([{ ...jan, budget_allocations: [] }], [expense])[0].value).toBe(100n);
  });
  it('carries only the previous unused amount when enabled', () => {
    const feb = { ...jan, starts_on: jan.ends_before, ends_before: '2028-03-01' };
    expect(budgets([jan, feb], [expense])[0].target).toBe(100n);
    expect(budgets([jan, { ...feb, rollover: true }], [expense])[0].target).toBe(120n);
    expect(budgets([jan], [expense, expense])[0].over).toBe(60n);
  });
  it('counts calendar commitments starting on the anchor', () => {
    const bill = { schedule_anchor: '2028-02-01', repeat_every: 1, repeat_unit: 'day' } as Bill;
    expect(monthlyCount(bill, '2028-02-15')).toBe(29);
    expect(monthlyCount({ ...bill, repeat_unit: 'week' }, '2028-02-15')).toBe(5);
    expect(monthlyCount({ ...bill, repeat_unit: 'year' }, '2028-03-01')).toBe(0);
    expect(shift('2028-01-31', 1)).toBe('2028-02-29');
  });
  it('rounds savings up to a whole minor unit and clamps completed goals', () => {
    const goal = { target_minor: 100, target_on: '2028-03-31' } as Goal;
    const entry = { amount_minor: 51 } as Contribution;
    expect(savings(goal, [entry], '2028-02-01').monthly).toBe(25n);
    expect(savings(goal, [entry, entry], '2028-02-01').left).toBe(0n);
  });
});
