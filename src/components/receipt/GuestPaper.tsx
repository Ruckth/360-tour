import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Ban, Check, Clock, Eye, FileDown, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate, formatDateTime, formatMoney } from "@/shared/format";
import { PaperDocument } from "./PaperDocument";
import { paperPrintCss } from "./print-paper";

export type GuestPaperView = Extract<FunctionReturnType<typeof api.pos.receiptLinks.byToken>, { state: "paper" }>;

const TONE = {
  good: "bg-emerald-50 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-200",
  open: "border border-gold/40 bg-gold/10 text-foreground",
  plain: "border border-border bg-muted text-foreground",
  over: "border border-destructive/30 bg-destructive/10 text-destructive",
} as const;

/**
 * One paper on the customer's phone. Someone else may see the phone, so who it is for and what was bought are not even
 * asked for until they tap; the number, the amount and whether it still counts are always there. The paper itself is in its own language.
 */
export function GuestPaper({ view, token }: { view: GuestPaperView; token: string }) {
  const t = useTranslations("GuestReceipt");
  const locale = useLocale();
  const [shown, setShown] = useState(false);
  const content = useQuery(api.pos.receiptLinks.paperByToken, shown ? { token } : "skip");
  const money = (amount: number) => formatMoney(amount, view.currency, { locale });
  const { kind, left, total, billState } = view, back = kind === "refund" || kind === "creditNote";
  const status = view.status === "cancelled" ? { tone: "over", icon: Ban, title: t("paperCancelled"), copy: t("paperAsk") } as const
    : view.status === "replaced" ? { tone: "plain", icon: RotateCcw, title: t("paperReplaced"), copy: t("paperAsk") } as const
      : back ? { tone: "plain", icon: RotateCcw, title: t("paperGivenBack", { amount: money(total) }), copy: null } as const
        : billState === "closed" ? { tone: "plain", icon: Ban, title: t("paperClosed"), copy: t("paperAsk") } as const
        : kind === "invoice" && billState !== "paid" ? { tone: "open", icon: Clock, title: t("paperToPay", { amount: money(left ?? total) }), copy: view.dueDate ? t("paperDue", { date: formatDate(view.dueDate, { locale }) }) : null } as const
          : { tone: "good", icon: Check, title: t("paid", { amount: money(total) }), copy: view.refunded > 0 ? t("refundedInPart", { amount: money(view.refunded) }) : null } as const;
  const Icon = status.icon;
  return (
    <>
      <style>{paperPrintCss("a4", 0)}</style>
      <section aria-labelledby="guest-receipt-title" className="rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm sm:p-6">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">{t("paperKind", { kind })}</p>
        <h1 id="guest-receipt-title" className="mt-2 font-serif text-2xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere]">{view.from}</h1>
        <p className="mt-1 text-sm tabular-nums text-muted-foreground">{[view.number, formatDateTime(view.at, { locale })].filter(Boolean).join(" · ")}</p>
        <div data-testid="guest-receipt-status" className={cn("mt-4 rounded-xl px-4 py-3", TONE[status.tone])}>
          <p className="flex items-center gap-2 font-semibold tabular-nums"><Icon aria-hidden className="size-4 shrink-0" />{status.title}</p>
          {status.copy ? <p className="mt-1 text-sm tabular-nums">{status.copy}</p> : null}
        </div>
        {shown && !content ? <Skeleton className="mt-5 h-64 w-full" /> : shown && content?.state === "unavailable" ? <p className="mt-5 text-sm leading-relaxed text-muted-foreground">{t("unavailableCopy")}</p> : shown && content?.state === "content" ? (
          <>
            <div className="mt-5 overflow-hidden rounded-lg border border-border"><PaperDocument paper={content} size="a4" mark="copy" /></div>
            <Button type="button" variant="outline" className="mt-5 min-h-11 w-full" onClick={() => window.print()}><FileDown aria-hidden className="size-4" />{t("savePdf")}</Button>
            <p className="mt-4 text-center text-xs leading-relaxed text-muted-foreground">{t("paperKeep")}</p>
          </>
        ) : (
          <>
            <Button type="button" className="mt-5 min-h-11 w-full" onClick={() => setShown(true)}><Eye aria-hidden className="size-4" />{t("paperShow")}</Button>
            <p className="mt-3 text-center text-xs leading-relaxed text-muted-foreground">{t("paperHidden")}</p>
          </>
        )}
      </section>
    </>
  );
}
