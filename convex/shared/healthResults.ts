import { PRESET_FORMS } from './visitActivities';

/**
 * Vital signs, body scan and blood test numbers: the boxes, the limits that catch typing mistakes and
 * how much change is worth a second look at the typing. None of it is a medical range, and nothing
 * here says what a number means. Pure.
 */

export type ResultKind = 'vitals' | 'scan' | 'lab';
export type ResultValue = { key: string; label: string; value: number | string; unit: string; low?: number; high?: number };
export type Metric = { key: string; label: string; unit: string; min: number; max: number };

const fields = (formKey: string): Metric[] => PRESET_FORMS.find(form => form.key === formKey)!.questions
  .map(({ key, label, unit, min, max }) => ({ key, label, unit: unit ?? '', min: min!, max: max! }));
/** The boxes of the two staff forms that feed the charts (their questions are locked). */
export const VITAL_METRICS = fields('vitals');
export const SCAN_METRICS = fields('bodyscan');
export const METRICS: readonly Metric[] = [...VITAL_METRICS, ...SCAN_METRICS];
export const metricsOf = (kind: ResultKind) => kind === 'vitals' ? VITAL_METRICS : kind === 'scan' ? SCAN_METRICS : [];
export const metricByKey = (key: string) => METRICS.find(metric => metric.key === key);

export const LAB_ROWS_MAX = 60;

/** A difference from the last result large enough to ask "is this typed right?" once. */
const BIG_CHANGE: Record<string, number> = {
  sys: 30, dia: 20, pulse: 30, temp: 1.5, weight: 5, fat: 5, muscle: 4, visc: 4, ra: 0.6, la: 0.6, tr: 3, rl: 1.5, ll: 1.5,
};
export function veryDifferent(key: string, value: number, last: number): boolean {
  const limit = BIG_CHANGE[key];
  if (limit !== undefined) return Math.abs(value - last) > limit;
  return last !== 0 && value !== 0 && (value / last > 1.5 || value / last < 1 / 1.5);
}

/** How a lab row is matched with the same test of an earlier report. */
export const labKey = (label: string, unit: string) => `${label.trim().toLowerCase().replace(/\s+/g, ' ')}|${unit.trim().toLowerCase()}`;

/** How many digits a number has after its point, as it was typed or read. */
export function decimalsOf(value: number): number {
  const [digits, power] = String(value).split('e');
  return Math.min(20, Math.max(0, (digits.split('.')[1]?.length ?? 0) - Number(power ?? 0)));
}
/** A result exactly as stored, never rounded and never in powers of ten. */
export const exactNumber = (value: number) => value.toFixed(decimalsOf(value));
/** `a − b` to the finer precision of the two: zero only when they are the same. */
export const exactDifference = (a: number, b: number) => Number((a - b).toFixed(Math.max(decimalsOf(a), decimalsOf(b))));

/**
 * One reading of a typed or printed number, for values and ranges alike. A comma separates thousands
 * and nothing else (`250,000`); any other comma is 'comma', to be refused, never read as a decimal
 * point. Null: not a number.
 */
export function readNumber(text: string): number | 'comma' | null {
  const plain = text.trim();
  if (/^-?(\d+(\.\d+)?|[1-9]\d{0,2}(,\d{3})+(\.\d+)?)$/.test(plain)) return Number(plain.replaceAll(',', ''));
  return /^-?[\d.]*,[\d.,]*$/.test(plain) && /\d/.test(plain) ? 'comma' : null;
}
export const USE_A_DOT = 'Use a dot for decimals.';

const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const plainNumber = (value: number) => Number.isFinite(value) && Math.abs(value) < 1e7;

/**
 * The values to store, or the words to show instead. They never repeat a value: an error can reach a log.
 * Vital signs and scans take label and unit from the built-in box, whatever was sent.
 */
export function checkValues(kind: ResultKind, values: readonly ResultValue[]): { values: ResultValue[] } | { error: string } {
  if (!values.length) return { error: 'Fill in at least one number.' };
  const seen = new Set<string>();
  const out: ResultValue[] = [];
  if (kind === 'lab') {
    if (values.length > LAB_ROWS_MAX) return { error: `A report can hold ${LAB_ROWS_MAX} tests. Save the rest as a second report.` };
    for (const row of values) {
      const label = row.label.trim(), unit = row.unit.trim();
      if (!label || label.length > 80 || unit.length > 20) return { error: 'Each test needs a name, up to 80 letters, and a short unit.' };
      let value = typeof row.value === 'string' ? row.value.trim() : row.value;
      if (typeof value === 'string') {
        const number = readNumber(value);
        // A result that is words stays as written, but never one with a decimal comma in it.
        if (number === 'comma' || number === null && /\d,(?!\d{3}(?!\d))\d/.test(value)) return { error: USE_A_DOT };
        value = number ?? value;
      }
      if (typeof value === 'string' ? !value || value.length > 60 : !plainNumber(value)) return { error: `Fill in the result of each test.` };
      const { low, high } = row;
      if ([low, high].some(n => n !== undefined && !plainNumber(n)) || low !== undefined && high !== undefined && low > high) {
        return { error: 'Check the lab’s range: the lower end must not be above the upper end.' };
      }
      const key = labKey(label, unit);
      if (seen.has(key)) return { error: 'A test is listed twice.' };
      seen.add(key);
      out.push({ key, label, value, unit, ...(low !== undefined ? { low } : {}), ...(high !== undefined ? { high } : {}) });
    }
    return { values: out };
  }
  for (const row of values) {
    const metric = metricsOf(kind).find(item => item.key === row.key);
    if (!metric || seen.has(row.key)) return { error: 'Use each box of this form once.' };
    seen.add(row.key);
    if (typeof row.value !== 'number' || !Number.isFinite(row.value) || !twoDecimals(row.value)) return { error: `${metric.label}: enter a number.` };
    if (row.value < metric.min || row.value > metric.max) return { error: `${metric.label}: enter a number from ${metric.min} to ${metric.max}.` };
    out.push({ key: metric.key, label: metric.label, value: row.value, unit: metric.unit });
  }
  const upper = out.find(row => row.key === 'sys'), lower = out.find(row => row.key === 'dia');
  if (!upper !== !lower) return { error: 'Blood pressure needs both numbers.' };
  if (upper && lower && upper.value <= lower.value) return { error: 'The upper blood pressure must be above the lower one.' };
  return { values: out };
}
