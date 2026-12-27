import type { Infer } from 'convex/values';
import type { paperBuyer, paperLanguage, paperLine, paperSeller, paperSize, paperTender, paperTotals } from './paperValidators';
import { apportionMoney } from './commerce/allocation';
import { assertSatang, roundRatio } from './money';
import { includedVat } from './orderMath';

/**
 * Rules of receipts, tax invoices, invoices and credit notes: pure, so the server, the Money tab and the
 * printed paper use the same ones. All money is integer satang with VAT inside.
 */

export type PaperSeller = Infer<typeof paperSeller>;
export type PaperBuyer = Infer<typeof paperBuyer>;
export type PaperLine = Infer<typeof paperLine>;
export type PaperTotals = Infer<typeof paperTotals>;
export type PaperTender = Infer<typeof paperTender>;
export type PaperKind = 'receipt' | 'refund' | 'invoice' | 'taxInvoice' | 'creditNote';
export type TaxPaperKind = 'invoice' | 'taxInvoice' | 'creditNote';

export const PAPER_REASON_MAX = 200;
/** Seller words while a branch has no real details yet (branches PRIMARY_BRANCH). */
const EMPTY_TAX_ID = /^0+$/;

/** Digits only: people type 0-1055-61000-00-0 or with spaces. */
export const cleanTaxId = (value: string) => value.replace(/[\s-]/g, '');

/** A Thai 13-digit tax ID: the last digit checks the first twelve. */
export function validTaxId(value: string): boolean {
  const id = cleanTaxId(value);
  if (!/^\d{13}$/.test(id) || EMPTY_TAX_ID.test(id)) return false;
  let sum = 0;
  for (let index = 0; index < 12; index++) sum += Number(id[index]) * (13 - index);
  return (11 - sum % 11) % 10 === Number(id[12]);
}

/** The company that gives out numbers: one series for all its branches with one branch code, however the tax ID was typed. */
export const issuerKey = (seller: Pick<PaperSeller, 'taxId' | 'branchCode'>) => `${cleanTaxId(seller.taxId)}:${seller.branchCode.trim()}`;

/** Head office is 00000; branches count up from 00001. */
export const validBranchCode = (value: string) => /^\d{5}$/.test(value);

/** Why this branch can't make tax papers yet, or null. */
export function sellerProblem(seller: PaperSeller): string | null {
  if (!validTaxId(seller.taxId)) return 'Add the real 13-digit tax ID of this branch in Settings, Receipts.';
  if (!validBranchCode(seller.branchCode)) return 'Add the 5-digit branch code in Settings, Receipts.';
  if (!seller.legalName.trim() || !seller.address.trim()) return 'Add the company name and address in Settings, Receipts.';
  return null;
}

const LIMITS = { name: 120, address: 500, phone: 40, email: 254 } as const;
/** The buyer as it goes on a paper, or what is missing. A company needs its tax ID and branch; a person needs a name and address. */
export function cleanBuyer(input: PaperBuyer, company: boolean): { buyer: PaperBuyer } | { problem: string } {
  const text = (value: string | undefined) => value?.trim().replace(/[ \t]+/g, ' ') || undefined;
  const name = text(input.name), address = text(input.address), phone = text(input.phone), email = text(input.email);
  const taxId = input.taxId ? cleanTaxId(input.taxId) || undefined : undefined;
  const branchCode = text(input.branchCode);
  if (!name) return { problem: company ? 'Enter the company name.' : 'Enter the name.' };
  if (!address) return { problem: 'Enter the address.' };
  if (name.length > LIMITS.name) return { problem: `Use a name of at most ${LIMITS.name} characters.` };
  if (address.length > LIMITS.address) return { problem: `Use an address of at most ${LIMITS.address} characters.` };
  if (company && !taxId) return { problem: 'Enter the 13-digit tax ID.' };
  if (taxId && !validTaxId(taxId)) return { problem: 'This tax ID is not right. Check the 13 digits.' };
  if (company && !branchCode) return { problem: 'Enter the branch code. The head office is 00000.' };
  if (branchCode && !validBranchCode(branchCode)) return { problem: 'The branch code has 5 digits. The head office is 00000.' };
  if (phone && phone.length > LIMITS.phone) return { problem: 'Check the phone number.' };
  if (email && !validEmail(email)) return { problem: 'Check the email address.' };
  return { buyer: { name, address, ...(taxId ? { taxId } : {}), ...(branchCode ? { branchCode } : {}), ...(phone ? { phone } : {}), ...(email ? { email } : {}) } };
}
export const validEmail = (value: string) => value.length <= LIMITS.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const PREFIX: Record<TaxPaperKind, string> = { invoice: 'INV', taxInvoice: 'T', creditNote: 'CN' };
/** Kind and year of issue, tax branch code, then the running number: T2026-00000-000123. */
export function paperNumber(kind: TaxPaperKind, year: number, branchCode: string, number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('A paper number starts at 1'); // invariant-only: programming invariant
  return `${PREFIX[kind]}${year}-${branchCode}-${String(number).padStart(6, '0')}`;
}

