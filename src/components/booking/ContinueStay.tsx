import { ArrowRight, X } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { forgetLastStay, type LastStay } from "@/lib/booking/last-stay";
import { formatDateRange } from "@/shared/format/dates";

/** One quiet line on a return: the villa and dates from last time. The home page has its own, over its picture. */
export function ContinueStay({ stay, villa, onContinue }: {
  stay: LastStay;
  villa: string;
  onContinue: () => void;
}) {
  const t = useTranslations("Booking");
  const a11y = useTranslations("A11y");
  const locale = useLocale();
  return (
    <div data-testid="continue-stay" className="flex items-center justify-between gap-2">
      <button type="button" onClick={onContinue} className="flex min-h-11 min-w-0 items-center gap-1.5 text-left text-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-current">
        <span className="min-w-0">{t("continueStay", { villa, dates: formatDateRange(stay.checkIn, stay.checkOut, { locale }) })}</span>
        <ArrowRight aria-hidden className="size-4 shrink-0 rtl:rotate-180" />
      </button>
      <button type="button" onClick={forgetLastStay} aria-label={a11y("close")}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}
