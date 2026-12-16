/**
 * Thai national ID and Thai tax ID numbers: 13 digits whose last digit is a mod-11 check digit over the
 * first 12 (weights 13…2). Juristic (company) tax IDs use the same rule. Pure: the intake document
 * reader, the partner portal and the partner payout rules share it.
 */
export function thaiIdValid(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false;
  const sum = [...digits.slice(0, 12)].reduce((total, d, i) => total + Number(d) * (13 - i), 0);
  return (11 - (sum % 11)) % 10 === Number(digits[12]);
}

/** The digits of a typed ID ("1-1020-12345-67-3", "1 1020 …"), or null when it isn't 13 digits with a valid check digit. */
export function thaiIdDigits(value: string): string | null {
  const digits = value.replace(/[\s-]/g, '');
  return thaiIdValid(digits) ? digits : null;
}

/** "1-1020-•••••-••-3": the first five and the last digit, in the printed card's grouping. */
export function maskThaiId(digits: string): string {
  return `${digits.slice(0, 1)}-${digits.slice(1, 5)}-•••••-••-${digits.slice(12)}`;
}
