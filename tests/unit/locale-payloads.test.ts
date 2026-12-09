import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { locales } from "@/i18n/routing";
import {
  getPublicMessages,
  getRouteScopedMessages,
  getSharedGuestMessages,
} from "@/lib/i18n/messages-loader";
import {
  ROUTE_SCOPED_NAMESPACES,
  SHARED_GUEST_NAMESPACES,
} from "@/lib/i18n/route-messages";
import { guestHead } from "@/start-app/guest/guest-route";
import { loadShellData, shellRequestForPath } from "@/start-app/guest/shell-data";

/**
 * Guards the public-route bundle size regression fixed by splitting locale loading out of the
 * client import graph. The baseline ae5c123 shipped a ~394 KB chunk with all 11 messages/*.json
 * in the ROOT LAYOUT initial JS because `src/lib/i18n/public-content.ts` statically imported
 * every dictionary and was pulled in by client components (hero, footer, villa detail, chat,
 * tour helpers...).
 *
 * This test statically walks every `'use client'` module and its transitive imports under src/,
 * and fails if any of them reaches a locale dictionary (`messages/*.json`) OR a module that
 * imports more than one locale dictionary. Client code must get localized strings from the intl provider
 * hooks (the active locale only) or from server-provided props instead.
 */

const SRC = resolve(__dirname, "../../src");
const ROOT = resolve(__dirname, "../..");

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) return listSourceFiles(full);
    return EXTENSIONS.some((ext) => full.endsWith(ext)) ? [full] : [];
  });
}

function readSource(file: string) {
  return readFileSync(file, "utf8");
}

