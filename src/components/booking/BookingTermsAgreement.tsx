"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "@/platform/intl";
import { localizeHref } from "@/i18n/routing";

/**
 * The cancellation policy and the guest's agreement to it and the booking terms, shown before a
 * booking is written. The server records the version only when the guest agreed here.
 */
export function BookingTermsAgreement({ id, cancellationPolicy, checked, onChange, disabled }: {
  id: string;
  cancellationPolicy: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  // A new tab keeps the guest's details on this page.
  const link = (chunks: ReactNode) => (
    <a className="underline underline-offset-4" href={localizeHref("/terms", locale)} target="_blank" rel="noopener">{chunks}</a>
  );
  return (
    <div className="space-y-3 text-sm" data-testid="booking-terms">
      {cancellationPolicy ? (
        <div>
          <h3 className="font-semibold">{t("cancellationPolicy")}</h3>
          <p className="whitespace-pre-line text-muted-foreground">{cancellationPolicy}</p>
        </div>
      ) : null}
      <div className="flex items-start gap-3">
        <input
          id={id}
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-gold"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <label htmlFor={id} className="leading-snug">{t.rich("agreeTerms", { link })}</label>
      </div>
    </div>
  );
}
