import { useLocale, useTranslations } from "use-intl";

/** How long, in the guest's language: whole hours from two hours up, else minutes. */
function holdLength(minutes: number, locale: string) {
  const hours = minutes >= 120 && minutes % 60 === 0;
  return new Intl.NumberFormat(locale, { style: "unit", unit: hours ? "hour" : "minute", unitDisplay: "long" }).format(hours ? minutes / 60 : minutes);
}

/**
 * What follows "Continue to pay", in order: the nights held and for how long (the resort's own rule), the amount
 * due, then the confirmation. The way to pay is chosen on the next page, so nothing here depends on it.
 */
export function PaySteps({ holdMinutes, amount }: { holdMinutes: number; amount: string }) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  const steps = [t("stepHeld", { duration: holdLength(holdMinutes, locale) }), t("stepPay", { amount }), t("stepConfirmed")];
  return (
    <ol aria-label={t("nextSteps")} data-testid="booking-pay-steps" className="grid grid-cols-3 gap-2 text-center text-xs leading-snug text-muted-foreground">
      {steps.map((step, index) => (
        <li key={step} className="relative min-w-0 break-words">
          {index ? <span aria-hidden="true" className="absolute right-[calc(50%+1rem)] top-3 h-px w-[calc(100%-1.5rem)] bg-border" /> : null}
          <span aria-hidden="true" className="mx-auto mb-1 grid size-6 place-items-center rounded-full bg-gold/15 font-semibold text-gold-text tabular-nums">{index + 1}</span>
          {step}
        </li>
      ))}
    </ol>
  );
}
