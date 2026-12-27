import { WALK_IN, type PaperLine, type PaperSeller } from "convex/shared/papers";
import { includedVat } from "convex/shared/orderMath";
import { resortLocalParts } from "convex/shared/time";

/**
 * The words printed on receipts, invoices, tax invoices and credit notes. A Thai tax paper must be in Thai, so a
 * paper is Thai, English, or Thai with English behind it, whatever language the person looking at it uses. What
 * staff typed (a line's name, a reason) is printed as typed.
 */
export type PaperLanguage = "th" | "en" | "both";
export type PaperKind = "receipt" | "refund" | "invoice" | "taxInvoice" | "creditNote";
type Words = readonly [en: string, th: string];

export const PAPER_TITLES: Record<PaperKind, Words> = {
  receipt: ["Receipt", "ใบเสร็จรับเงิน"],
  refund: ["Refund receipt", "ใบรับเงินคืน"],
  invoice: ["Invoice", "ใบแจ้งหนี้"],
  taxInvoice: ["Receipt / Tax invoice", "ใบเสร็จรับเงิน / ใบกำกับภาษี"],
  creditNote: ["Credit note", "ใบลดหนี้"],
};

export const PAPER_WORDS = {
  original: ["Original", "ต้นฉบับ"],
  copy: ["Copy", "สำเนา"],
  cancelled: ["Cancelled", "ยกเลิก"],
  replaced: ["Replaced by a newer paper", "ออกฉบับใหม่แทนแล้ว"],
  closed: ["Closed: the bill changed", "ปิดแล้ว: บิลมีการเปลี่ยนแปลง"],
  customer: ["Customer", "ลูกค้า"],
  walkIn: [WALK_IN.en, WALK_IN.th],
  taxId: ["Tax ID", "เลขประจำตัวผู้เสียภาษี"],
  headOffice: ["Head office", "สำนักงานใหญ่"],
  branch: ["Branch", "สาขาที่"],
  paid: ["Paid", "ชำระแล้ว"],
  toPay: ["To pay", "ยอดที่ต้องชำระ"],
  paidInFull: ["Paid in full", "ชำระครบแล้ว"],
  by: ["By", "ภายใน"],
  givenBack: ["Given back", "คืนเงิน"],
  description: ["Description", "รายการ"],
  quantity: ["Quantity", "จำนวน"],
  price: ["Price", "ราคาต่อหน่วย"],
  amount: ["Amount", "จำนวนเงิน"],
  deposit: ["Deposit", "เงินมัดจำ"],
  balance: ["Balance", "ชำระส่วนที่เหลือ"],
  fullPrice: ["Full price", "ราคาเต็ม"],
  discount: ["Discount", "ส่วนลด"],
  paidBefore: ["Paid before", "ชำระไว้ก่อนแล้ว"],
  stillToPay: ["Still to pay", "ยอดคงเหลือ"],
  received: ["Received", "รับเงินมา"],
  change: ["Change", "เงินทอน"],
  noVat: ["No VAT", "ยกเว้น VAT"],
  noVatTotal: ["Value without VAT", "มูลค่าที่ยกเว้น VAT"],
  beforeVat: ["Before VAT", "มูลค่าก่อน VAT"],
  sessionVat: ["VAT 7% on this visit, paid before in a package", "VAT 7% ของครั้งนี้ ชำระไว้แล้วในแพ็กเกจ"],
  vatWithVisit: ["VAT on the sessions counts with each visit", "VAT ของบริการในแพ็กเกจคิดทุกครั้งที่ใช้"],
  vatIncluded: ["VAT 7% included", "รวม VAT 7% แล้ว"],
  total: ["Total", "รวมทั้งสิ้น"],
  totalReturned: ["Total returned", "รวมเงินคืน"],
  valueBefore: ["Value before", "มูลค่าเดิม"],
  correctValue: ["Correct value", "มูลค่าที่ถูกต้อง"],
  difference: ["Difference", "ผลต่าง"],
  refunded: ["Paid back since", "คืนเงินแล้ว"],
  receivedBy: ["Received by", "ผู้รับเงิน"],
  issuedBy: ["Issued by", "ผู้ออกเอกสาร"],
  takenBy: ["Customer", "ผู้รับเอกสาร"],
  paidOnline: ["Paid online", "ชำระออนไลน์"],
  notTax: ["Not a tax invoice", "ไม่ใช่ใบกำกับภาษี"],
  replaces: ["Replaces", "แทนฉบับ"],
  forPaper: ["For", "อ้างอิง"],
  fromRecord: ["Made from the record on", "จัดทำจากบันทึกเมื่อ"],
  moneyMoved: ["Payment date", "วันที่ชำระเงิน"],
  refundDate: ["Refund date", "วันที่คืนเงิน"],
  howToPay: ["How to pay", "วิธีชำระเงิน"],
  write: ["Write", "ระบุ"],
} as const satisfies Record<string, Words>;
export type PaperWord = keyof typeof PAPER_WORDS;

