import { bahtInThaiWords, lineCovered, type BillState, type PaperBuyer, type PaperLine, type PaperSeller, type PaperTender, type PaperTotals } from "convex/shared/papers";
import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";
import {
  hasTaxId, isHeadOffice, lineName, lineNotes, methodWords, PAPER_TITLES, PAPER_WORDS, paperDay, paperMoney, paperTaxId, paperTime, paperTotal, unitOf, type PaperKind, type PaperLanguage, type PaperWord,
} from "./paper-words";

/**
 * One receipt, invoice, tax invoice or credit note, drawn only from the copy that was kept when it was made. Black
 * on white in any theme, because it is a paper. `PaperSheet` is A4: it folds to one column where it is narrower than
 * a page. `PaperSlip` is the paper of the desk printer.
 */
export type PaperContent = {
  kind: PaperKind; number: string | null; status: "issued" | "replaced" | "cancelled"; at: number; by: string | null; dueDate: string | null; currency: string; language: PaperLanguage;
  seller: PaperSeller; buyer: PaperBuyer | null; lines: PaperLine[]; totals: PaperTotals; tenders: PaperTender[]; paidAt: number | null; replacesNumber: string | null; receiptNumber: string | null; fromRecord: number | null; billState: BillState | null;
  correction: { number: string; at: number; before: PaperTotals; after: PaperTotals } | null; refunded: number; left: number | null; reason: string | null; payNote: string | null; footer: string | null;
};
export type PaperSizeName = "a4" | "80" | "58";
type Mark = "original" | "copy" | null;
type Bi = (word: PaperWord | readonly [string, string]) => ReactNode;

/** Thai first, English smaller behind it; one language alone when the paper is in one. */
function words(language: PaperLanguage): Bi {
  function say(word: PaperWord | readonly [string, string]) {
    const [en, th] = typeof word === "string" ? PAPER_WORDS[word] : word;
    if (language === "en") return en;
    if (language === "th" || en === th) return <span lang="th">{th}</span>;
    return <><span lang="th">{th}</span> <span className="text-[0.86em] font-normal text-neutral-600">{en}</span></>;
  }
  return say;
}

export function PaperDocument({ paper, size, mark, ref }: { paper: PaperContent; size: PaperSizeName; mark: Mark; ref?: Ref<HTMLElement> }) {
  return size !== "a4" ? <PaperSlip paper={paper} width={size === "58" ? 58 : 80} mark={mark} ref={ref} /> : <PaperSheet paper={paper} mark={mark} ref={ref} />;
}

