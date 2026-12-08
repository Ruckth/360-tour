"use client";

import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { CreditCard, Landmark } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { useLocale, useTranslations } from "@/platform/intl";
import { HostedPayChoice } from "./HostedPayChoice";
import { releasedTransfer, ReleasedTransferNotice } from "./ReleasedTransfer";
import { TrustRow } from "./TrustRow";

// The transfer screen and its QR libraries load only once a guest has a transfer to show.
const TransferInstructions = lazy(() => import("./TransferInstructions").then(module => ({ default: module.TransferInstructions })));

/**
 * The lazy transfer screen. If its code can't load (a deploy replaced the chunk, the connection
 * dropped), say where the transfer stands and offer a reload: never a card button, because the
 * guest may already have sent the money. A failed lazy import stays failed until the page reloads.
 */
function TransferScreen(props: ComponentProps<typeof TransferInstructions>) {
  const t = useTranslations("Pay");
  const locale = useLocale();
  const { check } = props;
  const message = check.state === "submitted"
    ? t("checking", { time: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(check.holdUntil) })
    : check.state === "confirmed" ? t("confirmed", { receipt: check.receiptNumber ?? "" }) : t("loadError");
  return (
    <InlineErrorBoundary message="" renderFallback={() => (
      <div role="alert" className="space-y-2 text-sm">
        <p>{message}</p>
        {check.state !== "confirmed" && <Button type="button" variant="outline" onClick={() => window.location.reload()}>{t("reload")}</Button>}
      </div>
    )}>
      <Suspense fallback={null}><TransferInstructions {...props} /></Suspense>
    </InlineErrorBoundary>
  );
}

export type PayRail = "card" | "transfer" | "promptpay";

/**
 * Language only changes the order of the ways to pay: Thai guests see Thai QR (when Stripe offers
 * it) and bank transfer first; everyone else sees card first.
 */
export function payRailOrder(locale: string): PayRail[] {
  return locale === "th" ? ["promptpay", "transfer", "card"] : ["card", "promptpay", "transfer"];
}

/**
 * W1a ways to pay a stay, on the pay page. Card checkout always stays; bank transfer appears only
 * while the owner's switch is on and the stay can take it, and Thai QR on Stripe's page (W1a-2) only
 * while the server offers it. With card the only way, the page's own Pay button (`payButton`) shows
 * alone, as before the switches existed; `payButton(true)` is its waiting state while the ways to pay
 * load. `initialRail` is the rail the guest picked on the details step, so it opens in one tap.
 * `onStayChanged` runs once a payment we were waiting on is decided (Stripe stops confirming, staff
 * confirm or release a sent transfer, or open bank details close), so the page reads the stay again.
 */
