import { ArrowRight, X } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { localizeHref } from "@/i18n/routing";
import { forgetLastStay, type LastStay } from "@/lib/booking/last-stay";
import { staySearch } from "@/lib/booking/stay-link";
import { formatDateRange } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

/** One quiet line on a return: the villa and dates from last time. `onContinue` applies them here instead of a link. */
export function ContinueStay({ stay, villa, onContinue, className }: {
  stay: LastStay;
  villa: string;
  onContinue?: () => void;
  className?: string;
}) {
  const t = useTranslations("Booking");
  const a11y = useTranslations("A11y");
  const locale = useLocale();
  const label = <>
    <span className="min-w-0">{t("continueStay", { villa, dates: formatDateRange(stay.checkIn, stay.checkOut, { locale }) })}</span>
    <ArrowRight aria-hidden className="size-4 shrink-0 rtl:rotate-180" />
  </>;
  const style = "flex min-h-11 min-w-0 items-center gap-1.5 text-left text-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-current";
  return (
    <div data-testid="continue-stay" className={cn("flex items-center justify-between gap-2", className)}>
      {onContinue
        ? <button type="button" className={style} onClick={onContinue}>{label}</button>
        : <Link className={style} href={localizeHref(`/booking?${staySearch(stay)}`, locale)}>{label}</Link>}
      <button type="button" onClick={forgetLastStay} aria-label={a11y("close")}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}
