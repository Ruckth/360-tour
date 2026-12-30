import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { CreditCard, Landmark } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/shared/format";
import { refusalData } from "@/shared/format/errors";
import { useTranslations } from "use-intl";
import { HostedPayChoice, isTermsChangedError } from "./HostedPayChoice";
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
  const { check } = props;
  const message = check.state === "submitted" ? t("checkingStay") : check.state === "confirmed" ? t("confirmed", { receipt: check.receiptNumber ?? "" }) : t("loadError");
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
 * W1a ways to pay a stay, on the pay page. Card, bank transfer and Thai QR on Stripe's page (W1a-2)
 * each show only while the server offers them on this stay; with none, the guest is asked to contact
 * us. With card the only way, the page's own Pay button (`payButton`) shows
 * alone, as before the switches existed; `payButton(true)` is its waiting state while the ways to pay
 * load. `onStayChanged` runs once a payment we were waiting on is decided (Stripe stops confirming,
 * staff confirm or release a sent transfer, or open bank details close), so the page reads the stay
 * again. `onTermsChanged` runs when the server refuses transfer or Thai QR with `terms_changed` or
 * `stay_range_changed`, so the page clears the agreement tick and re-reads the stay.
 */
export function StayPayMethods({ bookingId, accessToken, locale, amountDue, acceptedTerms, onPayByCard, cardBusy, payButton, onStayChanged, onTermsChanged }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  locale: string;
  /** What the stay owes now, in minor units, as `bookings.getById` reports it. */
  amountDue: number;
  acceptedTerms?: { version: string; locale: string };
  onPayByCard: () => void;
  /** Card checkout is starting, or Pay is not ready yet: no way to pay can start. */
  cardBusy?: boolean;
  payButton: (waiting: boolean) => ReactNode;
  onStayChanged?: () => void;
  onTermsChanged?: () => void;
}) {
  const t = useTranslations("Pay");
  const hosted = useTranslations("HostedPay");
  const booking = useTranslations("Booking");
  const options = useQuery(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken });
  const startTransfer = useMutation(api.bookings.transferChecks.startTransfer);
  const [rail, setRail] = useState<PayRail | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<"error" | "anotherWaiting" | null>(null);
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
  if (options === undefined) return payButton(true);

  const { offered, check } = options.transfer;
  // A sent or settled transfer is the stay's payment now; card returns only if staff release it.
  // A confirmed one the stay still owes after (too little was sent) says so above the ways to pay the rest.
  // Nothing received any more (staff cancelled that payment): only the ways to pay, as for a new stay.
  const owing = check?.state === "confirmed" && check.leftMinor > 0;
  const partPaid = owing && check.receivedMinor ? { received: check.receivedMinor, left: check.leftMinor } : null;
  if (check && !owing && (check.state === "submitted" || check.state === "confirmed")) {
    return <TransferScreen bookingId={bookingId} accessToken={accessToken} check={check} />;
  }
  // Stripe is still confirming a payment: nothing new starts until it succeeds or fails.
  if (options.hosted.processing) return <p role="status" className="text-sm">{hosted("processing")}</p>;
  const rails = payRailOrder(locale).filter(item => item === "card" ? options.hosted.card
    : (item === "promptpay" ? options.hosted.promptpay.offered : offered || check?.state === "reserved"));
  // A transfer closed without the money that the guest may have sent: say why, whatever they choose
  // next. A check closed because they chose card shows only on tapping Bank transfer.
  const releasedCheck = releasedTransfer(check, amountDue);
  const money = (minor: number) => formatMoney(minor, check?.currency ?? "THB", { locale });
  const released = releasedCheck ? <ReleasedTransferNotice check={releasedCheck} />
    : partPaid ? <Alert role="status"><AlertDescription>{t("partPaid", { received: money(partPaid.received), left: money(partPaid.left) })}</AlertDescription></Alert> : null;
  if (rails.length === 0) return <>{released}<Alert role="status" data-testid="no-online-pay"><AlertDescription>{booking("noOnlinePay")}</AlertDescription></Alert></>;
  if (rails.length === 1 && rails[0] === "card") return <>{released}{payButton(false)}<TrustRow methods={rails} /></>;
  const payByCard = options.hosted.card ? onPayByCard : undefined;
  const openCheck = check?.state === "reserved" ? check : null;
  const cardClosedCheck = check?.state === "closed" && check.closeReason === "card_chosen" && offered ? check : null;

  async function beginTransfer() {
    setRail("transfer");
    setStarting(true);
    setError(null);
    try {
      await startTransfer({ bookingId, accessToken, ...(acceptedTerms ? { acceptedTerms } : {}) });
    } catch (err) {
      if (isTermsChangedError(err) && onTermsChanged) {
        onTermsChanged();
      } else {
        setError(refusalData(err)?.code === "another_waiting" ? "anotherWaiting" : "error");
      }
    } finally {
      setStarting(false);
    }
  }

  function chooseTransfer() {
    setRail("transfer");
    if (openCheck || cardClosedCheck) return;
    void beginTransfer();
  }

  return (
    <div className="space-y-3">
      {released}
      <h2 className="text-base font-semibold">{t("methodsTitle")}</h2>
      <div className="grid gap-2">
        {rails.map(item => item === "promptpay" ? (
          <HostedPayChoice key="promptpay" bookingId={bookingId} accessToken={accessToken} locale={locale} acceptedTerms={acceptedTerms}
            selected={rail === "promptpay"} onChoose={() => setRail("promptpay")} onTermsChanged={onTermsChanged} disabled={cardBusy || starting} />
        ) : item === "card" ? (
          <Button key="card" type="button" variant={rail === "card" ? "default" : "outline"} className="h-auto justify-start whitespace-normal py-3" disabled={cardBusy} onClick={() => { setRail("card"); onPayByCard(); }}>
            <CreditCard aria-hidden /><span className="text-left"><span className="block">{t("card")}</span><span className="block text-xs font-normal opacity-80">{t("cardHint")}</span></span>
          </Button>
        ) : (
          <Button key="transfer" type="button" variant={rail === "transfer" ? "default" : "outline"} className="h-auto justify-start whitespace-normal py-3" disabled={cardBusy || starting} onClick={chooseTransfer}>
            <Landmark aria-hidden /><span className="text-left"><span className="block">{t("transfer")}</span><span className="block text-xs font-normal opacity-80">{t("transferHint")}</span></span>
          </Button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      <TrustRow methods={rails} />
      {rail === "transfer" && openCheck && (
        <TransferScreen bookingId={bookingId} accessToken={accessToken} check={openCheck} onPayByCard={payByCard} />
      )}
      {rail === "transfer" && cardClosedCheck && (
        <TransferScreen bookingId={bookingId} accessToken={accessToken} check={cardClosedCheck} onRetry={beginTransfer} onPayByCard={payByCard} />
      )}
    </div>
  );
}
