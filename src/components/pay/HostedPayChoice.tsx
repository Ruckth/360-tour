"use client";

import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { QrCode } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/platform/intl";

type Problem = "processing" | "unavailable" | "error";

/** Whether the server refused because the booking terms or stay range changed since the page loaded. */
export function isTermsChangedError(error: unknown): boolean {
  const code = error instanceof ConvexError ? (error.data as { code?: string } | undefined)?.code : undefined;
  return code === "terms_changed" || code === "stay_range_changed";
}

/** Which message a refused Thai QR start shows. Showing or leaving Stripe's page never marks anything paid. */
export function hostedPayProblem(error: unknown): Problem {
  const code = error instanceof ConvexError ? (error.data as { code?: string } | undefined)?.code : undefined;
  return code === "checkout_processing" || code === "transfer_waiting" ? "processing" : code === "promptpay_unavailable" ? "unavailable" : "error";
}

/**
 * W1a-2: Thai QR (PromptPay) on Stripe's own page, for a stay (mounted through StayPayMethods by
 * WIRE-1). Shown only when the server offers it; the server checks the switch, the account's proof,
 * the amount and our date hold again before it opens a session. The guest scans on Stripe's page and
 * the stay confirms from Stripe's signed message, even if they close the browser.
 */
export function HostedPayChoice({ bookingId, accessToken, locale, acceptedTerms, selected, onChoose, onTermsChanged, disabled }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  locale: string;
  acceptedTerms?: { version: string; locale: string };
  selected?: boolean;
  onChoose?: () => void;
  onTermsChanged?: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations("HostedPay");
  const createCheckout = useAction(api.bookings.payments.stripe.createCheckout);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  async function open() {
    onChoose?.();
    setOpening(true);
    setProblem(null);
    try {
      const { url } = await createCheckout({ bookingId, accessToken, method: "promptpay", locale, ...(acceptedTerms ? { acceptedTerms } : {}) });
      window.location.assign(url);
    } catch (error) {
      if (isTermsChangedError(error) && onTermsChanged) {
        onTermsChanged();
      } else {
        setProblem(hostedPayProblem(error));
      }
      setOpening(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant={selected ? "default" : "outline"} className="h-auto w-full justify-start py-3" disabled={disabled || opening} onClick={open} aria-busy={opening}>
        <QrCode aria-hidden />
        <span className="text-left">
          <span className="block">{opening ? t("opening") : t("promptpay")}</span>
          <span className="block text-xs font-normal opacity-80">{t("promptpayHint")}</span>
        </span>
      </Button>
      {/* Read before paying: the tap above leaves for Stripe's page. */}
      <p className="text-xs text-muted-foreground">{t("refundNote")}</p>
      {problem && <p role="alert" className="text-sm text-destructive">{t(problem)}</p>}
    </div>
  );
}
