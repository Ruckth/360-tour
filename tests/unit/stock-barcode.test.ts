import { describe, expect, it } from 'vitest';
import { barcodeCheckDigitOk, barcodeForms, looksLikeBarcode, normalizeBarcode, sameBarcode } from '../../convex/shared/commerce/barcode';
import { createScanReader } from '../../src/components/stock/scan/scan-keys';

describe('barcodes', () => {
  it('trims and folds full-width digits, and treats UPC-A and its EAN-13 form as one', () => {
    expect(normalizeBarcode('  ８８５０１２３ ')).toBe('8850123');
    expect(normalizeBarcode(undefined)).toBe('');
    // The same number with its zeros in front taken away or added, the code as given first.
    for (const code of ['036000291452', '0036000291452', '36000291452']) {
      expect(barcodeForms(code)[0], code).toBe(code);
      expect(barcodeForms(code), code).toEqual(expect.arrayContaining(['036000291452', '0036000291452', '36000291452']));
    }
    // Other codes, and numbers too short without their zeros, are only themselves.
    expect(barcodeForms('ABC-01234')).toEqual(['ABC-01234']);
    expect(barcodeForms('00001234')).toEqual(['00001234']);
    expect(barcodeForms('  ')).toEqual([]);
    expect(sameBarcode('036000291452', ' 0036000291452')).toBe(true);
    expect(sameBarcode('', '')).toBe(false);
  });

  it('looks a term up as a barcode only when it could be one', () => {
    expect(looksLikeBarcode('8850123456789')).toBe(true);
    expect(looksLikeBarcode('SH-001')).toBe(true);
    for (const term of ['robe', '123', 'bath robe 2', '1'.repeat(65)]) expect(looksLikeBarcode(term), term).toBe(false);
  });

  it('checks the last digit of EAN and UPC numbers only', () => {
    for (const good of ['4006381333931', '96385074', '036000291452', '00036000291452', 'ABC-123', '12345']) expect(barcodeCheckDigitOk(good), good).toBe(true);
    for (const bad of ['4006381333932', '96385075', '036000291453']) expect(barcodeCheckDigitOk(bad), bad).toBe(false);
  });
});

/** Types `keys` with `gap` ms between them and returns each step. */
function type(keys: (string | [key: string, code: string, shift?: boolean])[], gap = 10, reader = createScanReader()) {
  let at = 1000;
  return { reader, steps: keys.map((entry) => {
    const [key, code, shiftKey] = typeof entry === 'string' ? [entry, /\d/.test(entry) ? `Digit${entry}` : entry, false] : entry;
    at += gap;
    return reader.push({ key, code, shiftKey: Boolean(shiftKey), ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, timeStamp: at });
  }) };
}
const scanned = (steps: { kind: string; code?: string }[]) => steps.flatMap((step) => (step.kind === 'scan' ? [step.code] : []));

describe('handheld scanner keys', () => {
  it('reads a fast run ended by Enter or Tab, and swallows a second end key', () => {
    expect(scanned(type([...'8850123456789', 'Enter']).steps)).toEqual(['8850123456789']);
    expect(scanned(type([...'SH-1', 'Tab']).steps)).toEqual(['SH-1']);
    expect(type([...'885012', 'Enter', 'Enter']).steps.at(-1)).toEqual({ kind: 'tail' });
  });

  it('leaves a person typing alone', () => {
    expect(scanned(type([...'8850123', 'Enter'], 120).steps)).toEqual([]);
    // Too short to be a code.
    expect(scanned(type([...'12', 'Enter']).steps)).toEqual([]);
    // Enter well after the digits.
    const { reader } = type([...'885012']);
    expect(reader.push({ key: 'Enter', code: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, timeStamp: 5000 }).kind).toBe('other');
  });

  it('reads key positions when the keyboard layout is not Latin', () => {
    const thai: [string, string][] = [['ๆ', 'Digit8'], ['ไ', 'Digit8'], ['ำ', 'Digit5'], ['พ', 'Digit0'], ['ๅ', 'Digit1'], ['/', 'Digit2']];
    expect(scanned(type([...thai, 'Enter']).steps)).toEqual(['885012']);
  });

  it('takes a long run with no end key after silence, and holds a short one for the rest of it', () => {
    expect(type([...'885012345']).reader.stop()).toMatchObject({ kind: 'scan', code: '885012345' });
    expect(type([...'885']).reader.stop()).toMatchObject({ kind: 'end', hold: true, chars: '885', fast: true });
    // A word typed fast is not looked up; a code with letters needs eight characters with no end key.
    expect(type([...'towel']).reader.stop()).toMatchObject({ kind: 'end' });
  });

  it('takes the whole run as a scan when any stretch of it is as fast as a scanner', () => {
    const reader = createScanReader();
    let at = 1000;
    const key = (value: string, gap: number) => reader.push({ key: value, code: `Digit${value}`, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, timeStamp: (at += gap) });
    [...'885'].forEach((digit) => key(digit, 10));
    key('0', 200);
    [...'123'].forEach((digit) => key(digit, 10));
    expect(reader.push({ key: 'Enter', code: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, timeStamp: at + 10 })).toMatchObject({ kind: 'scan', code: '8850123' });
  });

  it('leaves a short number typed fast on a number pad as a number', () => {
    expect(scanned(type([...'1250', 'Enter']).steps)).toEqual([]);
    expect(scanned(type([...'12500', 'Enter']).steps)).toEqual([]);
    expect(scanned(type([...'125000', 'Enter']).steps)).toEqual(['125000']);
  });
});
