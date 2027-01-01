import type { ReactNode } from "react";
import type { GuestPolicy } from "convex/shared/guestPolicy";
import { useLocale, useTranslations } from "use-intl";
import { localizeHref } from "@/i18n/routing";
import { cn } from "@/lib/utils";

/**
 * The cancellation policy and the guest's agreement to it and the booking terms, shown before a
 * booking is written. The server records the version only when the guest agreed here.
 * `changedPolicy`: the hold length and times to read again after they changed (the Terms page's own
 * sentences). `noPolicyText`: shown when the saved policy is blank, instead of nothing.
 */
export function BookingTermsAgreement({ id, cancellationPolicy, checked, onChange, disabled, changedPolicy, noPolicyText, missing = false }: {
  id: string;
  cancellationPolicy: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  changedPolicy?: Pick<GuestPolicy, "newStayHoldMinutes" | "checkInLocal" | "checkOutLocal">;
  noPolicyText?: string;
  /** Marks the box: the guest wants to go on without it. */
  missing?: boolean;
}) {
  const t = useTranslations("Booking");
  const g = useTranslations("GuestPolicy");
  const locale = useLocale();
  const policyText = noPolicyText !== undefined && !cancellationPolicy.trim() ? noPolicyText : cancellationPolicy;
  // A new tab keeps the guest's details on this page.
  const link = (chunks: ReactNode) => (
    <a className="underline underline-offset-4" href={localizeHref("/terms", locale)} target="_blank" rel="noopener">{chunks}</a>
  );
  return (
    <div className="space-y-3 text-sm" data-testid="booking-terms">
      {policyText ? (
        <div>
          <h3 className="font-semibold">{t("cancellationPolicy")}</h3>
          <p className="whitespace-pre-line text-muted-foreground">{policyText}</p>
        </div>
      ) : null}
      {changedPolicy ? (
        <div data-testid="booking-terms-policy" className="space-y-1 text-muted-foreground">
          <p>{g("terms.holdMinutes", { minutes: changedPolicy.newStayHoldMinutes })}</p>
          <p>{g("terms.arrivalTimes", { checkIn: changedPolicy.checkInLocal, checkOut: changedPolicy.checkOutLocal })}</p>
        </div>
      ) : null}
      <div className={cn("flex items-start gap-3", missing && "rounded-md outline-2 outline-offset-8 outline-destructive")}>
        <input
          id={id}
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-gold"
          checked={checked}
          disabled={disabled}
          aria-invalid={missing}
          aria-describedby={missing ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <div className="space-y-1">
          <label htmlFor={id} className="leading-snug">{t.rich("agreeTerms", { link })}</label>
          {missing ? <p id={`${id}-error`} className="font-medium text-destructive">{t("agreeFirst")}</p> : null}
        </div>
      </div>
    </div>
  );
}
