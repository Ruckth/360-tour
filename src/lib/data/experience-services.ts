import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { satangToBaht } from "convex/shared/money";
import { localizeHref, type Locale } from "@/i18n/routing";
import { CHAT_RETURN_TO_PARAM } from "@/lib/chat/navigation";
import { experienceItems, type ExperienceItem } from "@/lib/data/experiences";
import {
  formatOptionPrice,
  priceFrom,
  serviceOption,
  serviceOptions,
  type ServiceOption,
} from "@/lib/service-options";
import { currencyPrefix } from "@/lib/villas";

/** Active public service shape returned by `services/publicServices.getBySlug`. */
export type ExperiencePublicService = NonNullable<
  FunctionReturnType<typeof api.services.publicServices.getBySlug>
>;

/** Live public services keyed by approved slug (`null` / omitted means unavailable or archived). */
export type ExperienceServicesMap = Partial<Record<string, ExperiencePublicService | null>>;

/** Approved non-null catalog slugs referenced by `experienceItems`, in display order. */
export const EXPERIENCE_SERVICE_SLUGS: readonly string[] = experienceItems.flatMap((item) =>
  item.serviceSlug ? [item.serviceSlug] : [],
);

export type ResolvedExperienceService = {
  service: ExperiencePublicService;
  options: readonly ServiceOption[];
  defaultDurationMin: number;
};

/** Positive integer minor units only; rejects missing, zero, negative, or non-finite prices. */
function isPositiveMinor(amount: unknown): amount is number {
  return typeof amount === "number" && Number.isInteger(amount) && amount > 0;
}

/** True when a service option carries a valid positive duration and positive integer server price. */
export function isValidExperienceOption(option: ServiceOption): boolean {
  if (!Number.isInteger(option.durationMin) || option.durationMin <= 0) return false;
  if (option.rangedPrice) {
    return (
      isPositiveMinor(option.rangedPrice.minimum) &&
      isPositiveMinor(option.rangedPrice.maximum) &&
      option.rangedPrice.maximum >= option.rangedPrice.minimum
    );
  }
  return isPositiveMinor(option.price);
}

/**
 * Resolves an experience card against live public Convex services.
 * Returns `null` when the card is unmapped, its service is archived/missing, or no option has a
 * valid live server price (so callers show "Ask us" with no price and no Book action).
 */
export function resolveExperienceService(
  item: Pick<ExperienceItem, "serviceSlug">,
  servicesBySlug?: ExperienceServicesMap | null,
): ResolvedExperienceService | null {
  if (!item.serviceSlug || !servicesBySlug) return null;
  const service = servicesBySlug[item.serviceSlug];
  if (!service || service.slug !== item.serviceSlug || !service.currency?.trim()) return null;
  const options = serviceOptions(service).filter(isValidExperienceOption);
  if (options.length === 0) return null;
  const preferred = serviceOption(
    { durationMin: service.durationMin, price: service.price, rangedPrice: service.rangedPrice, options },
    service.durationMin,
  );
  const defaultDurationMin = options.some((option) => option.durationMin === preferred.durationMin)
    ? preferred.durationMin
    : options[0].durationMin;
  return { service, options, defaultDurationMin };
}

/** Formats integer minor units (satang for THB) in the guest's active locale. */
export function formatExperienceMoney(amountMinor: number, currency: string, locale: Locale): string {
  return `${currencyPrefix(currency)}${satangToBaht(amountMinor).toLocaleString(locale, {
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Headline price for an experience card: `"from ฿2,400"` when lengths/ranges span multiple prices,
 * or the single exact/ranged price when only one applies.
 */
export function experiencePriceSummary(
  resolved: ResolvedExperienceService,
  locale: Locale,
  fromTemplate: string,
): string {
  const format = (amount: number) => formatExperienceMoney(amount, resolved.service.currency, locale);
  const priced = {
    durationMin: resolved.defaultDurationMin,
    price: resolved.options[0].price,
    rangedPrice: resolved.options[0].rangedPrice,
    options: resolved.options,
  };
  return priceFrom(priced, format, (price) => fromTemplate.replace("{price}", price));
}

/** Selected length's exact price label (fixed or ranged), falling back safely to the default length. */
export function experienceOptionPrice(
  resolved: ResolvedExperienceService,
  locale: Locale,
  durationMin?: number,
): string {
  const option =
    resolved.options.find((entry) => entry.durationMin === durationMin) ??
    resolved.options.find((entry) => entry.durationMin === resolved.defaultDurationMin) ??
    resolved.options[0];
  return formatOptionPrice(option, (amount) =>
    formatExperienceMoney(amount, resolved.service.currency, locale),
  );
}

/**
 * Concierge chat link for an experience card. When resolved against an active service, carries the
 * verified slug and (for multi-length services) the selected length so W10b can preserve it too.
 * Unmapped, disabled, missing, or unpriced services open ordinary localized chat.
 */
export function experienceAskHref(
  locale: Locale,
  resolved: ResolvedExperienceService | null,
  durationMin?: number,
  returnTo?: string,
): string {
  if (!resolved) return localizeHref("/chat", locale);
  const search = new URLSearchParams();
  search.set("service", resolved.service.slug);
  if (resolved.options.length > 1) {
    const validDuration =
      resolved.options.find((option) => option.durationMin === durationMin)?.durationMin ??
      resolved.defaultDurationMin;
    search.set("duration", String(validDuration));
  }
  if (returnTo) search.set(CHAT_RETURN_TO_PARAM, returnTo);
  return localizeHref(`/chat?${search.toString()}`, locale);
}
