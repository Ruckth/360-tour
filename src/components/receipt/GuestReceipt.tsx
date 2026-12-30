import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatReceiptNumber } from "convex/shared/orderMath";
import { Ban, Check, FileDown, Link2Off, RotateCcw, Share2 } from "lucide-react";
import { useEffect } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ResortHelpLinks } from "@/components/global/ResortHelpLinks";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCanShare } from "@/hooks/use-can-share";
import { printOnlyCss } from "@/lib/print-only-css";
import { cn } from "@/lib/utils";
import { formatDateTime, formatMoney } from "@/shared/format";
import { GuestPaper } from "./GuestPaper";
import { advanceKey, receiptLineNotes } from "./line-notes";

type ReceiptView = Extract<FunctionReturnType<typeof api.pos.receiptLinks.byToken>, { state: "receipt" }>;
type Translate = ReturnType<typeof useTranslations<"GuestReceipt">>;

/**
 * Printing (Save PDF) keeps only the receipt, black on white in any theme: the site's header and footer,
 * and the buttons, leave the layout. A static string, so nothing from the receipt reaches the stylesheet.
 */
// Black on white even from dark mode with background graphics on: the status boxes' dark fills go too.
const PRINT_CSS = printOnlyCss(".guest-receipt", { page: "margin: 12mm;", box: "border: 0 !important;", extra: ".guest-receipt * { background: transparent !important; }" });

/**
 * Receipt on phone: the receipt a guest opens from the QR on the customer display. View only, at phone
 * width, with Save PDF (print) and Share. Paid, refunded and void receipts each say so at the top. One
 * answer for every link that does not work. Opening it tells the display, which then says "On your phone".
 */
export function GuestReceipt({ token }: { token: string }) {
  const view = useQuery(api.pos.receiptLinks.byToken, { token });
  const markOpened = useMutation(api.pos.receiptLinks.markOpened);
  const opened = view?.state === "receipt";
  useEffect(() => {
    // Idempotent on the server; a failure only means the display keeps its QR until it times out.
    if (opened) markOpened({ token }).catch(() => undefined);
  }, [opened, token, markOpened]);
  return (
    // The site shell already holds the page's one <main>.
    <div data-testid="guest-receipt" data-state={view === undefined ? "loading" : view.state === "unavailable" ? view.state : view.status} className="mx-auto w-full max-w-md px-4 pb-16 pt-24 sm:pt-28">
      {view === undefined ? <ReceiptLoading /> : view.state === "unavailable" ? <ReceiptUnavailable /> : view.state === "paper" ? <GuestPaper view={view} token={token} /> : <Receipt view={view} />}
    </div>
  );
}

function Receipt({ view }: { view: ReceiptView }) {
  const t = useTranslations("GuestReceipt");
  const locale = useLocale();
  const canShare = useCanShare();
  const money = (amount: number) => formatMoney(amount, view.currency, { locale });
  const number = formatReceiptNumber(view.receiptNumber);
  const date = formatDateTime(view.paidAt, { locale });
  const isVoid = view.status === "void";

  async function share() {
    try {
      await navigator.share({ title: t("shareTitle", { number }), text: shareText(view, t, money, number, date) });
    } catch {
      // Closing the share sheet is not a failure; nothing else to do here.
    }
  }

  return (
    <>
      <style>{PRINT_CSS}</style>
      <article aria-labelledby="guest-receipt-title" className="guest-receipt rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm sm:p-6">
        <header>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">{t("eyebrow")}</p>
          <h1 id="guest-receipt-title" className="mt-2 font-serif text-3xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere]">{view.businessName}</h1>
          <p className="mt-1 text-sm tabular-nums text-muted-foreground">{t("meta", { number, date })}</p>
        </header>

        <ReceiptStatus view={view} money={money} />

        <ul className={cn("mt-4 divide-y divide-border border-y border-border", isVoid && "text-muted-foreground")}>
          {view.lines.map((line, index) => {
            // As the display printed the row: the coupon's share apart from the staff discount, and advances.
            const notes = receiptLineNotes(line, view.coupon, t, money);
            return (
              <li key={index} className="flex items-baseline justify-between gap-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-foreground [overflow-wrap:anywhere]">{line.name}</p>
                  {notes.length ? <p className="mt-0.5 text-xs tabular-nums text-muted-foreground [overflow-wrap:anywhere]">{notes.join(" · ")}</p> : null}
                </div>
                <p className="shrink-0 text-right font-medium tabular-nums">{money(line.total)}</p>
              </li>
            );
          })}
        </ul>

        <dl className="mt-3 space-y-1.5 text-sm tabular-nums">
          {view.coupon ? <TotalRow label={t("coupon", { code: view.coupon.code })} value={`−${money(view.coupon.saving)}`} /> : null}
          <TotalRow label={t("total")} value={money(view.total)} strong strike={isVoid} />
          <TotalRow label={t("vatIncluded")} value={money(view.vat)} muted />
          {view.total > view.amountPaid ? <TotalRow label={t(advanceKey(view.lines))} value={`−${money(view.total - view.amountPaid)}`} muted /> : null}
          {view.refunded > 0 ? <TotalRow label={t("refundedRow")} value={`−${money(view.refunded)}`} /> : null}
        </dl>

        <div data-screen-only className="mt-6 grid grid-cols-2 gap-3">
          <Button type="button" variant="outline" className={cn("min-h-11", !canShare && "col-span-2")} onClick={() => window.print()}>
            <FileDown aria-hidden className="size-4" />
            {t("savePdf")}
          </Button>
          {canShare ? (
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void share()}>
              <Share2 aria-hidden className="size-4" />
              {t("share")}
            </Button>
          ) : null}
        </div>
        <p data-screen-only className="mt-4 text-center text-xs leading-relaxed text-muted-foreground">{t("keepNote")}</p>
      </article>
    </>
  );
}

