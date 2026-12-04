// ISO 4217 minor units, SIX List One (checked 2026-12-01).
// Display rounding from Intl/CLDR must not define ledger units.
const special: Record<string, number> = {
  BHD: 3,
  BIF: 0,
  CLF: 4,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  IQD: 3,
  ISK: 0,
  JOD: 3,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  PYG: 0,
  RWF: 0,
  TND: 3,
  UGX: 0,
  UYI: 0,
  UYW: 4,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
};
export function currencyDigits(currency: string): number {
  return special[currency] ?? 2;
}

export function parseProductAmount(amount: string, currency: string) {
  const digits = currencyDigits(currency);
  const [whole, fraction = '', extra] = amount.trim().split('.');
  if (
    !whole ||
    !/^\d+$/.test(whole) ||
    extra !== undefined ||
    !/^\d*$/.test(fraction) ||
    fraction.length > digits ||
    (digits === 0 && amount.includes('.'))
  )
    return 0;
  const value = Number(whole + fraction.padEnd(digits, '0'));
  return value >= 1 && value <= 100_000_000 ? value : 0;
}

export function formatProductAmount(amountMinor: number, currency: string) {
  const digits = currencyDigits(currency);
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amountMinor / 10 ** digits);
}
