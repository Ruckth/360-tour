import { v, type Infer } from 'convex/values';
import { normalizeGuestPhone } from './phone';
import { maskThaiId, thaiIdDigits } from './thaiId';

/**
 * Partner payout and tax details. Pure: validators, the fixed Thai bank
 * list, input rules and the masks every read returns. Tax IDs and account numbers leave the server
 * only masked; the finance print view is the one exception.
 */

export const partnerPayee = v.union(v.literal('company'), v.literal('individual'), v.literal('nonresident'));
export type PartnerPayee = Infer<typeof partnerPayee>;

export const partnerPayoutMethod = v.union(
  v.object({ kind: v.literal('promptpay'), id: v.string() }),
  v.object({ kind: v.literal('bank'), bank: v.string(), accountNo: v.string(), accountName: v.string() }),
  v.object({ kind: v.literal('wise'), email: v.string() }),
);
export type PartnerPayoutMethod = Infer<typeof partnerPayoutMethod>;

export const partnerLocale = v.union(v.literal('th'), v.literal('en'), v.literal('zh'));
export type PartnerLocale = Infer<typeof partnerLocale>;
export const PARTNER_LOCALES = ['th', 'en', 'zh'] as const satisfies readonly PartnerLocale[];

/**
 * The terms version a partner accepts: 0 (the default terms) until the programme's own terms arrive.
 * PR7 replaces this with the programme's current version; `acceptTerms` refuses any other.
 */
export const PARTNER_TERMS_VERSION = 0;

/** Default partner types used before custom programme types are configured. */
export const PARTNER_TYPES = ['driver', 'desk', 'creator', 'agency'] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];
export const isPartnerType = (value: string): value is PartnerType => (PARTNER_TYPES as readonly string[]).includes(value);