/** Paid (and what came back, if some did), refunded or void: always the first thing under the heading. */
function ReceiptStatus({ view, money }: { view: ReceiptView; money: (amount: number) => string }) {
  const t = useTranslations("GuestReceipt");
  if (view.status === "void") {
    return (
      <div data-testid="guest-receipt-status" className="mt-4 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-destructive">
        <p className="flex items-center gap-2 font-semibold"><Ban aria-hidden className="size-4 shrink-0" />{t("void")}</p>
        <p className="mt-1 text-sm">{t("voidCopy")}</p>
      </div>
    );
  }
  if (view.status === "refunded") {
    return (
      <div data-testid="guest-receipt-status" className="mt-4 rounded-xl border border-border bg-muted px-4 py-3 text-foreground">
        <p className="flex items-center gap-2 font-semibold tabular-nums"><RotateCcw aria-hidden className="size-4 shrink-0" />{t("refunded", { amount: money(view.refunded) })}</p>
        <p className="mt-1 text-sm text-muted-foreground">{t("refundedCopy")}</p>
        {view.replacementVoucher ? <p className="mt-1 text-sm text-muted-foreground">{t("replacementVoucher")}</p> : null}
      </div>
    );
  }
  return (
    <div data-testid="guest-receipt-status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-200">
      <p className="flex items-center gap-2 font-semibold tabular-nums"><Check aria-hidden className="size-4 shrink-0" strokeWidth={3} />{t("paid", { amount: money(view.amountPaid > 0 ? view.amountPaid : view.total) })}</p>
      {view.refunded > 0 ? <p className="mt-1 text-sm tabular-nums">{t("refundedInPart", { amount: money(view.refunded) })}</p> : null}
      {view.refunded > 0 && view.replacementVoucher ? <p className="mt-1 text-sm">{t("replacementVoucher")}</p> : null}
    </div>
  );
}

function TotalRow({ label, value, strong, muted, strike }: { label: string; value: string; strong?: boolean; muted?: boolean; strike?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4", strong && "pt-1 text-base font-semibold text-foreground", muted && "text-xs text-muted-foreground")}>
      <dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt>
      <dd className={cn("shrink-0 text-right", strike && "line-through")}>{value}</dd>
    </div>
  );
}

/** The receipt as plain text for the share sheet: no link, so sharing never hands the page on. */
function shareText(view: ReceiptView, t: Translate, money: (amount: number) => string, number: string, date: string) {
  const status = view.status === "void" ? t("void") : view.status === "refunded" ? t("refunded", { amount: money(view.refunded) }) : null;
  return [
    view.businessName,
    t("meta", { number, date }),
    ...(status ? [status] : []),
    "",
    ...view.lines.map((line) => `${line.qty > 1 ? `${line.qty} × ` : ""}${line.name}  ${money(line.total)}`),
    "",
    ...(view.coupon ? [`${t("coupon", { code: view.coupon.code })}  −${money(view.coupon.saving)}`] : []),
    `${t("total")}  ${money(view.total)}`,
    `${t("vatIncluded")}  ${money(view.vat)}`,
    ...(view.refunded > 0 ? [`${t("refundedRow")}  −${money(view.refunded)}`] : []),
  ].join("\n");
}

function ReceiptLoading() {
  const t = useTranslations("GuestReceipt");
  return (
    <div role="status" aria-live="polite" className="rounded-2xl border border-border bg-card p-5">
      <span className="sr-only">{t("loading")}</span>
      <Skeleton className="h-3 w-24" />
      <Skeleton className="mt-3 h-8 w-2/3" />
      <Skeleton className="mt-5 h-12 w-full rounded-xl" />
      <Skeleton className="mt-5 h-40 w-full" />
    </div>
  );
}

/** Wrong, mistyped and expired links all land here, with the same words. */
function ReceiptUnavailable() {
  const t = useTranslations("GuestReceipt");
  return (
    <>
    <section data-testid="guest-receipt-unavailable" className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
      <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-gold/10">
        <Link2Off aria-hidden className="size-7 text-gold" />
      </span>
      <h1 className="mt-5 font-serif text-2xl font-semibold text-foreground">{t("unavailableTitle")}</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t("unavailableCopy")}</p>
    </section>
    <ResortHelpLinks
      testId="receipt-help-links"
      words={(phone) => ({ title: t("helpTitle"), chat: t("chat"), whatsapp: t("whatsapp"), line: t("line"), email: t("email"), call: t("call", { phone }) })}
    />
    </>
  );
}
