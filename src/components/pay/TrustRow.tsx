import { CreditCard, Landmark, LockKeyhole, QrCode } from "lucide-react";
import { useTranslations } from "@/platform/intl";
import type { GuestPayMethod } from "@/lib/marketing/guest-events";
import { cn } from "@/lib/utils";

/** The guest ways to pay: the one list in contract A (guest-events.ts). */
export type TrustRowMethod = GuestPayMethod;

const METHODS = [
  { method: "transfer", Icon: Landmark },
  { method: "promptpay", Icon: QrCode },
  { method: "card", Icon: CreditCard },
] as const;

/**
 * "Secure payment" and the ways to pay, for the spot next to a Pay button. Pass only the methods
 * the server reports as switched on and ready; with none it renders nothing. The card line shows
 * only when card is offered: card details are entered on the payment provider's page.
 */
export function TrustRow({ methods, className }: { methods: readonly TrustRowMethod[]; className?: string }) {
  const t = useTranslations("PayTrust");
  const shown = METHODS.filter(({ method }) => methods.includes(method));
  if (!shown.length) return null;
  return (
    <div data-testid="pay-trust-row" className={cn("space-y-1.5 text-xs text-muted-foreground", className)}>
      <p className="flex items-center gap-1.5 font-semibold text-foreground">
        <LockKeyhole className="size-3.5 shrink-0" aria-hidden="true" />
        {t("secure")}
      </p>
      <ul aria-label={t("waysToPay")} className="flex flex-wrap gap-x-3 gap-y-1">
        {shown.map(({ method, Icon }) => (
          <li key={method} className="inline-flex items-center gap-1">
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            {t(method)}
          </li>
        ))}
      </ul>
      {methods.includes("card") ? <p>{t("cardNote")}</p> : null}
    </div>
  );
}