/** What of the line this paper is for (the whole line when it isn't stored). */
export const lineCovered = (line: Pick<PaperLine, 'amount' | 'covered'>) => line.covered ?? line.amount;

/**
 * VAT is worked out once for the paper, from the sum of its lines, as every receipt does. `vat`: worked out by the
 * caller, for a payment that is one part of something (the parts add up to the VAT of the whole).
 */
export function paperTotalsOf(lines: readonly PaperLine[], vat?: number): PaperTotals {
  const total = lines.reduce((sum, line) => sum + lineCovered(line), 0);
  const vatBase = lines.reduce((sum, line) => sum + line.vatBase, 0);
  return { total: assertSatang(total), vatBase: assertSatang(vatBase), exempt: total - vatBase, vat: vat ?? includedVat(vatBase) };
}
/** The VAT of the next part of a price: the VAT of all of it so far, less what the earlier papers already hold. */
export const partVat = (baseBefore: number, base: number, vatBefore: number) => Math.max(0, includedVat(baseBefore + base) - vatBefore);
/** The VAT inside the first `base` of a paper; all of its VAT once the whole base is reached. */
const vatUpTo = (paid: PaperTotals, base: number) => base >= paid.vatBase ? paid.vat : Math.min(paid.vat, includedVat(Math.max(0, base)));

const THAI = /[\u0E00-\u0E7F]/;
const THAI_KIND = {
  service: 'บริการ', appointment: 'บริการ', room: 'ที่พัก', booking: 'ที่พัก', stay_addon: 'บริการเสริม', product: 'สินค้า', package: 'แพ็กเกจ', extra: 'สินค้าหรือบริการ',
  voucher: 'บัตรกำนัล', topUp: 'เติมเครดิต', refund: 'เงินคืน',
} as const;
/** The catalogue has one name per item, so the Thai words say what kind of thing it is, before that name. */
export const thaiName = (kind: keyof typeof THAI_KIND, name?: string) => name === undefined ? THAI_KIND[kind] : THAI.test(name) ? name : `${THAI_KIND[kind]}: ${name}`;

/** Someone whose name nobody took, in the language of the paper. */
export const WALK_IN = { en: 'Walk-in customer', th: 'ลูกค้าทั่วไป' } as const;
export const walkInName = (language: Infer<typeof paperLanguage>) => language === 'both' ? `${WALK_IN.th} / ${WALK_IN.en}` : WALK_IN[language];

/** What has been paid back of one line so far. */
export type Credited = { key: string; amount: number; vatBase: number };
/** All that was paid back of a paper so far. */
export const creditedNow = (credited: readonly Credited[] | undefined) => (credited ?? []).reduce((sum, row) => sum + row.amount, 0);
/** `vatBase`: what of `amount` had VAT, where that is known for the part given back (a package's); else it is shared as on the paid line. */
export type RefundRow = { key: string | null; amount: number; vatBase?: number };

/**
 * The part of a paid paper that a refund gives back. Every step is taken from the running total of the line,
 * so after the last part refund the lines, the VAT base and the VAT are exactly those of the paper.
 * Money no line can take (an unknown line, or more than it has left) goes to the lines with something left,
 * and what is still over becomes a line of its own without VAT: the paper always adds up to the money paid back.
 */
