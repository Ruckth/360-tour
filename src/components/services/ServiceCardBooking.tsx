import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Button, ButtonLink } from "@/components/ui/button";
import { ExpandableContent } from "@/components/ui/expandable";
import { localizeHref, type Locale } from "@/i18n/routing";
import { CHAT_RETURN_TO_PARAM } from "@/lib/chat/navigation";
import type { PublicMessages } from "@/lib/i18n/public-content";
import { durationList, formatOptionPrice, priceSpan, serviceOption, serviceOptions, type ServiceOption } from "@/lib/service-options";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import type { RangedPrice } from "convex/shared/rangedPrice";
import { DurationChoice } from "./DurationChoice";

type CardService = { slug: string; name: string; durationMin: number; price: number; rangedPrice?: RangedPrice; currency: string; options?: ServiceOption[] };

/**
 * A service card's length, price (fixed or ranged) and "Ask" link. With several lengths the card
 * stays short: it lists the lengths and the price span, and "Choose a duration" opens the length
 * chips in place, right after it in reading order (each chip shows its own price once). "Ask" works
 * either way and carries the chosen length to chat (`&duration=90`), the default one until the
 * guest picks another; once they have, the folded card names that length and its price instead.
 */
export function ServiceCardBooking({ service, locale, t, returnTo }: { service: CardService; locale: Locale; t: PublicMessages["ServiceCatalog"]; returnTo?: string }) {
  const paymentT = useTranslations("ServicePayment");
  const options = serviceOptions(service);
  const defaultDuration = serviceOption(service).durationMin;
  const [durationMin, setDurationMin] = useState(defaultDuration);
  const [choosing, setChoosing] = useState(false);
  const panelId = useId();
  const chosen = serviceOption(service, durationMin);
  const money = (amount: number) => formatMoney(amount, service.currency, { locale });
  const multiple = options.length > 1;
  const picked = chosen.durationMin !== defaultDuration;
  return (
    <>
      <p className="flex items-baseline justify-between gap-3 text-sm">
        <span>{durationList(service, t.minutes)}</span>
        {/* Open chips carry each length's own price, so the span would say them twice. An empty
            stand-in of the same size keeps the row's height and baseline, so the card doesn't jump. */}
        {multiple && choosing
          ? <span aria-hidden className="text-lg">{"\u00a0"}</span>
          : <span className="text-lg font-semibold tabular-nums">{multiple ? priceSpan(service, money) : formatOptionPrice(chosen, money)}</span>}
      </p>
      {multiple ? (
        // One flex child, so the card's gap doesn't jump as the chips open and close.
        <div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="text-sm">
              {picked && !choosing
                ? t.chosenDuration.replace("{duration}", `${chosen.durationMin} ${t.minutes}`).replace("{price}", formatOptionPrice(chosen, money))
                : t.defaultDuration.replace("{duration}", `${defaultDuration} ${t.minutes}`)}
            </p>
            <Button type="button" variant="ghost" aria-expanded={choosing} aria-controls={choosing ? panelId : undefined} onClick={() => setChoosing((open) => !open)}>
              {t.chooseDuration}
              <ChevronDown aria-hidden className={cn("size-4 transition-transform motion-reduce:transition-none", choosing && "rotate-180")} />
            </Button>
          </div>
          <ExpandableContent open={choosing} id={panelId}>
            <DurationChoice
              legend={t.chooseDuration}
              options={options}
              value={chosen.durationMin}
              onChange={setDurationMin}
              formatPrice={money}
              unit={t.minutes}
              legendClassName="sr-only"
              className="pt-2"
            />
          </ExpandableContent>
        </div>
      ) : null}
      {chosen.rangedPrice ? (
        <div className="grid gap-1 rounded-lg border border-border/70 bg-muted/40 p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground tabular-nums">
            {paymentT("reserveOffer", { deposit: money(chosen.rangedPrice.deposit), range: formatOptionPrice(chosen, money) })}
          </p>
          <p>{chosen.rangedPrice.conditions}</p>
          <p>{chosen.rangedPrice.cancellationPolicy?.trim() || paymentT("defaultCancellation")}</p>
        </div>
      ) : null}
      <ButtonLink
        href={localizeHref(
          `/chat?service=${encodeURIComponent(service.slug)}${multiple ? `&duration=${chosen.durationMin}` : ""}${returnTo ? `&${CHAT_RETURN_TO_PARAM}=${encodeURIComponent(returnTo)}` : ""}`,
          locale,
        )}
        variant="outline"
      >
        {t.ask}
      </ButtonLink>
    </>
  );
}