function isClientModule(file: string) {
  const source = readSource(file);
  // The directive must be the first statement; tolerate a leading comment/BOM block.
  const head = source.replace(/^\uFEFF/, "").trimStart().slice(0, 400);
  return /^(["'])use client\1/.test(head);
}

/** Extract raw module specifiers from static import/export-from and dynamic import() calls. */
function extractSpecifiers(source: string): string[] {
  // `typeof import("...")` and `import type ...` are TYPE positions, erased at runtime and never
  // bundled, so strip them before scanning. This is what lets a module reference the message SHAPE
  // (`typeof import("messages/en.json")`) without shipping the dictionary.
  const runtimeSource = source
    .replace(/\btypeof\s+import\s*\(\s*["'][^"']+["']\s*\)/g, "")
    .replace(/\bimport\s+type\b[^;]*;?/g, "");

  const specifiers: string[] = [];
  const patterns = [
    /\bimport\s+[^'"]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bexport\s+[^'"]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(runtimeSource)) !== null) specifiers.push(match[1]);
  }
  return specifiers;
}

/** Resolve a specifier to an absolute file path, or a sentinel for a messages/*.json dictionary. */
function resolveSpecifier(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = join(SRC, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = resolve(dirname(fromFile), specifier);
  } else {
    // Bare package import — not part of our source graph.
    return null;
  }

  // A direct messages/*.json import.
  if (base.endsWith(".json")) {
    return existsSync(base) ? base : null;
  }

  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function isLocaleDictionary(file: string) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  return /^messages\/[^/]+\.json$/.test(rel);
}

/** All distinct locale dictionaries a single file imports directly. */
function directLocaleImports(file: string): string[] {
  const dicts = new Set<string>();
  for (const specifier of extractSpecifiers(readSource(file))) {
    const resolved = resolveSpecifier(file, specifier);
    if (resolved && isLocaleDictionary(resolved)) dicts.add(resolved);
  }
  return [...dicts];
}

/**
 * Walk the transitive import graph from a client entry file. Returns the offending chain the
 * first time a module reaches a locale dictionary (directly, or by importing a module that
 * imports more than one dictionary).
 */
function findLocaleLeak(entry: string): string[] | null {
  const visited = new Set<string>();
  const stack: { file: string; chain: string[] }[] = [{ file: entry, chain: [entry] }];

  while (stack.length) {
    const { file, chain } = stack.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);

    // A module that imports MORE THAN ONE locale dictionary is a multi-locale module: forbidden.
    const directDicts = directLocaleImports(file);
    if (directDicts.length > 1) return [...chain, ...directDicts.map((d) => relative(ROOT, d))];

    for (const specifier of extractSpecifiers(readSource(file))) {
      const resolved = resolveSpecifier(file, specifier);
      if (!resolved) continue;
      if (isLocaleDictionary(resolved)) {
        return [...chain, relative(ROOT, resolved)];
      }
      if (resolved.startsWith(SRC) && !visited.has(resolved)) {
        stack.push({ file: resolved, chain: [...chain, resolved] });
      }
    }
  }
  return null;
}

describe("client locale payloads", () => {
  const sourceFiles = listSourceFiles(SRC);
  const clientModules = sourceFiles.filter(isClientModule);

  it("has client modules to check (sanity)", () => {
    expect(clientModules.length).toBeGreaterThan(0);
  });

  it("no 'use client' module transitively imports any messages/*.json dictionary", () => {
    const leaks: string[] = [];
    for (const entry of clientModules) {
      const chain = findLocaleLeak(entry);
      if (chain) {
        leaks.push(chain.map((file) => (file.startsWith(ROOT) ? relative(ROOT, file) : file)).join("\n  → "));
      }
    }

    expect(
      leaks,
      leaks.length
        ? `Client bundles must not ship locale dictionaries. Offending import chains:\n\n${leaks.join("\n\n")}`
        : undefined,
    ).toEqual([]);
  });

  it("no source module imports more than one locale dictionary except the dedicated loader", () => {
    const allowed = resolve(SRC, "lib/i18n/messages-loader.ts");
    const offenders = sourceFiles
      .filter((file) => file !== allowed && directLocaleImports(file).length > 1)
      .map((file) => relative(ROOT, file));

    expect(
      offenders,
      offenders.length
        ? `Only src/lib/i18n/messages-loader.ts may import every locale dictionary; also: ${offenders.join(", ")}`
        : undefined,
    ).toEqual([]);
  });

  it("keeps PublicSiteShell and guest chrome out of __root.tsx static imports", () => {
    const rootSource = readSource(resolve(SRC, "start-app/routes/__root.tsx"));
    const staticImports = rootSource
      .split("\n")
      .filter((line) => /^\s*import\s+/.test(line) && !/^\s*import\s+type\s+/.test(line))
      .join("\n");

    for (const guestOnly of [
      "SiteShell",
      "SiteHeader",
      "SiteFooter",
      "GoogleReviewLink",
      "ChatContext",
      "public-content",
      "resort-config",
      "server-content",
      "messages-loader",
    ]) {
      expect(staticImports, `__root.tsx must not statically import ${guestOnly}`).not.toContain(guestOnly);
    }
    expect(rootSource).toContain('import("@/components/global/SiteShell")');
  });
});

describe("route-scoped loader message payloads", () => {
  const shellDeps = {
    getCookie: (name: string) => (name === "NEXT_LOCALE" ? "th" : undefined),
    getSharedGuestMessages,
    getResortName: () => "Auralis Cove Retreat",
    siteUrl: () => "https://resort.example",
  };

  const OMITTED_FROM_DEFAULT_GUEST_SHELL = [
    "Account",
    "AccountBookingActions",
    "AccountContacts",
    "AccountSelfService",
    "BookingDocuments",
    "Experiences",
    "Faq",
    "FindTrip",
    "GoodToKnow",
    "GuestPay",
    "Home",
    "HostedPay",
    "Pay",
    "PayTrust",
    "PosCouponScan",
    "Rooms",
    "ServiceCatalog",
    "ServicePayment",
    "Tour",
    "TourConclusions",
    "TourSnippets",
    "Trip",
  ] as const;

  it("ships zero guest messages and disables PublicSiteShell on admin, display, dev, and service-fulfillment routes", () => {
    for (const pathname of [
      "/admin",
      "/admin/checkout",
      "/admin/properties/pool-villa",
      "/admin/transfers",
      "/display",
      "/service-fulfillment",
      "/service-fulfillment/appt-1",
      "/dev/checkout-preview",
    ]) {
      const data = loadShellData(shellRequestForPath(pathname), shellDeps);
      expect(data.publicShell, pathname).toBe(false);
      expect(data.guest, pathname).toBe(false);
      expect(data.messages, pathname).toEqual({});
      expect(data.resort, pathname).toBe("");
      expect(data.site, pathname).toBe("");
    }
  });

  it("ships only shared guest namespaces (plus minimal Legal titles) on home, villa, booking, and non-secret routes", () => {
    for (const pathname of [
      "/",
      "/th",
      "/rooms/pool-villa",
      "/ja/rooms/pool-villa",
      "/booking",
      "/experiences",
      "/faq",
      "/th/faq",
      "/services",
      "/chat",
      "/privacy",
      "/terms",
      "/trip",
      "/th/trip/",
      "/account",
      "/account/bookings",
      "/sign-in",
      "/sign-up",
    ]) {
      const data = loadShellData(shellRequestForPath(pathname), shellDeps);
      expect(data.publicShell, pathname).toBe(true);
      const keys = Object.keys(data.messages).sort();
      expect(keys, pathname).toEqual([...SHARED_GUEST_NAMESPACES, "Legal"].sort());
      for (const omitted of OMITTED_FROM_DEFAULT_GUEST_SHELL) {
        expect(data.messages, `${pathname} must omit ${omitted}`).not.toHaveProperty(omitted);
      }
      // SiteFooter only needs privacy.title and terms.title, never full legal body copy.
      expect(Object.keys(data.messages.Legal ?? {}).sort()).toEqual(["privacy", "terms"]);
      expect(Object.keys(data.messages.Legal?.privacy ?? {})).toEqual(["title"]);
      expect(Object.keys(data.messages.Legal?.terms ?? {})).toEqual(["title"]);
    }
    // Auth pages honor NEXT_LOCALE cookie for PublicSiteShell copy.
    expect(loadShellData(shellRequestForPath("/sign-in"), shellDeps).locale).toBe("th");
  });

  it("scopes secret-link namespaces only to their matching secret document paths across locales", () => {
    const pay = loadShellData(shellRequestForPath("/th/booking/pay"), shellDeps);
    expect(pay.locale).toBe("th");
    expect(Object.keys(pay.messages)).toEqual(
      expect.arrayContaining([...ROUTE_SCOPED_NAMESPACES.pay]),
    );
    expect(pay.messages).not.toHaveProperty("Trip");
    expect(pay.messages).not.toHaveProperty("FindTrip");
    expect(pay.messages).not.toHaveProperty("Account");

    const success = loadShellData(shellRequestForPath("/booking/success"), shellDeps);
    expect(success.messages).toHaveProperty("HostedPay");
    expect(success.messages).not.toHaveProperty("Pay");
    expect(success.messages).not.toHaveProperty("PayTrust");
    expect(success.messages).not.toHaveProperty("Trip");

    const trip = loadShellData(shellRequestForPath("/ja/trip/secret-token-123"), shellDeps);
    expect(trip.locale).toBe("ja");
    expect(trip.messages).toHaveProperty("Trip");
    expect(trip.messages).not.toHaveProperty("Pay");
    expect(trip.messages).not.toHaveProperty("GuestPay");
    expect(trip.messages).not.toHaveProperty("FindTrip");
    expect(trip.messages).not.toHaveProperty("Account");

    const guestPay = loadShellData(shellRequestForPath("/th/pay/secret-token-123"), shellDeps);
    expect(guestPay.locale).toBe("th");
    expect(Object.keys(guestPay.messages)).toEqual(
      expect.arrayContaining([...ROUTE_SCOPED_NAMESPACES.guestPay]),
    );
    expect(guestPay.messages).not.toHaveProperty("Trip");
    expect(guestPay.messages).not.toHaveProperty("Home");
    expect(guestPay.messages).not.toHaveProperty("Account");
  });

  it("loads every route-scoped group cleanly across all 11 locales and accounts for all namespaces", () => {
    const enFull = getPublicMessages("en");
    const accounted = new Set<string>([
      ...SHARED_GUEST_NAMESPACES,
      ...Object.values(ROUTE_SCOPED_NAMESPACES).flat(),
      "BookingDocuments",
      "PosCouponScan",
    ]);
    expect(Object.keys(enFull).sort()).toEqual([...accounted].sort());

    for (const locale of locales) {
      const full = getPublicMessages(locale);
      for (const [group, namespaces] of Object.entries(ROUTE_SCOPED_NAMESPACES) as [
        keyof typeof ROUTE_SCOPED_NAMESPACES,
        readonly (keyof typeof enFull)[],
      ][]) {
        const scoped = getRouteScopedMessages(locale, group);
        expect(Object.keys(scoped).sort(), `${locale}:${group}`).toEqual([...namespaces].sort());
        for (const ns of namespaces) {
          expect(scoped[ns as keyof typeof scoped], `${locale}:${group}:${ns}`).toEqual(full[ns]);
        }
      }
      // Home and villa payloads stay substantially smaller than the full dictionary.
      const fullBytes = Buffer.byteLength(JSON.stringify(full));
      const homeBytes = Buffer.byteLength(
        JSON.stringify({ ...getSharedGuestMessages(locale), ...getRouteScopedMessages(locale, "home") }),
      );
      const roomBytes = Buffer.byteLength(
        JSON.stringify({ ...getSharedGuestMessages(locale), ...getRouteScopedMessages(locale, "room") }),
      );
      expect(homeBytes, `${locale} home payload`).toBeLessThan(fullBytes * 0.55);
      expect(roomBytes, `${locale} room payload`).toBeLessThan(fullBytes * 0.55);
    }
  });

  it("merges route-scoped loader messages in guestHead for FindTrip, Account, Services, and Trip", () => {
    const shell = loadShellData(shellRequestForPath("/th/trip"), shellDeps);
    const findTrip = getRouteScopedMessages("th", "findTrip");
    const head = guestHead(
      [
        { routeId: rootRouteId, loaderData: shell },
        { routeId: "/{-$locale}/trip/", loaderData: { messages: findTrip } },
      ],
      (messages) => ({ title: messages.FindTrip?.pageTitle, description: messages.FindTrip?.intro }),
    );
    expect(head.meta).toEqual([
      { title: findTrip.FindTrip.pageTitle },
      { name: "description", content: findTrip.FindTrip.intro },
    ]);

    const account = getRouteScopedMessages("ja", "account");
    const accountHead = guestHead(
      [
        { routeId: rootRouteId, loaderData: loadShellData(shellRequestForPath("/ja/account/wallet"), shellDeps) },
        { routeId: "/{-$locale}/account", loaderData: { messages: account } },
        { routeId: "/{-$locale}/account/wallet" },
      ],
      (messages) => ({ title: messages.Account?.walletTitle }),
    );
    expect(accountHead.meta).toEqual([{ title: account.Account.walletTitle }]);

    const faq = getRouteScopedMessages("th", "faq");
    const faqHead = guestHead(
      [
        { routeId: rootRouteId, loaderData: loadShellData(shellRequestForPath("/th/faq"), shellDeps) },
        { routeId: "/{-$locale}/faq", loaderData: { messages: faq } },
      ],
      (messages) => ({ title: messages.Faq?.pageTitle, description: messages.Faq?.metaDescription }),
    );
    expect(faqHead.meta).toEqual([
      { title: faq.Faq.pageTitle },
      { name: "description", content: faq.Faq.metaDescription },
    ]);
  });
});