export function refundLines(paid: readonly PaperLine[], before: readonly Credited[], rows: readonly RefundRow[], paidTotals: PaperTotals = paperTotalsOf(paid)): { lines: PaperLine[]; totals: PaperTotals; credited: Credited[] } {
  const keys = paid.map((line, index) => line.key ?? String(index));
  const earlier = new Map(before.map(row => [row.key, row]));
  const left = paid.map((line, index) => Math.max(0, lineCovered(line) - (earlier.get(keys[index])?.amount ?? 0)));
  const back = paid.map(() => 0);
  let loose = 0;
  const known = new Map<number, number>();
  for (const { key, amount, vatBase } of rows) {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('A refund is whole satang'); // invariant-only: money-math invariant
    const index = key === null ? -1 : keys.indexOf(key);
    const taken = index < 0 ? 0 : Math.min(amount, left[index]);
    if (index >= 0) { back[index] += taken; left[index] -= taken; if (vatBase !== undefined) known.set(index, (known.get(index) ?? 0) + vatBase); }
    loose += amount - taken;
  }
  const room = left.reduce((sum, amount) => sum + amount, 0);
  const spread = Math.min(loose, room);
  if (spread) apportionMoney(spread, left).forEach((amount, index) => { back[index] += amount; });
  const credited = new Map(before.map(row => [row.key, row]));
  let baseBefore = before.reduce((sum, row) => sum + row.vatBase, 0);
  const lines = paid.flatMap((line, index): PaperLine[] => {
    if (!back[index]) return [];
    const was = earlier.get(keys[index]) ?? { amount: 0, vatBase: 0 };
    const amount = was.amount + back[index];
    const given = known.get(index), covered = lineCovered(line);
    const vatBase = given === undefined || amount === covered ? roundRatio(BigInt(line.vatBase) * BigInt(amount), covered) : Math.min(line.vatBase, was.vatBase + given);
    credited.set(keys[index], { key: keys[index], amount, vatBase });
    const whole = back[index] === line.amount;
    const part = { ...line };
    delete part.before;
    return [{ ...part, qty: whole ? line.qty : 1, unitPrice: whole ? line.unitPrice : back[index], amount: back[index], covered: back[index], vatBase: vatBase - was.vatBase }];
  });
  if (loose > spread) lines.push({ name: 'Refund', nameTh: thaiName('refund'), qty: 1, unitPrice: loose - spread, amount: loose - spread, covered: loose - spread, vatProfile: 'exempt', vatBase: 0 });
  const totals = paperTotalsOf(lines);
  // The VAT of the running total less the VAT already given back, so the last refund closes to the satang.
  baseBefore = Math.max(0, baseBefore);
  totals.vat = vatUpTo(paidTotals, baseBefore + totals.vatBase) - vatUpTo(paidTotals, baseBefore);
  return { lines, totals, credited: [...credited.values()] };
}

export const NO_TOTALS: PaperTotals = { total: 0, vatBase: 0, exempt: 0, vat: 0 };
export const addTotals = (a: PaperTotals, b: PaperTotals): PaperTotals =>
  ({ total: a.total + b.total, vatBase: a.vatBase + b.vatBase, exempt: a.exempt + b.exempt, vat: a.vat + b.vat });
export const subtractTotals = (a: PaperTotals, b: PaperTotals): PaperTotals =>
  ({ total: a.total - b.total, vatBase: a.vatBase - b.vatBase, exempt: a.exempt - b.exempt, vat: a.vat - b.vat });

/** A credit note's three figures: what the first paper said (after earlier credit notes), what is right now, and the difference. */
export function creditValues(paid: PaperTotals, creditedBefore: { total: number; vatBase: number }, credit: PaperTotals) {
  const before = subtractTotals(paid, {
    total: creditedBefore.total, vatBase: creditedBefore.vatBase, exempt: creditedBefore.total - creditedBefore.vatBase, vat: vatUpTo(paid, creditedBefore.vatBase),
  });
  return { before, after: subtractTotals(before, credit) };
}

