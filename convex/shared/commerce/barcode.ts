/** Barcode rules shared by the server and the screens. A barcode is stored as text: any printed code, not only digits. */
export const BARCODE_MAX_LENGTH = 64;

/** The form a barcode is compared in: full-width digits read as digits, outer spaces dropped. */
export const normalizeBarcode = (value: string | null | undefined) => (value ?? '').normalize('NFKC').trim();

/**
 * Every way one barcode may be written. An EAN or UPC is the same number with zeros in front, up to 14 digits: some
 * scanners read a UPC-A (12) as an EAN-13, and a spreadsheet import drops the leading zeros.
 */
export function barcodeForms(value: string): string[] {
  const code = normalizeBarcode(value);
  if (!code) return [];
  const core = /^\d{7,14}$/.test(code) ? code.replace(/^0+/, '') : '';
  // Shorter than that without its zeros, it is some other kind of code.
  if (core.length < 7) return [code];
  return [...new Set([code, core, ...[8, 11, 12, 13, 14].filter(length => length >= core.length).map(length => core.padStart(length, '0'))])];
}

export const sameBarcode = (a: string | null | undefined, b: string | null | undefined) => {
  const code = normalizeBarcode(a);
  return code !== '' && barcodeForms(code).includes(normalizeBarcode(b));
};

/** An EAN or UPC as printed on a packet. Where it is also some item's SKU, the barcode is what was scanned. */
export const isPrintedNumber = (term: string) => /^\d{8,14}$/.test(normalizeBarcode(term));

/** A search term worth looking up as a barcode: one word with a digit in it. */
export const looksLikeBarcode = (term: string) => term.length >= 4 && term.length <= BARCODE_MAX_LENGTH && /^\S*\d\S*$/.test(term);

/** False for an EAN or UPC sized number whose last digit doesn't match the others. Other codes have no check. */
export function barcodeCheckDigitOk(value: string): boolean {
  const code = normalizeBarcode(value);
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return true;
  // GS1: from the right, the digits before the check digit weigh 3, 1, 3, 1, …
  const sum = [...code.slice(0, -1)].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(code[code.length - 1]);
}
