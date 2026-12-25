import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { HEALTH_CONSENT_VERSION } from "convex/shared/healthConsent";
import { METRICS } from "convex/shared/healthResults";
import { locales } from "@/i18n/routing";
import { loadHealthMessages } from "@/lib/health-messages";

/** The customer's health texts live in messages/health/<locale>.json: the consent wording and the results page. */

type Messages = { [key: string]: string | Messages };
const read = (locale: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", "health", `${locale}.json`), "utf8")) as Messages;
const flatten = (value: Messages, prefix = ""): [string, string][] =>
  Object.entries(value).flatMap(([key, child]) => (typeof child === "string" ? [[`${prefix}${key}`, child]] : flatten(child, `${prefix}${key}.`)));
const catalogs = Object.fromEntries(locales.map(locale => [locale, Object.fromEntries(flatten(read(locale)))])) as Record<string, Record<string, string>>;
const english = catalogs.en;
const args = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map(match => match[1]))].sort();

describe("health messages", () => {
  it("has every key and argument in all eleven languages, translated", () => {
    expect(locales).toHaveLength(11);
    for (const locale of locales) {
      expect(Object.keys(catalogs[locale]).sort(), locale).toEqual(Object.keys(english).sort());
      for (const [key, text] of Object.entries(catalogs[locale])) {
        expect(text.trim(), `${locale} ${key}`).not.toBe("");
        expect(args(text), `${locale} ${key}`).toEqual(args(english[key]));
      }
      if (locale !== "en") expect(catalogs[locale]["HealthConsent.agree"], locale).not.toBe(english["HealthConsent.agree"]);
    }
  });

  it("formats the plural in every language, and loads each one", async () => {
    for (const locale of locales) {
      const t = createTranslator({ locale, messages: await loadHealthMessages(locale) });
      for (const months of [1, 2, 5, 12]) expect(t("HealthResults.nextCheck", { months })).toContain(String(months));
    }
  });

  it("names every number the results page can show", () => {
    for (const metric of METRICS) expect(english[`HealthResults.metric.${metric.key}`]).toBeTruthy();
  });

  it("changes the consent wording only with a new version", () => {
    // Every consent stores the version it was given under. If this fails, set a new
    // HEALTH_CONSENT_VERSION in convex/shared/healthConsent.ts and pin both here.
    const wording = JSON.stringify(locales.map(locale => read(locale).HealthConsent));
    expect([HEALTH_CONSENT_VERSION, createHash("sha256").update(wording).digest("hex").slice(0, 16)]).toEqual(["2026-12-draft-1", "f782197bba164db8"]);
  });
});
