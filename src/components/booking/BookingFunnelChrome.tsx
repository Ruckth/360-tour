import type { RefObject } from "react";
import { ArrowLeft, CreditCard } from "lucide-react";
import { useTranslations } from "use-intl";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { BookingStep } from "@/lib/booking/booking";

export function BookingDatePickerSkeleton() {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        <div className="h-12 animate-pulse rounded-lg bg-muted" />
        <div className="h-12 animate-pulse rounded-lg bg-muted" />
      </div>
      <div className="h-4 w-48 max-w-full animate-pulse rounded bg-muted" />
    </div>
  );
}

/** The booking is written but its pay page never arrived: only the saved booking and its pay link remain. */
export function SavedBooking({ href }: { href: string }) {
  const t = useTranslations("Booking");
  return (
    <div className="mx-auto max-w-6xl px-4 pb-12 pt-20 md:px-6 md:py-24">
      <div className="mb-4 md:mb-8">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold-text">{t("directBooking")}</p>
        <h1 className="mt-2 font-serif text-4xl font-semibold text-foreground md:mt-3">{t("reserveTitle")}</h1>
      </div>
      <Card data-testid="booking-saved" className="max-w-xl space-y-4 p-5 md:p-7">
        <p role="status" data-testid="booking-pay-link-status" className="text-base text-foreground">{t("payLinkReady")}</p>
        {/* A plain anchor loads the pay page as a full document, not through the client router that stalled. */}
        <a href={href} data-testid="booking-pay-link" className={cn(buttonVariants(), "min-h-11 w-full whitespace-normal sm:w-auto")}>
          <CreditCard className="h-4 w-4" />
          {t("continueToPay")}
        </a>
      </Card>
    </div>
  );
}

export function BookingActionBar({
  actionsRef,
  villaMissing,
  error,
  priceNotice,
  nights,
  dueNow,
  isRange,
  formatMoney,
  step,
  submitting,
  checking,
  canContinue,
  onPrevious,
  onNext,
  onSubmit,
}: {
  actionsRef: RefObject<HTMLDivElement | null>;
  villaMissing: boolean;
  error: string;
  priceNotice: { code: string; text: string } | null;
  nights: number;
  dueNow: number;
  isRange: boolean;
  formatMoney: (amount: number) => string;
  step: BookingStep;
  submitting: boolean;
  /** The code, the dates or the terms are still being read. Otherwise Pay can be pressed, and says what is missing. */
  checking: boolean;
  canContinue: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onSubmit: () => void;
}) {
  const t = useTranslations("Booking");
  const couponT = useTranslations("Coupon");
  return (
    <div
      ref={actionsRef}
      tabIndex={-1}
      data-testid="booking-actions"
      // One sticky action bar at every size: Pay/Continue stays in the same thumb-reachable place.
      className="sticky bottom-0 z-30 -mx-4 mt-5 rounded-b-xl border-t border-border bg-card px-4 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] pt-3 md:-mx-7 md:mt-8 md:px-7 md:pb-7"
    >
      {villaMissing ? (
        <Alert variant="destructive" data-testid="booking-villa-missing" className="mb-3 text-foreground">
          <AlertDescription>{t("villaNoLongerAvailable")}</AlertDescription>
        </Alert>
      ) : null}
      {error || priceNotice ? (
        // Beside the action it concerns, so a refused stay or a raised price never hides down the page.
        // Foreground text keeps AA contrast on the tint; a long message scrolls inside a capped box.
        <Alert
          variant={error ? "destructive" : "warning"}
          data-testid="booking-actions-error"
          className="mb-3 max-h-[min(7rem,30vh)] space-y-2 overflow-y-auto text-foreground"
        >
          {error ? <AlertDescription>{error}</AlertDescription> : null}
          {priceNotice ? (
            <div data-testid="booking-price-notice">
              <AlertTitle className="leading-snug">{couponT("ranOutTitle", { code: priceNotice.code })}</AlertTitle>
              <AlertDescription>{priceNotice.text}</AlertDescription>
            </div>
          ) : null}
        </Alert>
      ) : null}
      {nights > 0 && !villaMissing ? (
        // The total already includes discounts, so no undiscounted nightly rate sits beside it.
        <div data-testid="booking-actions-total" className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground md:text-sm">
          <span>{t("nightsSelected", { count: nights })}</span>
          <span className="font-semibold tabular-nums text-foreground">
            {isRange ? t("stayDeposit", { amount: formatMoney(dueNow) }) : `${t("total")} ${formatMoney(dueNow)}`}
          </span>
        </div>
      ) : null}
      <div className="flex justify-between gap-2 md:gap-3">
        {step === "select" ? null : (
          <Button variant="outline" onClick={onPrevious} disabled={submitting} className="min-h-11 max-w-full whitespace-normal">
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
            {t("back")}
          </Button>
        )}
        {step === "info" ? (
          <Button data-booking-continue onClick={onSubmit} disabled={submitting || checking} className="min-h-11 min-w-0 flex-1 whitespace-normal md:ml-auto md:flex-none">
            <CreditCard className="h-4 w-4" />
            {submitting || checking
              ? t("checking")
              : priceNotice
                // After a price rise, Pay names the new total so it is seen before paying.
                ? `${t("continueToPay")} · ${formatMoney(dueNow)}`
                : t("continueToPay")}
          </Button>
        ) : (
          <Button data-booking-continue onClick={onNext} disabled={!canContinue} className="min-h-11 min-w-0 flex-1 whitespace-normal md:ml-auto md:flex-none">
            {t("continue")}
          </Button>
        )}
      </div>
    </div>
  );
}
