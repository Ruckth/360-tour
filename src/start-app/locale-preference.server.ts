import { defaultLocale, locales, type Locale } from "@/i18n/routing";

const TAG = /^[a-z]{1,8}(-[a-z0-9]{1,8})*$/i;

/**
 * The supported locale that best fits an Accept-Language header. Ranges are tried by weight (`q`,
 * ties in header order); each matches exactly, then without its script ("zh-Hans-CN" → "zh-CN"),
 * then by language ("th-TH" → "th"). A header that names languages none of which fit gets the
 * default locale; a missing, wildcard-only or malformed one gets undefined, so the cookie decides.
 */
export function requestLanguage(header: string | null): Locale | undefined {
  const ranges = (header ?? "").split(",").flatMap((part, index) => {
    const [tag = "", ...params] = part.split(";").map((piece) => piece.trim());
    const q = Number(params.find((param) => param.startsWith("q="))?.slice(2) ?? 1);
    return TAG.test(tag) && q > 0 ? [{ tag: tag.toLowerCase(), q, index }] : [];
  }).sort((a, b) => b.q - a.q || a.index - b.index);
  if (ranges.length === 0) return undefined;
  for (const { tag } of ranges) {
    const locale = matchLocale(tag);
    if (locale) return locale;
  }
  return defaultLocale;
}

function matchLocale(tag: string): Locale | undefined {
  const [language, ...subtags] = tag.split("-");
  const script = subtags.find((subtag) => subtag.length === 4);
  const region = subtags.find((subtag) => /^([a-z]{2}|\d{3})$/.test(subtag));
  for (const candidate of [tag, region ? `${language}-${region}` : language, language]) {
    const exact = locales.find((locale) => locale.toLowerCase() === candidate);
    if (exact) return exact;
  }
  // Traditional Chinese readers are not sent to the Simplified (zh-CN) pages.
  if (language === "zh" && (script === "hant" || (!script && ["tw", "hk", "mo"].includes(region ?? "")))) return undefined;
  return locales.find((locale) => locale.toLowerCase().split("-")[0] === language);
}
