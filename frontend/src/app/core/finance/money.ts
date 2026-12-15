export const maxMinor = 9007199254740991n;

export function parseMoney(input: string, scale: number, signed = false): string {
  const match = /^(-?)(\d{1,16})(?:\.(\d+))?$/.exec(input.trim());
  if (!match || (!signed && match[1]) || (match[3]?.length ?? 0) > scale) {
    throw new Error('invalid_amount');
  }
  const minor = BigInt(match[2] + (match[3] ?? '').padEnd(scale, '0'));
  if (minor > maxMinor || (!signed && minor === 0n)) throw new Error('invalid_amount');
  return (match[1] ? -minor : minor).toString();
}

export function decimalAmount(value: string, scale: number): string {
  const digits = value.replace(/^-/, '').padStart(scale + 1, '0');
  const magnitude = scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits;
  return (value.startsWith('-') ? '-' : '') + magnitude;
}

export function moneyLabel(value: string, currency: string, scale: number): string {
  const [whole, fraction] = decimalAmount(value, scale).split('.');
  return (
    currency +
    ' ' +
    (value.startsWith('-') ? '−' : '') +
    BigInt(whole.replace('-', '')).toLocaleString() +
    (fraction ? '.' + fraction : '')
  );
}

export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

export function nextDay(date: string) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export function totalByCurrency<T>(
  rows: readonly T[],
  currency: (row: T) => string,
  amount: (row: T) => string,
) {
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    const code = currency(row);
    totals.set(code, (totals.get(code) ?? 0n) + BigInt(amount(row)));
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b));
}