function TaxLine({ taxId, branchCode, t }: { taxId: string; branchCode?: string; t: Bi }) {
  return (
    <p>
      {t("taxId")} <span className="whitespace-nowrap tabular-nums">{paperTaxId(taxId)}</span>
      {branchCode ? <> <span className="whitespace-nowrap">{isHeadOffice(branchCode) ? t("headOffice") : <>{t("branch")} {branchCode}</>}</span></> : null}
    </p>
  );
}
function Seller({ seller, t }: { seller: PaperSeller; t: Bi }) {
  return (
    <>
      <p className="font-semibold">{seller.legalName}</p>
      <p className="whitespace-pre-line">{seller.address}</p>
      {hasTaxId(seller) ? <TaxLine taxId={seller.taxId} branchCode={seller.branchCode} t={t} /> : null}
    </>
  );
}
function Buyer({ buyer, t }: { buyer: PaperBuyer | null; t: Bi }) {
  return (
    <>
      <p className="font-semibold">{buyer?.name ?? t("walkIn")}</p>
      {buyer?.address ? <p className="whitespace-pre-line">{buyer.address}</p> : null}
      {buyer?.taxId ? <TaxLine taxId={buyer.taxId} branchCode={buyer.branchCode} t={t} /> : null}
    </>
  );
}
/** A diagonal word over a paper that no longer counts, on screen and in print. */
function Over({ paper, t }: { paper: PaperContent; t: Bi }) {
  const word = paper.status !== "issued" ? paper.status : paper.billState === "closed" ? "closed" : null;
  if (!word) return null;
  return <p data-testid="paper-over" className="pointer-events-none absolute inset-x-0 top-1/3 z-10 flex -rotate-12 justify-center"><span className="rounded-lg border-4 border-neutral-500 px-5 py-2 text-center text-2xl font-bold text-neutral-500 opacity-70">{t(word)}</span></p>;
}
function Row({ label, value, strong, className }: { label: ReactNode; value?: ReactNode; strong?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3", strong && "font-bold", className)}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      {value === undefined ? null : <span className="shrink-0 whitespace-nowrap text-right tabular-nums">{value}</span>}
    </div>
  );
}
function LineName({ line, mixed, language, t }: { line: PaperLine; mixed: boolean; language: PaperLanguage; t: Bi }) {
  const { name, also } = lineName(line, language);
  return (
    <>
      <p className="font-semibold [overflow-wrap:anywhere]">{line.part ? <>{t(line.part)}: </> : null}{name}{also ? <> <span className="text-[0.86em] font-normal text-neutral-600">{also}</span></> : null}{mixed && line.vatBase < lineCovered(line) ? " *" : ""}</p>
      {line.detail ? <p className="text-[0.86em] text-neutral-600 [overflow-wrap:anywhere]">{line.detail}</p> : null}
      {lineNotes(line).map((note) => <p key={note.word} className="text-[0.86em] text-neutral-600">{t(note.word)} <span className="whitespace-nowrap tabular-nums">{note.value}</span></p>)}
    </>
  );
}
const isMoneyIn = (kind: PaperKind) => kind === "receipt" || kind === "taxInvoice";
const isMoneyBack = (kind: PaperKind) => kind === "refund" || kind === "creditNote";
/** Still asking for money. A closed one asks for nothing. */
const isOpen = (paper: PaperContent) => paper.kind === "invoice" && paper.billState !== "paid" && paper.billState !== "closed" && paper.left !== 0;
const personName = (by: string | null) => by && !by.includes("@") ? by : null;

/** The words at the foot of every paper: what it stands for, and what it is not. */
function Notes({ paper, t }: { paper: PaperContent; t: Bi }) {
  const { kind, language, at, paidAt, correction, replacesNumber, receiptNumber, fromRecord, reason, footer } = paper;
  return (
    <>
      {correction ? <p>{t("forPaper")} <span className="whitespace-nowrap">{correction.number}</span>, {paperDay(correction.at, language)}{kind === "creditNote" && reason ? `. ${reason}` : ""}</p> : null}
      {[replacesNumber, receiptNumber].map((number) => number ? <p key={number}>{t("replaces")} <span className="whitespace-nowrap">{number}</span></p> : null)}
      {paidAt !== null && paperDay(paidAt, language) !== paperDay(at, language) ? <p>{t(kind === "creditNote" ? "refundDate" : "moneyMoved")} {paperDay(paidAt, language)}</p> : null}
      {fromRecord !== null ? <p>{t("fromRecord")} {paperDay(fromRecord, language)}</p> : null}
      {kind !== "taxInvoice" && kind !== "creditNote" ? <p>{t("notTax")}</p> : null}
      {footer ? <p className="whitespace-pre-line">{footer}</p> : null}
    </>
  );
}

