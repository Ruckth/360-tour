import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultLocale, locales, localizeHref, stripLocalePrefix } from "@/i18n/routing";
import {
  getLocalizedPricingByPropertyId,
  getLocalizedProperties,
  getLocalizedResort,
  getLocalizedRooms,
  getLocalizedTourConclusion,
  getLocalizedTourSnippets,
} from "@/lib/i18n/server-content";
import { properties } from "@/lib/data/properties";

type Messages = Record<string, unknown>;

function flattenKeys(value: Messages, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return child && typeof child === "object" && !Array.isArray(child)
      ? flattenKeys(child as Messages, path)
      : [path];
  });
}

function readMessages(locale: string) {
  return JSON.parse(readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Messages;
}

// ICU argument names. Plural/select branches may differ by language (Thai has only `other`, Russian adds
// `few`/`many`), so only the arguments a message reads must match English. Unbalanced braces throw.
function placeholders(value: string) {
  const names = new Set<string>();
  let at = 0;
  const message = (nested: boolean) => {
    while (at < value.length) {
      const char = value[at];
      if (char === "}") {
        if (!nested) throw new Error(`Unbalanced "}" in ${JSON.stringify(value)}`);
        return;
      }
      at += 1;
      if (char === "{") argument();
    }
    if (nested) throw new Error(`Unclosed "{" in ${JSON.stringify(value)}`);
  };
  const argument = () => {
    const head = /^\s*([^\s,{}]+)\s*(?:,\s*(\w+)\s*)?/.exec(value.slice(at));
    if (!head) throw new Error(`Empty argument in ${JSON.stringify(value)}`);
    names.add(head[1]!);
    at += head[0].length;
    if (["plural", "select", "selectordinal"].includes(head[2] ?? "")) {
      at += /^,\s*/.exec(value.slice(at))?.[0].length ?? 0;
      for (let branch; (branch = /^\s*(?:offset:\d+\s+)?(=?[\w-]+)\s*\{/.exec(value.slice(at))); ) {
        at += branch[0].length;
        message(true);
        at += 1;
      }
    } else if (head[2]) {
      at += /^,[^}]*/.exec(value.slice(at))?.[0].length ?? 0;
    }
    at += /^\s*/.exec(value.slice(at))![0].length;
    if (value[at] !== "}") throw new Error(`Malformed argument in ${JSON.stringify(value)}`);
    at += 1;
  };
  message(false);
  return [...names].sort();
}

// Valid local spellings that happen to match English.
const sameSpellingByLocale: Record<string, readonly string[]> = {
  de: ["Nav.services", "A11y.themeSystem", "Account.sections.wallet", "Account.tabs.wallet", "Account.walletTitle", "Account.state", "Pay.bank"],
  es: ["Account.referenceShort", "Account.total", "GuestPay.subtotal"],
  fr: ["Nav.services", "Account.tabs.points", "Account.points", "Account.pointsBalance", "Account.total"],
  it: ["Tour.emailLabel", "Account.tabs.overview", "Account.email", "Trip.checkInLabel", "Trip.checkOutLabel"],
};

function isAllowedSameAsEnglish(key: string, locale: string) {
  if (sameSpellingByLocale[locale]?.includes(key)) return true;
  return [
    /^Booking\.(fullNameExample|emailExample|phoneExample|details|email|total)$/,
    /^Chat\.(name|email|whatsapp|line|whatsappPlaceholder)$/,
    /^Nav\.(villas|contact)$/,
    /^SEO\.(rootOgTitle|villaFallback)$/,
    /^Resort\.location$/,
    /^Resort\.amenities\.(spaWellness|yogaMeditation)$/,
    /^Properties\..*\.amenities\.wifi$/,
    /^Properties\.penthouse\.amenities\.kitchenette$/,
    /^Rooms\.gs-lounge\.name$/,
    /^Rooms\.gs-dining\.hotspots\.gs-dining-to-lounge$/,
    /^Tour\.leadEmailPlaceholder$/,
    /^BookingDocuments\.(email|total)$/,
    /^ServicePayment\.(stripe|promptpay)$/, // Payment provider and network brands.
    /^ServiceCatalog\.minutes$/, // "min" is the same unit abbreviation in several languages.
    /^Trip\.(stayDates|email|whatsapp|line|methods\.promptpay)$/, // A date range of placeholders, and channel and payment brands.
    /^GuestPay\.(whatsapp|line|email|total|promptpayTitle|qrBadge)$/, // Channel, payment and shared-spelling labels across locales.
  ].some((pattern) => pattern.test(key));
}

describe("i18n routing helpers", () => {
  it("keeps English unprefixed and prefixes translated routes", () => {
    expect(localizeHref("/", defaultLocale)).toBe("/");
    expect(localizeHref("/booking", "en")).toBe("/booking");
    expect(localizeHref("/booking", "th")).toBe("/th/booking");
    expect(localizeHref("/rooms/garden-suite?tour=1", "ja")).toBe("/ja/rooms/garden-suite?tour=1");
    expect(localizeHref("/#villas", "zh-CN")).toBe("/zh-CN#villas");
    expect(localizeHref("/th/booking?unit=garden-suite", "en")).toBe("/booking?unit=garden-suite");
  });

  it("strips supported locale prefixes and leaves external links unchanged", () => {
    expect(stripLocalePrefix("/th/booking")).toBe("/booking");
    expect(stripLocalePrefix("/zh-CN/rooms/pool-villa")).toBe("/rooms/pool-villa");
    expect(stripLocalePrefix("/ar/booking")).toBe("/ar/booking");
    expect(localizeHref("/booking", "bad-locale")).toBe("/booking");
    expect(localizeHref("https://example.com", "ja")).toBe("https://example.com");
    expect(localizeHref("mailto:stay@example.com", "ja")).toBe("mailto:stay@example.com");
    expect(localizeHref("tel:+6677000000", "ja")).toBe("tel:+6677000000");
  });
});

describe("message files", () => {
  it("has complete message keys for every supported locale", () => {
    const englishKeys = flattenKeys(readMessages("en")).sort();

    for (const locale of locales) {
      const keys = flattenKeys(readMessages(locale)).sort();
      expect(keys, locale).toEqual(englishKeys);
    }
  });

  it("keeps placeholders aligned across locales", () => {
    const english = readMessages("en");
    const englishKeys = flattenKeys(english);
    const englishFlat = Object.fromEntries(englishKeys.map((key) => [key, key.split(".").reduce<unknown>((value, part) => (value as Messages)[part], english)]));

    for (const locale of locales) {
      const messages = readMessages(locale);
      for (const key of englishKeys) {
        const value = key.split(".").reduce<unknown>((current, part) => (current as Messages)[part], messages);
        expect(placeholders(String(value)), `${locale}:${key}`).toEqual(placeholders(String(englishFlat[key])));
      }
    }
  });

  it("flags accidental English holdovers in public translated catalogs", () => {
    const english = readMessages("en");
    const englishKeys = flattenKeys(english);
    const englishFlat = Object.fromEntries(englishKeys.map((key) => [key, key.split(".").reduce<unknown>((value, part) => (value as Messages)[part], english)]));

    for (const locale of locales.filter((item) => item !== "en")) {
      const messages = readMessages(locale);
      const unexpected = englishKeys.filter((key) => {
        const value = key.split(".").reduce<unknown>((current, part) => (current as Messages)[part], messages);
        return String(value) === String(englishFlat[key]) && !isAllowedSameAsEnglish(key, locale);
      });

      expect(unexpected, locale).toEqual([]);
    }
  });
});

describe("localized public content overlays", () => {
  it("preserves property identifiers, names, prices, and media while localizing display copy", () => {
    const englishPool = properties.find((property) => property.id === "pool-villa");
    const thaiPool = getLocalizedProperties("th").find((property) => property.id === "pool-villa");

    expect(thaiPool?.id).toBe(englishPool?.id);
    expect(thaiPool?.name).toBe(englishPool?.name);
    expect(thaiPool?.pricePerNight).toBe(englishPool?.pricePerNight);
    expect(thaiPool?.images).toEqual(englishPool?.images);
    expect(thaiPool?.tagline).not.toBe(englishPool?.tagline);
    expect(thaiPool?.amenities).toContain("สระส่วนตัว");
  });

  it("localizes resort, room, pricing, tour snippet, and tour content", () => {
    expect(getLocalizedResort("de").tagline).toBe("Wo der Ozean auf Ruhe trifft");
    expect(getLocalizedRooms("ja").find((room) => room.id === "pv-living")?.name).toBe("リビングエリア");
    // The pickup perk carries its condition (W11): free only from the minimum stay.
    expect(getLocalizedPricingByPropertyId("pool-villa", "ko")?.directBenefits[0]?.benefit).toBe("직접 예약 3박 이상 숙박 시 도착 공항 픽업 무료");

    // The 360 tour snippets stay; the sample reviews are retired (W9).
    const germanSnippets = getLocalizedTourSnippets("pool-villa", "de");
    expect(germanSnippets.map((snippet) => snippet.id)).toEqual(["pv-ts1", "pv-ts2"]);
    expect(germanSnippets[0]?.quote).not.toBe("The infinity pool at sunrise is absolutely magical!");
    expect(getLocalizedTourSnippets("missing", "de")).toEqual([]);

    const thaiConclusion = getLocalizedTourConclusion("garden-suite", "th");
    expect(thaiConclusion?.headline).toBe("สถานที่พักผ่อนของคุณรออยู่");
    expect(thaiConclusion?.highlights[0]).toContain("ระเบียง");
  });
});