/** Thai banks partners are paid to, by Bank of Thailand code. Fixed: a new bank is a code change. */
export const THAI_BANKS = [
  { code: '002', short: 'BBL', en: 'Bangkok Bank', th: 'ธนาคารกรุงเทพ' },
  { code: '004', short: 'KBANK', en: 'Kasikornbank', th: 'ธนาคารกสิกรไทย' },
  { code: '006', short: 'KTB', en: 'Krungthai Bank', th: 'ธนาคารกรุงไทย' },
  { code: '011', short: 'ttb', en: 'TMBThanachart Bank', th: 'ธนาคารทหารไทยธนชาต' },
  { code: '014', short: 'SCB', en: 'Siam Commercial Bank', th: 'ธนาคารไทยพาณิชย์' },
  { code: '022', short: 'CIMBT', en: 'CIMB Thai', th: 'ธนาคารซีไอเอ็มบี ไทย' },
  { code: '024', short: 'UOB', en: 'UOB Thailand', th: 'ธนาคารยูโอบี' },
  { code: '025', short: 'BAY', en: 'Krungsri (Bank of Ayudhya)', th: 'ธนาคารกรุงศรีอยุธยา' },
  { code: '030', short: 'GSB', en: 'Government Savings Bank', th: 'ธนาคารออมสิน' },
  { code: '033', short: 'GHB', en: 'Government Housing Bank', th: 'ธนาคารอาคารสงเคราะห์' },
  { code: '034', short: 'BAAC', en: 'Bank for Agriculture (BAAC)', th: 'ธ.ก.ส.' },
  { code: '066', short: 'ISBT', en: 'Islamic Bank of Thailand', th: 'ธนาคารอิสลามแห่งประเทศไทย' },
  { code: '067', short: 'TISCO', en: 'TISCO Bank', th: 'ธนาคารทิสโก้' },
  { code: '069', short: 'KKP', en: 'Kiatnakin Phatra Bank', th: 'ธนาคารเกียรตินาคินภัทร' },
  { code: '070', short: 'ICBCT', en: 'ICBC (Thai)', th: 'ธนาคารไอซีบีซี (ไทย)' },
  { code: '071', short: 'TCD', en: 'Thai Credit Bank', th: 'ธนาคารไทยเครดิต' },
  { code: '073', short: 'LHB', en: 'LH Bank', th: 'ธนาคารแลนด์ แอนด์ เฮ้าส์' },
] as const;
export const thaiBank = (code: string) => THAI_BANKS.find(bank => bank.code === code);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A Thai mobile number in E.164 (PromptPay's phone form), or undefined. */
function thaiPhone(value: string): string | undefined {
  const e164 = normalizeGuestPhone(value);
  return e164?.startsWith('+66') ? e164 : undefined;
}

/** The form field a problem belongs to, so the portal can show its own words beside that field. */
export type PartnerDetailsField = 'id' | 'bank' | 'accountNo' | 'accountName' | 'email' | 'legalName' | 'taxId' | 'taxBranch' | 'address';
type Problem = { problem: string; field: PartnerDetailsField };

/** The stored method, normalised, or an English problem for the refusal. */
export function cleanPayoutMethod(method: PartnerPayoutMethod): { method: PartnerPayoutMethod } | Problem {
  if (method.kind === 'promptpay') {
    const id = thaiIdDigits(method.id) ?? thaiPhone(method.id);
    return id ? { method: { kind: 'promptpay', id } } : { field: 'id', problem: 'Enter a Thai mobile number or a 13-digit ID number for PromptPay.' };
  }
  if (method.kind === 'bank') {
    const accountNo = method.accountNo.replace(/[\s-]/g, '');
    const accountName = method.accountName.trim().replace(/\s+/g, ' ');
    if (!thaiBank(method.bank)) return { field: 'bank', problem: 'Choose a bank from the list.' };
    if (!/^\d{10,15}$/.test(accountNo)) return { field: 'accountNo', problem: 'Enter an account number of 10–15 digits.' };
    if (!accountName || accountName.length > 120) return { field: 'accountName', problem: 'Enter the account name of 1–120 characters.' };
    return { method: { kind: 'bank', bank: method.bank, accountNo, accountName } };
  }
  const email = method.email.trim().toLowerCase();
  return EMAIL.test(email) && email.length <= 254 ? { method: { kind: 'wise', email } } : { field: 'email', problem: 'Enter the email of your Wise account.' };
}

export type TaxInput = { payee: PartnerPayee; legalName: string; taxId?: string; taxBranch?: string; address?: string };
export type TaxDetails = { payee: PartnerPayee; legalName: string; taxId?: string; taxBranch?: string; address?: string };

/**
 * Tax details as stored. Thai individuals and companies need their 13-digit ID (check digit valid);
 * a non-resident may leave it out. A company's branch is 5 digits, head office (00000) when left out.
 */
export function cleanTaxDetails(input: TaxInput): { tax: TaxDetails } | Problem {
  const legalName = input.legalName.trim().replace(/\s+/g, ' ');
  if (!legalName || legalName.length > 120) return { field: 'legalName', problem: 'Enter the legal name of 1–120 characters.' };
  const typed = input.taxId?.trim();
  const taxId = typed ? thaiIdDigits(typed) : undefined;
  if (typed && !taxId) return { field: 'taxId', problem: 'Enter a 13-digit Thai ID or tax ID. Check the number.' };
  if (!taxId && input.payee !== 'nonresident') return { field: 'taxId', problem: 'Enter the 13-digit ID or tax ID.' };
  const branch = input.taxBranch?.trim();
  if (branch && !/^\d{5}$/.test(branch)) return { field: 'taxBranch', problem: 'Enter the branch as 5 digits (head office is 00000).' };
  const address = input.address?.trim().replace(/[ \t]+/g, ' ');
  if (address && address.length > 300) return { field: 'address', problem: 'Keep the address to 300 characters.' };
  return {
    tax: {
      payee: input.payee, legalName,
      ...(taxId ? { taxId } : {}),
      ...(input.payee === 'company' ? { taxBranch: branch || '00000' } : {}),
      ...(address ? { address } : {}),
    },
  };
}

/** "···1234": the last four characters. */
export const maskTail = (value: string) => `···${value.slice(-4)}`;
/** "s•••@gmail.com": the first letter and the domain. */
export const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}•••@${domain ?? ''}`;
};

export const maskedPayoutMethod = v.union(
  v.object({ kind: v.literal('promptpay'), id: v.string() }),
  v.object({ kind: v.literal('bank'), bank: v.string(), accountNo: v.string(), accountName: v.string() }),
  v.object({ kind: v.literal('wise'), email: v.string() }),
);
export type MaskedPayoutMethod = Infer<typeof maskedPayoutMethod>;

/** The payout method with every number masked. The account holder's name stays: it is what finance checks. */
export function maskPayoutMethod(method: PartnerPayoutMethod): MaskedPayoutMethod {
  if (method.kind === 'promptpay') return { kind: 'promptpay', id: /^\d{13}$/.test(method.id) ? maskThaiId(method.id) : maskTail(method.id) };
  if (method.kind === 'bank') return { ...method, accountNo: maskTail(method.accountNo) };
  return { kind: 'wise', email: maskEmail(method.email) };
}

/** What a partner still has to do before payouts can reach them, in the order the portal asks. */
export type PartnerNeed = 'terms' | 'payout' | 'tax';
export function partnerNeeds(profile: { termsVersion?: number; method?: unknown; payee?: PartnerPayee; legalName?: string; taxId?: string } | null): PartnerNeed[] {
  const needs: PartnerNeed[] = [];
  if (profile?.termsVersion === undefined) needs.push('terms');
  if (!profile?.method) needs.push('payout');
  if (!profile?.payee || !profile.legalName || (profile.payee !== 'nonresident' && !profile.taxId)) needs.push('tax');
  return needs;
}

/** LINE IDs: 1–20 letters, digits, dot, dash or underscore; official accounts start with @. Stored lowercase. */
export function cleanLineId(value: string): string | null {
  const id = value.trim().toLowerCase();
  return /^@?[a-z0-9._-]{1,20}$/.test(id) ? id : null;
}
