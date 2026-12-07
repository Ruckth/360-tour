"use client";

import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { CreditCard, Landmark } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/platform/intl";
import { TransferInstructions } from "./TransferInstructions";

export type PayRail = "card" | "transfer";

/** Language only changes the order of the ways to pay: Thai guests see bank transfer first. */
export function payRailOrder(locale: string): PayRail[] {
  return locale === "th" ? ["transfer", "card"] : ["card", "transfer"];
}

/**
 * W1a ways to pay a stay (mounted on the pay page by WIRE-1). Card checkout always stays; bank
 * transfer appears only while the owner's switch is on and the stay can take it. `initialRail`
 * is the rail the guest picked on the details step, so it opens in one tap.
 */
export function StayPayMethods({ bookingId, accessToken, locale, initialRail, acceptedTerms, onPayByCard, cardBusy }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  locale: string;
  initialRail?: PayRail;
  acceptedTerms?: { version: string; locale: string };
  onPayByCard: () => void;
  cardBusy?: boolean;
}) {
  const t = useTranslations("Pay");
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
  if (options === undefined) return null;

  const { offered, check } = options.transfer;
  // A sent or settled transfer is the stay's payment now; card returns only if staff release it.
  if (check && (check.state === "submitted" || check.state === "confirmed")) {
    return <TransferInstructions bookingId={bookingId} accessToken={accessToken} check={check} />;
  }
  const rails = payRailOrder(locale).filter(item => item === "card" || offered || check?.state === "reserved");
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
      <h2 className="text-base font-semibold">{t("methodsTitle")}</h2>
      <div className="grid gap-2">
        {rails.map(item => item === "card" ? (
          <Button key="card" type="button" variant={rail === "card" ? "default" : "outline"} className="h-auto justify-start py-3" disabled={cardBusy} onClick={() => { setRail("card"); onPayByCard(); }}>
            <CreditCard aria-hidden /><span className="text-left"><span className="block">{t("card")}</span><span className="block text-xs font-normal opacity-80">{t("cardHint")}</span></span>
          </Button>
        ) : (
          <Button key="transfer" type="button" variant={rail === "transfer" ? "default" : "outline"} className="h-auto justify-start py-3" disabled={starting} onClick={chooseTransfer}>
            <Landmark aria-hidden /><span className="text-left"><span className="block">{t("transfer")}</span><span className="block text-xs font-normal opacity-80">{t("transferHint")}</span></span>
          </Button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t("error")}</p>}
      {rail === "transfer" && openCheck && (
        <TransferInstructions bookingId={bookingId} accessToken={accessToken} check={openCheck} onPayByCard={onPayByCard} />
      )}
      {rail === "transfer" && check?.state === "closed" && !openCheck && offered && (
        <TransferInstructions bookingId={bookingId} accessToken={accessToken} check={check} onRetry={chooseTransfer} onPayByCard={onPayByCard} />
      )}
    </div>
  );
}