function PaperSheet({ paper, mark, ref }: { paper: PaperContent; mark: Mark; ref?: Ref<HTMLElement> }) {
  const { kind, language, lines, totals, currency, tenders, correction, left } = paper, t = words(language);
  const mixed = totals.vatBase > 0 && totals.exempt > 0, open = isOpen(paper), name = personName(paper.by);
  const big = open && left ? left : totals.total;
  const head = "border-b-2 border-neutral-900 pb-2 text-left align-bottom text-[0.86em] font-semibold text-neutral-600", cell = "border-b border-neutral-300 py-2.5 align-top";
  return (
    <article ref={ref} data-paper="a4" data-testid="paper" aria-label={`${PAPER_TITLES[kind][0]} ${paper.number ?? ""}`} className="paper-doc @container relative w-full bg-white p-5 text-[13px] leading-normal text-neutral-900 shadow-md">
      <Over paper={paper} t={t} />
      <div className="paper-page flex flex-col gap-5 @2xl:gap-7">
        <header className="flex flex-col gap-4 @2xl:flex-row @2xl:justify-between @2xl:gap-8">
          <div className="min-w-0 [overflow-wrap:anywhere] @2xl:max-w-[62%]"><Seller seller={paper.seller} t={t} /></div>
          <div className="@2xl:shrink-0 @2xl:text-right">
            {language === "en" ? null : <p lang="th" className="text-xl font-bold leading-snug">{PAPER_TITLES[kind][1]}</p>}
            {language === "th" ? null : <p className={cn(language === "en" ? "text-xl font-bold" : "text-neutral-600")}>{PAPER_TITLES[kind][0]}</p>}
            <p className="mt-1 text-[15px] font-bold whitespace-nowrap">{paper.number}</p>
            <p>{paperDay(paper.at, language)}</p>
            {mark && paper.status === "issued" ? <p data-testid="paper-mark" className="mt-1.5"><span className="inline-block rounded border border-neutral-500 px-2 py-0.5 text-[0.86em]">{t(mark)}</span></p> : null}
          </div>
        </header>
        <div className="flex flex-col gap-4 @2xl:flex-row @2xl:justify-between @2xl:gap-8">
          <section className="min-w-0 [overflow-wrap:anywhere]"><p className="text-[0.86em] text-neutral-600">{t("customer")}</p><Buyer buyer={paper.buyer} t={t} /></section>
          <section className="rounded-lg border border-neutral-300 bg-neutral-100 px-5 py-3 text-right @2xl:min-w-64 @2xl:shrink-0 @2xl:self-start">
            <p className="text-[0.92em]">{t(isMoneyBack(kind) ? "givenBack" : kind !== "invoice" ? "paid" : open ? "toPay" : paper.billState === "closed" ? "closed" : "paidInFull")}</p>
            <p className="text-2xl font-bold tabular-nums">{paperTotal(big, currency)}</p>
            {open && paper.dueDate ? <p>{t("by")} <b className="whitespace-nowrap">{paperDay(paper.dueDate, language)}</b></p> : null}
            {tenders.length ? <p>{tenders.map((tender, index) => <span key={index}>{index ? ", " : ""}{t(methodWords(tender.method))}{tenders.length > 1 ? ` ${paperMoney(tender.amount)}` : ""}</span>)}</p> : null}
            {tenders.map((tender, index) => tender.received !== undefined && tender.received > tender.amount ? <p key={index} className="text-[0.92em] tabular-nums">{t("received")} {paperMoney(tender.received)}, {t("change")} {paperMoney(tender.received - tender.amount)}</p> : null)}
          </section>
        </div>
        <table className="w-full border-collapse">
          <thead><tr><th className={head}>{t("description")}</th><th className={cn(head, "hidden px-3 text-right @2xl:table-cell")}>{t("quantity")}</th><th className={cn(head, "hidden px-3 text-right @2xl:table-cell")}>{t("price")}</th><th className={cn(head, "pl-3 text-right")}>{t("amount")}</th></tr></thead>
          <tbody>
            {lines.map((line, index) => {
              const { qty, price } = unitOf(line);
              return (
                <tr key={index} className="break-inside-avoid">
                  <td className={cell}><LineName line={line} mixed={mixed} language={language} t={t} /><p className="text-[0.86em] tabular-nums text-neutral-600 @2xl:hidden">{qty} × {paperMoney(price)}</p></td>
                  <td className={cn(cell, "hidden px-3 text-right tabular-nums @2xl:table-cell")}>{qty}</td>
                  <td className={cn(cell, "hidden px-3 text-right tabular-nums @2xl:table-cell")}>{paperMoney(price)}</td>
                  <td className={cn(cell, "whitespace-nowrap pl-3 text-right tabular-nums")}>{paperMoney(line.covered ?? line.amount)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex break-inside-avoid flex-col-reverse gap-4 @2xl:flex-row @2xl:justify-between @2xl:gap-8">
          <p lang="th" className="min-w-0 font-semibold">{language !== "en" && currency === "THB" ? `(${bahtInThaiWords(big)})` : null}</p>
          <div className="space-y-1 @2xl:w-80 @2xl:shrink-0">
            {correction ? <><Row label={t("valueBefore")} value={paperMoney(correction.before.total - correction.before.vat)} /><Row label={t("correctValue")} value={paperMoney(correction.after.total - correction.after.vat)} /></> : null}
            {mixed || (totals.exempt > 0 && totals.vatBase === 0) ? <Row label={<>{mixed ? "* " : ""}{t("noVatTotal")}</>} value={paperMoney(totals.exempt)} /> : null}
            {totals.vatBase > 0 ? <><Row label={t(correction ? "difference" : "beforeVat")} value={paperMoney((correction ? totals.total : totals.vatBase) - totals.vat)} /><Row label="VAT 7%" value={paperMoney(totals.vat)} /></> : correction ? <Row label={t("difference")} value={paperMoney(totals.total)} /> : null}
            <Row strong className="border-t border-neutral-400 pt-1.5 text-[15px]" label={t(isMoneyBack(kind) ? "totalReturned" : "total")} value={paperTotal(totals.total, currency)} />
            {isMoneyIn(kind) && paper.refunded > 0 ? <Row label={t("refunded")} value={paperMoney(-paper.refunded)} /> : null}
            {open && left !== null && left !== totals.total ? <Row strong label={t("toPay")} value={paperTotal(left, currency)} /> : null}
          </div>
        </div>
        <div className="paper-foot flex break-inside-avoid flex-col gap-6">
          {open && paper.payNote ? <section className="rounded-lg border border-neutral-300 px-4 py-3"><p className="text-[0.92em] text-neutral-600">{t("howToPay")}</p><p className="font-semibold whitespace-pre-line [overflow-wrap:anywhere]">{paper.payNote}</p><p>{t("write")} <b className="whitespace-nowrap">{paper.number}</b></p></section> : null}
          {kind === "invoice" ? null : (
            <div className="grid grid-cols-2 gap-8 pt-6 text-center">
              {([[isMoneyIn(kind) ? "receivedBy" : "issuedBy", name], ["takenBy", null]] as const).map(([word, who]) => <div key={word}><p className="min-h-6">{who}</p><p className="border-t border-neutral-500 pt-1 text-[0.92em]">{t(word)}</p></div>)}
            </div>
          )}
          <footer className="space-y-0.5 text-[0.92em] text-neutral-700 [overflow-wrap:anywhere]"><Notes paper={paper} t={t} /></footer>
        </div>
      </div>
    </article>
  );
}

const DASH = "border-t border-dashed border-neutral-500 py-2.5";
function PaperSlip({ paper, width, mark, ref }: { paper: PaperContent; width: 58 | 80; mark: Mark; ref?: Ref<HTMLElement> }) {
  const { kind, language, lines, totals, currency, tenders, correction, left } = paper, t = words(language), open = isOpen(paper), mixed = totals.vatBase > 0 && totals.exempt > 0, name = personName(paper.by);
  return (
    <article ref={ref} data-paper={width} data-testid="paper" aria-label={`${PAPER_TITLES[kind][0]} ${paper.number ?? ""}`} style={{ width: `${width}mm` }}
      className={cn("paper-doc relative mx-auto max-w-full bg-white p-[3mm] leading-normal text-neutral-900 shadow-md", width === 58 ? "text-[11px]" : "text-[12.5px]")}>
      <Over paper={paper} t={t} />
      <header className="pb-2.5 text-center [overflow-wrap:anywhere]"><Seller seller={paper.seller} t={t} /></header>
      <div className={cn(DASH, "text-center")}>
        {language === "en" ? null : <p lang="th" className="text-[1.25em] font-bold">{PAPER_TITLES[kind][1]}</p>}
        {language === "th" ? null : <p className={language === "en" ? "text-[1.25em] font-bold" : "text-neutral-600"}>{PAPER_TITLES[kind][0]}</p>}
        {mark && paper.status === "issued" ? <p data-testid="paper-mark" className="pt-1 text-[0.92em]">{t(mark)}</p> : null}
      </div>
      <div className={DASH}>
        <div className="flex flex-wrap justify-between gap-x-3"><b className="whitespace-nowrap">{paper.number}</b><span className="whitespace-nowrap">{paperDay(paper.at, language)} {paperTime(paper.at)}</span></div>
        <div className="[overflow-wrap:anywhere]"><Buyer buyer={paper.buyer} t={t} /></div>
      </div>
      <div className={cn(DASH, "space-y-2")}>
        {lines.map((line, index) => {
          const { qty, price } = unitOf(line);
          return <div key={index} className="flex items-start justify-between gap-3"><div className="min-w-0"><LineName line={line} mixed={mixed} language={language} t={t} /><p className="text-[0.92em] tabular-nums text-neutral-600">{qty} × {paperMoney(price)}</p></div><b className="shrink-0 whitespace-nowrap tabular-nums">{paperMoney(line.covered ?? line.amount)}</b></div>;
        })}
      </div>
      <div className={DASH}>
        {correction ? <><Row label={t("valueBefore")} value={paperMoney(correction.before.total - correction.before.vat)} /><Row label={t("correctValue")} value={paperMoney(correction.after.total - correction.after.vat)} /><Row label={t("difference")} value={paperMoney(totals.total - totals.vat)} /></> : null}
        <Row strong className="text-[1.2em]" label={t(isMoneyBack(kind) ? "totalReturned" : "total")} value={paperTotal(totals.total, currency)} />
        {kind === "taxInvoice" && totals.vatBase > 0 ? <Row label={t("beforeVat")} value={paperMoney(totals.vatBase - totals.vat)} /> : null}
        {totals.vat > 0 ? <Row label={t("vatIncluded")} value={paperMoney(totals.vat)} /> : null}
        {mixed ? <Row label={<>* {t("noVat")}</>} value={paperMoney(totals.exempt)} /> : totals.vatBase === 0 && !lines.some((line) => line.prepaid || line.vatLater) ? <Row label={t("noVat")} /> : null}
      </div>
      <div className={cn(DASH, "empty:hidden")}>
        {tenders.map((tender, index) => (
          <div key={index}>
            <Row label={t(methodWords(tender.method))} value={paperMoney(tender.amount)} />
            {tender.received !== undefined && tender.received > tender.amount ? <><Row label={t("received")} value={paperMoney(tender.received)} /><Row label={t("change")} value={paperMoney(tender.received - tender.amount)} /></> : null}
          </div>
        ))}
        {open ? <Row strong label={t("toPay")} value={paperTotal(left ?? totals.total, currency)} /> : null}
        {open && paper.dueDate ? <Row label={t("by")} value={paperDay(paper.dueDate, language)} /> : null}
        {open && paper.payNote ? <div className="pt-1 [overflow-wrap:anywhere]"><p className="text-neutral-600">{t("howToPay")}</p><p className="whitespace-pre-line font-semibold">{paper.payNote}</p><p>{t("write")} <b className="whitespace-nowrap">{paper.number}</b></p></div> : null}
        {paper.refunded > 0 ? <Row label={t("refunded")} value={paperMoney(-paper.refunded)} /> : null}
      </div>
      <footer className={cn(DASH, "space-y-0.5 pb-0 text-center text-[0.92em] [overflow-wrap:anywhere]")}>
        {isMoneyIn(kind) || name ? <p>{name ? <>{t(isMoneyIn(kind) ? "receivedBy" : "issuedBy")} {name}</> : tenders.some((tender) => tender.method === "stripe") ? t("paidOnline") : null}</p> : null}
        <Notes paper={paper} t={t} />
      </footer>
    </article>
  );
}
