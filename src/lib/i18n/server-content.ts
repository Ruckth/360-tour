import {
  getPublicMessages,
  getRouteScopedMessages,
  getSharedGuestMessages,
  normalizePublicLocale,
} from "@/lib/i18n/messages-loader";
import {
  getLocalizedProperties as getLocalizedPropertiesPure,
  getLocalizedResort as getLocalizedResortPure,
  getLocalizedRooms as getLocalizedRoomsPure,
  getLocalizedTourConclusion as getLocalizedTourConclusionPure,
  localizePropertyLike as localizePropertyLikePure,
  type LocalizableProperty,
} from "@/lib/i18n/public-content";
import { getLocalizedPricingByPropertyId as getLocalizedPricingByPropertyIdPure } from "@/lib/i18n/direct-benefits";

export {
  getPublicMessages,
  getRouteScopedMessages,
  getSharedGuestMessages,
};

/**
 * Locale-string localization API for SERVER code (layout, pages, generateMetadata,
 * PDF documents, the server-side villa catalog) and unit tests. Each wrapper loads
 * the active locale's dictionary with `getPublicMessages` and forwards to the pure
 * helper. The all-locale import graph lives in `messages-loader.ts` and never
 * reaches a client bundle.
 */
export function getLocalizedResort(locale?: string) {
  return getLocalizedResortPure(getPublicMessages(locale));
}

export function localizePropertyLike<T extends LocalizableProperty>(property: T, locale?: string): T {
  return localizePropertyLikePure(property, getPublicMessages(locale), normalizePublicLocale(locale));
}

export function getLocalizedProperties(locale?: string) {
  return getLocalizedPropertiesPure(getPublicMessages(locale), normalizePublicLocale(locale));
}

export function getLocalizedRooms(locale?: string) {
  return getLocalizedRoomsPure(getPublicMessages(locale));
}

export function getLocalizedPricingByPropertyId(propertyId: string, locale?: string) {
  return getLocalizedPricingByPropertyIdPure(propertyId, getPublicMessages(locale));
}

export function getLocalizedTourConclusion(propertyId: string, locale?: string) {
  return getLocalizedTourConclusionPure(propertyId, getPublicMessages(locale));
}