const METHODS: Record<string, Words> = {
  cash: ["Cash", "เงินสด"], card: ["Card", "บัตร"], transfer: ["Bank transfer", "โอนเงิน"], promptpay: ["PromptPay", "พร้อมเพย์"], stripe: ["Card online", "บัตรออนไลน์"],
  voucher: ["Voucher or credit", "บัตรกำนัลหรือเครดิต"], waived: ["No charge", "ไม่คิดเงิน"], other: ["Other", "อื่น ๆ"], unrecorded: ["Not recorded", "ไม่ได้บันทึก"], provider: ["Paid online", "ชำระออนไลน์"],
};
/** How it was paid; a way added later is printed by its own name. */
export const methodWords = (method: string): Words => METHODS[method] ?? [method, method];

const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 23 Dec 2026; on a Thai-only paper 23 ธ.ค. 2569. The day is the resort's. */
export function paperDay(value: number | string, language: PaperLanguage): string {
  const [year, month, day] = (typeof value === "string" ? value : resortLocalParts(value).date).split("-").map(Number);
  return language === "th" ? `${day} ${THAI_MONTHS[month - 1]} ${year + 543}` : `${day} ${MONTHS[month - 1]} ${year}`;
}
export const paperTime = (at: number) => resortLocalParts(at).time;

/** 1,234.50: papers show every amount with two decimals and name the currency once, at the total. */
export const paperMoney = (satang: number) => `${satang < 0 ? "−" : ""}${(Math.abs(satang) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const paperTotal = (satang: number, currency: string) => currency === "THB" ? `฿${paperMoney(satang)}` : `${currency} ${paperMoney(satang)}`;

/** 0 1055 61000 00 3, as the tax ID is written on Thai papers. */
export const paperTaxId = (value: string) => value.replace(/^(\d)(\d{4})(\d{5})(\d{2})(\d)$/, "$1 $2 $3 $4 $5");
export const isHeadOffice = (code: string) => /^0+$/.test(code);
/** Still the placeholder every new resort starts with: it is no tax ID, so it isn't printed. */
export const hasTaxId = (seller: Pick<PaperSeller, "taxId">) => !/^0*$/.test(seller.taxId.replace(/\D/g, ""));
/** "Tax ID 0 1055 61000 00 3, head office": a company as staff see it. */
export const taxIdLine = (company: Pick<PaperSeller, "taxId" | "branchCode">) =>
  `${hasTaxId(company) ? `Tax ID ${paperTaxId(company.taxId)}` : "No tax ID yet"}, ${isHeadOffice(company.branchCode) ? "head office" : `branch ${company.branchCode}`}`;

export type LineNote = { word: PaperWord; value: string };
/**
 * What stands under a line's name when quantity × price is not the amount. "Paid before" is only money that had come;
 * what nobody has paid yet is "Still to pay".
 */
export function lineNotes(line: PaperLine): LineNote[] {
  const covered = line.covered ?? line.amount, before = line.before ?? 0, rest = line.amount - covered - before, notes: LineNote[] = [];
  if (line.qty * line.unitPrice > line.amount) notes.push({ word: "discount", value: `−${paperMoney(line.qty * line.unitPrice - line.amount)}` });
  if (line.part === "balance" && covered !== line.amount) notes.push({ word: "fullPrice", value: paperMoney(line.amount) });
  if (before > 0) notes.push({ word: "paidBefore", value: `−${paperMoney(before)}` });
  if (rest > 0) notes.push({ word: "stillToPay", value: paperMoney(rest) });
  if (line.prepaid) notes.push({ word: "sessionVat", value: paperMoney(includedVat(line.prepaid)) });
  if (line.vatLater) notes.push({ word: "vatWithVisit", value: "" });
  return notes;
}
/** The line in the paper's language. The Thai words say what kind of thing it is before a name that isn't Thai; other words get the name behind them. */
export function lineName(line: PaperLine, language: PaperLanguage): { name: string; also: string | null } {
  if (language === "en" || !line.nameTh) return { name: line.name, also: null };
  return { name: line.nameTh, also: language === "both" && !line.nameTh.includes(line.name) ? line.name : null };
}
/** The price of one as it is multiplied on the paper; a part of a price is one part. */
export const unitOf = (line: PaperLine) => line.part === "balance" ? { qty: 1, price: line.covered ?? line.amount } : { qty: line.qty, price: line.unitPrice };
