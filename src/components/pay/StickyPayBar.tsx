import { Loader2, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale, useTranslations } from "use-intl";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { SPIN_CLASSES } from "@/components/ui/spinner";

/**
 * Mobile-first sticky pay bar (W1b-3). Fixed to the bottom on narrow viewports (390px) with
 * safe-area padding, and cleanly anchored inline on wider screens (1280px).
 */
export function StickyPayBar({
  itemCount,
  amountMinor,
  currency,
  disabled = false,
  busy = false,
  onPay,
  className,
}: {
  itemCount: number;
  amountMinor: number;
  currency: string;
  disabled?: boolean;
  busy?: boolean;
  onPay: () => void;
  className?: string;
}) {
  const t = useTranslations("GuestPay");
  const locale = useLocale();
  const formatted = formatMoney(amountMinor, currency, { locale });

  return (
    <div
      data-testid="sticky-pay-bar"
      className={cn(
        "fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-card/85 sm:static sm:mt-6 sm:rounded-2xl sm:border sm:p-4 sm:shadow-sm",
        className,
      )}
    >
      <div className="mx-auto flex max-w-xl flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-baseline justify-between gap-3 sm:block">
          <span className="text-xs text-muted-foreground">{t("itemCount", { count: itemCount })}</span>
          <p className="text-base font-semibold text-foreground tabular-nums">
            <span className="mr-1.5 text-xs font-normal text-muted-foreground">{t("total")}</span>
            {formatted}
          </p>
        </div>
        <Button
          type="button"
          size="lg"
          disabled={disabled || busy}
          aria-busy={busy}
          onClick={onPay}
          data-testid="guest-pay-submit"
          className="min-h-12 w-full sm:w-auto sm:min-w-48"
        >
          {busy ? <Loader2 className={`size-4 ${SPIN_CLASSES}`} aria-hidden="true" /> : <LockKeyhole className="size-4" aria-hidden="true" />}
          {busy ? t("starting") : t("payNow", { amount: formatted })}
        </Button>
      </div>
    </div>
  );
}
