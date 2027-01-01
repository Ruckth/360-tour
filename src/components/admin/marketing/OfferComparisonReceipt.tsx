import { addDays } from "convex/shared/dates";
import { coveredItemKinds } from "convex/shared/guestCouponScope";
import { evaluateOffer, MAX_QUOTE_SUBTOTAL, type QuoteLine } from "convex/shared/offers";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { couponProblemTitle, directOfferApplied } from "./marketing-format";
import type { MarketingProperty, SaveCouponArgs } from "./types";

type Rules = Omit<SaveCouponArgs, "couponId" | "code" | "campaignId">;

/** A spa visit for codes that cover services. */
const SAMPLE_SERVICE = 200_000;

/** A small bill the code is meant for, priced by the rule the checkout uses. Null when no such bill can be made. */
export function buildReceiptQuote({ code, rules, properties, today }: { code: string; rules: Rules; properties: readonly MarketingProperty[]; today: string }) {
  const stays = rules.scope !== "services";
  // A products-only code has no line a quote can show.
  if (!stays && !coveredItemKinds(rules).includes("service")) return null;
  const open = properties.filter((property) => property.status === "active" && (!rules.propertySlugs?.length || rules.propertySlugs.includes(property.slug)));
  // A villa with a direct offer shows both offers side by side.
  const villa = stays ? open.find((property) => property.directDiscountPercent > 0) ?? open[0] : undefined;
  if (stays && !villa) return null;

  const bookedOn = rules.bookFrom && rules.bookFrom > today ? rules.bookFrom : today;
  const leastNights = villa && villa.pricePerNight > 0 ? Math.ceil((rules.minEligibleSubtotal ?? 0) / villa.pricePerNight) : 0;
  const nights = villa ? Math.max(1, rules.minNights ?? 1, leastNights) : 0;
  if (nights > 365) return null;
  // The first nights the code allows; a window that is over stays over, and says so.
  const checkIn = rules.stayFrom && rules.stayFrom > bookedOn ? rules.stayFrom : bookedOn;
  const stay = villa ? villa.pricePerNight * nights : 0;
  const service = rules.scope === "accommodation" ? 0 : stays ? SAMPLE_SERVICE : Math.max(SAMPLE_SERVICE, rules.minEligibleSubtotal ?? 0);
  if (!Number.isSafeInteger(stay + service) || stay + service > MAX_QUOTE_SUBTOTAL) return null;

  const lines: QuoteLine[] = [
    ...(villa ? [{ id: "stay", kind: "accommodation" as const, propertySlug: villa.slug, checkIn, checkOut: addDays(checkIn, nights), nights, amount: stay }] : []),
    ...(service ? [{ id: "service", kind: "service" as const, label: "Spa", amount: service }] : []),
  ];
  const result = evaluateOffer({
    lines,
    directDiscountPercent: villa?.directDiscountPercent ?? 0,
    today: bookedOn,
    currency: villa?.currency,
    // Branches are checked at the till: a quote's lines carry none.
    coupon: { ...rules, branchIds: undefined, code, version: 1, status: "active", used: 0, discountGranted: 0 },
  });
  return { villa, nights, stay, service, currency: villa?.currency, directPercent: (villa?.directDiscountPercent ?? 0) / 100, result };
}

/** Which offer wins (92): a guest's receipt with the villa price, the direct offer and this code; the one that doesn't count is struck through. */
export function OfferComparisonReceipt({ code, rules, properties, today, unsaved = false }: { code: string; rules: Rules; properties: readonly MarketingProperty[]; today: string; unsaved?: boolean }) {
  const name = code || "This code";
  const quote = buildReceiptQuote({ code: name, rules, properties, today });
  if (!quote) return null;
  const { result, villa, nights, currency } = quote;
  const money = (amount: number) => formatMoney(amount, currency);
  const offer = (label: string, amount: number, wins: boolean, note?: string, mono = false) => (
    <div className={cn("flex flex-wrap items-baseline justify-between gap-x-3", !wins && "text-muted-foreground")}>
      <dt className="min-w-0 [overflow-wrap:anywhere]">
        <span className={cn(mono && "font-mono font-semibold", wins && "font-medium text-foreground")}>{label}</span>
        {wins ? <span className="ms-2 inline-flex items-baseline gap-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300"><Check aria-hidden className="size-3.5 self-center" />Used</span> : null}
        {note ? <span className="block text-xs">{note}</span> : null}
      </dt>
      <dd className="ms-auto tabular-nums">
        {amount > 0 ? wins ? `−${money(amount)}` : <><span className="sr-only">Not used: </span><s>−{money(amount)}</s></> : "—"}
      </dd>
    </div>
  );
  const line = (label: string, amount: number) => (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <dt className="min-w-0">{label}</dt>
      <dd className="ms-auto tabular-nums">{money(amount)}</dd>
    </div>
  );
  return (
    <section data-slot="offer-comparison-receipt" aria-label="Sample guest receipt" className="grid gap-2 border-y border-dashed border-muted-foreground/60 py-3 text-sm">
      <p className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">What a guest would pay</span>
        {unsaved ? "Preview · not saved" : "Example"}
      </p>
      <dl className="grid gap-1.5">
        {villa ? line(`${villa.name} · ${nights} ${nights === 1 ? "night" : "nights"}`, quote.stay) : null}
        {quote.service ? line("Spa visit", quote.service) : null}
        {quote.directPercent > 0 ? offer(`Direct offer ${quote.directPercent}%`, result.directDiscount, directOfferApplied(result)) : null}
        {offer(name, result.couponDiscount, result.applied === "coupon",
          result.problem ? couponProblemTitle(result.problem) : result.capped ? "At its highest saving" : undefined, true)}
        <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 border-t border-border pt-2 font-semibold">
          <dt>Guest pays</dt>
          <dd className="ms-auto tabular-nums">{money(result.total)}</dd>
        </div>
      </dl>
    </section>
  );
}
