import { intlLocaleOf, PARTNER_LOCALE_COOKIE, partnerLocaleOf, type PartnerLocale } from "@/components/partners/partner-locale";

/**
 * The partner portal's dictionary (messages/partners/<locale>.json), read on the server
 * for the /partners layout like the admin's commerce dictionary, so it never enters a JavaScript chunk.
 */
const PARTNER_MESSAGES = {
  th: () => import("../../../messages/partners/th.json"),
  en: () => import("../../../messages/partners/en.json"),
  zh: () => import("../../../messages/partners/zh-CN.json"),
} satisfies Record<PartnerLocale, () => Promise<unknown>>;

type PartnerMessages = Awaited<ReturnType<(typeof PARTNER_MESSAGES)["th"]>>["default"];

export async function loadPartnerLayoutData(getCookie: (name: string) => string | undefined) {
  const locale = partnerLocaleOf(getCookie(PARTNER_LOCALE_COOKIE));
  const { default: messages } = await PARTNER_MESSAGES[locale]();
  // `lang` is the page language too: the root layout puts it on <html> for every /partners page.
  return { locale, lang: intlLocaleOf(locale), messages: messages as PartnerMessages };
}
