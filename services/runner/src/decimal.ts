/**
 * Exact money arithmetic. Amounts are BigInt "units" with 4 decimal places,
 * so 12.34 is 123400n. Floating point never touches a reported number.
 */
export const SCALE = 4;
const F = 10n ** BigInt(SCALE);

/** Parse "1234.5", "1,234.50" or "0.0001". Returns undefined for anything else (currency signs, exponents, >4 decimals). */
export function parseDecimal(raw: string): bigint | undefined {
  let s = raw.trim();
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  const m = s.match(/^(-?)(\d+)(?:\.(\d{1,4}))?$/);
  if (!m) return undefined;
  const [, sign, int, frac = ''] = m;
  const units = BigInt(int as string) * F + BigInt((frac + '0000').slice(0, SCALE));
  return sign === '-' ? -units : units;
}

/** Non-negative whole number, e.g. a lead count. */
export function parseCount(raw: string): bigint | undefined {
  const s = raw.trim();
  return /^\d+$/.test(s) ? BigInt(s) : undefined;
}

/** a / b rounded half away from zero, all in BigInt. */
export function divRound(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new RangeError('division by zero');
  const neg = a < 0n !== b < 0n;
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const q = (x * 2n + y) / (2n * y);
  return neg ? -q : q;
}

/** Format units with `dp` decimals (rounded half up), e.g. 123456n → "12.35" at dp 2. */
export function formatUnits(units: bigint, dp = 2): string {
  const step = 10n ** BigInt(SCALE - dp);
  const rounded = divRound(units, step);
  const neg = rounded < 0n;
  const abs = neg ? -rounded : rounded;
  const p = 10n ** BigInt(dp);
  const int = abs / p;
  const frac = (abs % p).toString().padStart(dp, '0');
  const intStr = int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${intStr}${dp > 0 ? `.${frac}` : ''}`;
}

/** Cost per lead in units, or null when there are no leads (shown as N/A, never as 0 or infinity). */
export function costPerLead(spendUnits: bigint, leads: bigint): bigint | null {
  return leads === 0n ? null : divRound(spendUnits, leads);
}