const DIGITS = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const PLACES = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
function thaiNumber(value: number): string {
  if (value >= 1_000_000) return `${thaiNumber(Math.floor(value / 1_000_000))}ล้าน${value % 1_000_000 === 1 ? 'เอ็ด' : value % 1_000_000 ? thaiNumber(value % 1_000_000) : ''}`;
  const text = String(value);
  return [...text].map((char, index) => {
    const digit = Number(char), place = text.length - index - 1;
    if (!digit) return '';
    if (place === 0 && digit === 1 && text.length > 1) return 'เอ็ด';
    if (place === 1 && digit === 1) return 'สิบ';
    if (place === 1 && digit === 2) return 'ยี่สิบ';
    return DIGITS[digit] + PLACES[place];
  }).join('');
}
/** The amount in Thai words, as a Thai tax paper writes it: หนึ่งร้อยเจ็ดบาทถ้วน. */
export function bahtInThaiWords(satang: number): string {
  const amount = Math.abs(assertSatang(satang)), baht = Math.floor(amount / 100), rest = amount % 100;
  const whole = baht || !rest ? `${baht ? thaiNumber(baht) : DIGITS[0]}บาท` : '';
  return `${satang < 0 ? 'ลบ' : ''}${whole}${rest ? `${thaiNumber(rest)}สตางค์` : 'ถ้วน'}`;
}

/** What can be done with one paper now. `null`: it doesn't apply to this paper at all. `why`: it would, but not now. */
export type PaperStep = { ok: true } | { ok: false; why: string } | null;
export type PaperActions = {
  /** The first print is the original; every later one is a copy. */
  print: 'original' | 'copy';
  send: PaperStep; taxInvoice: PaperStep; creditNote: PaperStep; replace: PaperStep; cancel: PaperStep;
  /** Say that a refund stays without a credit note. Only while one is missing. */
  skipCredit: PaperStep;
};
export type PaperFacts = {
  kind: PaperKind; status: 'issued' | 'replaced' | 'cancelled';
  /** Who asks and what is switched on. */
  mayTax: boolean; mayRefund: boolean; mayMoney: boolean; taxOn: boolean; linksOn: boolean; linksLeft: boolean;
  printed: boolean;
  /** Receipt: has VAT, its branch's problem, a live tax invoice, money paid back, whether it ever had a tax invoice, and whether anyone is named to make one for. */
  vat: number; sellerProblem: string | null; liveTaxInvoice: string | null; refunded: boolean; hadTaxInvoice: boolean; named: boolean;
  /** Refund: its live credit note, and whether the first paper is known. */
  liveCreditNote: string | null; original: boolean;
  /** Refund: its credit note is missing and stands on the owner's list. */
  creditWaits: boolean;
  /** Tax invoice: a live credit note made for it, and a refund whose credit note is still to be made. */
  liveCredits: boolean; creditsWait: boolean;
  /**
   * Whether the payer of the sale is still the person on the tax invoice. `changed`: someone the asker may open;
   * `away`: someone they may not; `nobody`: no one is named any more.
   */
  payer: 'same' | 'changed' | 'away' | 'nobody';
  /** Invoice: how its bill stands. Anything else: null. */
  bill: BillState | null;
};
/** `closed`: the bill was cancelled, changed or is someone else's now. It never reads as paid. */
export type BillState = 'open' | 'partPaid' | 'paid' | 'closed';

const no = (why: string) => ({ ok: false as const, why });
const yes = { ok: true as const };

