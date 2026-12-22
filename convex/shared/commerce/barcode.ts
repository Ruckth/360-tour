/** Barcode rules shared by the server and the screens. A barcode is stored as text: any printed code, not only digits. */
export const BARCODE_MAX_LENGTH = 64;

/** The form a barcode is compared in: full-width digits read as digits, outer spaces dropped. */
export const normalizeBarcode = (value: string | null | undefined) => (value ?? '').normalize('NFKC').trim();

/**
 * Every way one barcode may be written. A UPC-A (12 digits) is read by some scanners as an EAN-13 with a leading 0,
 * so the two are the same code.
 */
export function barcodeForms(value: string): string[] {
  const code = normalizeBarcode(value);
  if (!code) return [];
  if (/^\d{12}$/.test(code)) return [code, `0${code}`];
  if (/^0\d{12}$/.test(code)) return [code, code.slice(1)];
  return [code];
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