export function StayPayMethods({ bookingId, accessToken, locale, amountDue, initialRail, acceptedTerms, onPayByCard, cardBusy, payButton, onStayChanged }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  locale: string;
  /** What the stay owes now, in minor units, as `bookings.getById` reports it. */
  amountDue: number;
  initialRail?: PayRail;
  acceptedTerms?: { version: string; locale: string };
  onPayByCard: () => void;
  /** Card checkout is starting, or Pay is not ready yet: no way to pay can start. */
  cardBusy?: boolean;
  payButton: (waiting: boolean) => ReactNode;
  onStayChanged?: () => void;
}) {
  const t = useTranslations("Pay");
  const hosted = useTranslations("HostedPay");
  const options = useQuery(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken });
  const startTransfer = useMutation(api.bookings.transferChecks.startTransfer);
  const [rail, setRail] = useState<PayRail | null>(initialRail ?? null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(false);
  const staged = useRef(false);
  // The guest chose transfer on the details step: open its details without another tap, once,
  // and only before any check exists (a released check's message stays until they choose again).
  const stagedTransfer = initialRail === "transfer" && options?.transfer.offered === true && options.transfer.check === null;
  useEffect(() => {
    if (!stagedTransfer || staged.current) return;
    staged.current = true;
    void startTransfer({ bookingId, accessToken, ...(acceptedTerms ? { acceptedTerms } : {}) }).catch(() => setError(true));
  }, [stagedTransfer, startTransfer, bookingId, accessToken, acceptedTerms]);
  // A payment we were waiting on is decided (Stripe for Thai QR, staff for a sent transfer), or open
  // bank details closed (the clock ends an unsent one with the date hold): the stay may be paid, due
  // again with a new hold, or ended, so the page must not keep its old amount or Pay.
  const transferState = options?.transfer.check?.state;
  const waiting = options && (options.hosted.processing || transferState === "reserved" || transferState === "submitted");
  const wasWaiting = useRef(false);
  useEffect(() => {
    if (waiting) wasWaiting.current = true;
    else if (waiting === false && wasWaiting.current) {
      wasWaiting.current = false;
      onStayChanged?.();
    }
  }, [waiting, onStayChanged]);
  if (options === undefined) return <>{payButton(true)}<TrustRow methods={["card"]} /></>;

  const { offered, check } = options.transfer;
  // A sent or settled transfer is the stay's payment now; card returns only if staff release it.
  if (check && (check.state === "submitted" || check.state === "confirmed")) {
    return <TransferScreen bookingId={bookingId} accessToken={accessToken} check={check} />;
  }
  // Stripe is still confirming a payment: nothing new starts until it succeeds or fails.
  if (options.hosted.processing) return <p role="status" className="text-sm">{hosted("processing")}</p>;
  const rails = payRailOrder(locale).filter(item => item === "card"
    || (item === "promptpay" ? options.hosted.promptpay.offered : offered || check?.state === "reserved"));
  // A transfer closed without the money that the guest may have sent: say why, whatever they choose
  // next. A check closed because they chose card shows only on tapping Bank transfer.
  const releasedCheck = releasedTransfer(check, amountDue);
  const released = releasedCheck ? <ReleasedTransferNotice check={releasedCheck} /> : null;
  if (rails.length === 1) return <>{released}{payButton(false)}<TrustRow methods={rails} /></>;
  const openCheck = check?.state === "reserved" ? check : null;

  async function chooseTransfer() {
    setRail("transfer");
    if (openCheck) return;
    setStarting(true);
    setError(false);
    try {
      await startTransfer({ bookingId, accessToken, ...(acceptedTerms ? { acceptedTerms } : {}) });
    } catch {
      setError(true);
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-3">
      {released}
      <h2 className="text-base font-semibold">{t("methodsTitle")}</h2>
      <div className="grid gap-2">
        {rails.map(item => item === "promptpay" ? (
          <HostedPayChoice key="promptpay" bookingId={bookingId} accessToken={accessToken} locale={locale} acceptedTerms={acceptedTerms}
            selected={rail === "promptpay"} onChoose={() => setRail("promptpay")} disabled={cardBusy || starting} />
        ) : item === "card" ? (
          <Button key="card" type="button" variant={rail === "card" ? "default" : "outline"} className="h-auto justify-start py-3" disabled={cardBusy} onClick={() => { setRail("card"); onPayByCard(); }}>
            <CreditCard aria-hidden /><span className="text-left"><span className="block">{t("card")}</span><span className="block text-xs font-normal opacity-80">{t("cardHint")}</span></span>
          </Button>
        ) : (
          <Button key="transfer" type="button" variant={rail === "transfer" ? "default" : "outline"} className="h-auto justify-start py-3" disabled={cardBusy || starting} onClick={chooseTransfer}>
            <Landmark aria-hidden /><span className="text-left"><span className="block">{t("transfer")}</span><span className="block text-xs font-normal opacity-80">{t("transferHint")}</span></span>
          </Button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t("error")}</p>}
      <TrustRow methods={rails} />
      {rail === "transfer" && openCheck && (
        <TransferScreen bookingId={bookingId} accessToken={accessToken} check={openCheck} onPayByCard={onPayByCard} />
      )}
      {rail === "transfer" && check?.state === "closed" && !released && offered && (
        <TransferScreen bookingId={bookingId} accessToken={accessToken} check={check} onRetry={chooseTransfer} onPayByCard={onPayByCard} />
      )}
    </div>
  );
}