/** The one answer the list shows and every write checks again. */
export function paperActions(facts: PaperFacts): PaperActions {
  const { kind, status } = facts;
  const live = status === 'issued';
  const over = status === 'replaced' ? 'A newer paper replaced this one.' : 'This paper is cancelled.';
  const tax = (step: () => PaperStep): PaperStep => !facts.taxOn ? null : !facts.mayTax ? no('You can’t make tax papers.') : step();
  const fix = (step: () => PaperStep): PaperStep => !facts.taxOn ? null : !facts.mayRefund ? no('Ask someone who can fix receipts.') : !live ? no(over) : step();
  return {
    print: facts.printed ? 'copy' : 'original',
    send: !facts.linksOn ? null : !facts.mayMoney ? no('You can’t send papers.') : !live ? no(over) : facts.bill === 'closed' ? no('The bill changed, so this invoice is closed. Make a new one.') : !facts.linksLeft ? no('This paper has its 10 links. Print it instead.') : yes,
    taxInvoice: kind !== 'receipt' ? null : tax(() => {
      if (facts.liveTaxInvoice) return no(`Tax invoice ${facts.liveTaxInvoice} is already made${facts.payer === 'same' ? '' : ' for the person named before. Replace that one'}.`);
      if (!live) return no(over);
      // One that was cancelled may be made again: its refunds get their credit notes with it.
      if (facts.refunded && !facts.hadTaxInvoice) return no('Money was already paid back on this receipt, so no tax invoice can be made for it. Give the customer the receipt and the paper of the refund.');
      if (facts.vat <= 0) return no('This receipt has no VAT.');
      if (facts.sellerProblem) return no(facts.sellerProblem);
      if (!facts.named) return no('Nobody is named on this sale. Set who paid on its receipt first.');
      return yes;
    }),
    creditNote: kind !== 'refund' ? null : tax(() => {
      if (facts.liveCreditNote) return no(`Credit note ${facts.liveCreditNote} is already made.`);
      if (!facts.mayRefund) return no('Ask someone who can refund.');
      if (!live) return no(over);
      if (!facts.original) return no('The first receipt of this money is not known.');
      if (facts.sellerProblem) return no(facts.sellerProblem);
      return yes;
    }),
    // Its credit notes are made again with it, so they don't stand in the way.
    replace: kind !== 'invoice' && kind !== 'taxInvoice' ? null : fix(() => {
      if (facts.bill === 'paid') return no('This bill is paid.');
      if (facts.bill === 'partPaid') return no('Part of it is paid. Cancel this invoice and make one for the rest.');
      if (facts.bill === 'closed') return no('The bill changed. Cancel this invoice and make a new one.');
      if (facts.payer === 'away') return no('Someone else paid this bill, and you can’t open that customer. Ask someone who can.');
      if (facts.payer === 'nobody') return no('Nobody is named as the payer any more. Cancel this tax invoice.');
      return yes;
    }),
    cancel: kind === 'receipt' || kind === 'refund' ? null : fix(() => facts.liveCredits ? no('A credit note was made for it. Cancel the credit note first.')
      : facts.creditsWait ? no('The credit note of a refund is still to be made. Try again in a moment, or open that refund.') : yes),
    skipCredit: kind !== 'refund' || !facts.creditWaits ? null : tax(() => facts.mayRefund ? yes : no('Ask someone who can refund.')),
  };
}

/** Until a branch saves its own (Settings, Receipts). */
export const PAPER_DEFAULTS = { size: 'a4', language: 'both', invoiceDays: 7, footer: '', payNote: '', revision: 0 } as const satisfies {
  size: Infer<typeof paperSize>; language: Infer<typeof paperLanguage>; invoiceDays: number; footer: string; payNote: string; revision: number;
};
export const INVOICE_DAYS_MAX = 365;
export const PAPER_NOTE_MAX = 300;

type Channel = 'email' | 'sms' | 'line' | 'whatsapp' | 'chat' | 'copy' | 'qr';
/** Where a paper was sent, as it is kept: an email or phone number is checked, a chat name is optional, and copy and QR go to nobody by name. */
export function cleanSendTo(channel: Channel, value: string | undefined): { to: string | undefined } | { problem: string } {
  const to = value?.trim() || undefined;
  if (channel === 'copy' || channel === 'qr') return { to: undefined };
  if (channel === 'email') return to && validEmail(to) ? { to } : { problem: 'Check the email address.' };
  if (channel === 'sms' || channel === 'whatsapp') return to && /^\+?[\d\s()-]{8,25}$/.test(to) && to.replace(/\D/g, '').length >= 8 ? { to } : { problem: 'Check the phone number.' };
  return to && to.length > 100 ? { problem: 'Use a name of at most 100 characters.' } : { to };
}
