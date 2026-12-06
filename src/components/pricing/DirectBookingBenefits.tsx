"use client";

import { Check } from "lucide-react";
import { useTranslations } from "@/platform/intl";
import { getLocalizedDirectBenefits } from "@/lib/i18n/direct-benefits";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import { useGuestFacts } from "@/lib/booking/use-guest-facts";

export function DirectBookingBenefits() {
  const t = useTranslations("Villa");
  // Late check-out, the all-in claim and the cancellation rule join once the live Settings facts load.
  const facts = useGuestFacts();
  const benefits = getLocalizedDirectBenefits(usePublicMessages(), {
    checkOutLocal: facts?.policy.checkOutLocal, allInRates: facts?.allInRates, cancellationText: facts?.policy.cancellationText,
  });

  return (
    <section className="mt-8 rounded-2xl border border-border bg-card p-5 md:p-6">
      <h2 className="text-lg font-semibold text-foreground">{t("directBenefits")}</h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {benefits.map((item) => (
          <div key={item.benefit} className="flex items-center gap-2 text-sm text-muted-foreground">
            <Check className="h-4 w-4 text-gold" />
            {item.benefit}
          </div>
        ))}
      </div>
    </section>
  );
}
