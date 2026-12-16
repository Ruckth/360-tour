// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import th from "../../messages/partners/th.json";

// --- Real portal screens; only the Convex client, the router and the on-device ID reader are replaced. ---
const backend = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  pages: new Map<string, unknown[]>(),
  paginated: [] as unknown[],
  status: "Exhausted" as string,
  queryArgs: new Map<string, unknown>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  invalidate: vi.fn(),
}));
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useQuery: (ref: unknown, args: unknown) => {
    backend.queryArgs.set(nameOf(ref), args);
    return backend.results.get(nameOf(ref));
  },
  usePaginatedQuery: (_ref: unknown, args: { filter: string }) => {
    backend.paginated.push(args);
    return { results: backend.pages.get(args.filter) ?? [], status: backend.status, loadMore: vi.fn() };
  },
  useMutation: (ref: unknown) => {
    const name = nameOf(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
    return backend.mutations.get(name);
  },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ invalidate: backend.invalidate, options: {} }),
}));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/partners",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/platform/link", () => ({
  default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children),
}));
vi.mock("@/lib/intake/capture-document", () => ({ readPhoto: vi.fn(async () => ({ photo: true })) }));
vi.mock("@/lib/intake/document-reader", () => ({
  readGuestDocument: vi.fn(async () => ({ values: { documentNumber: "1 1020 12345 67 8", legalName: "Somchai Jaidee" } })),
}));

const { IntlProvider } = await import("use-intl");
const { PortalHome } = await import("@/components/partners/PortalHome");
const { PortalCustomers } = await import("@/components/partners/PortalCustomers");
const { PortalSettings } = await import("@/components/partners/PortalSettings");
const { PortalMediaKit } = await import("@/components/partners/PortalMediaKit");
const { PortalEarnings } = await import("@/components/partners/PortalEarnings");
const { IdCardRead } = await import("@/components/partners/IdCardRead");
const { PartnerTermsText } = await import("@/components/partners/PartnerTerms");
const { COPIED_MS } = await import("@/components/partners/LinkBuilder");
const { QrCode } = await import("@/components/ui/qr-code");

const T = th.Partners;
const HOME = "marketing/portal:home";
const LINKS = "marketing/portal:links";
const TERMS = "marketing/portal:terms";
const ME = "marketing/partnerProfiles:me";
const ENSURE = "marketing/portal:ensureLink";
const SET_TAX = "marketing/partnerProfiles:setTax";
const rates = { stays: { kind: "percent", bps: 500 }, spa: { kind: "percent", bps: 1000 }, dining: { kind: "off" } };
const home = {
  name: "สมชาย", code: "SOMCHAI", canonicalPath: "/r/somchai", linkActive: true, rates, clickDays: 30, mediaKit: true, programme: true,
  stages: { onHold: 120_000, payable: 50_000, checking: 0, bookedAhead: 0, paidThisYear: 300_000 }, recent: [], newTerms: false, partial: false,
};
const link = (destination: string, language: string | null, path: string) => ({ destination, language, path, opens: 0, active: true });
const links = (...rows: ReturnType<typeof link>[]) => ({
  code: "SOMCHAI", clickDays: 30, order: ["code", "partner", "invite"], destinations: ["stays", "spa", "dining", "home"],
  languages: ["en", "th", "zh"], rates, links: rows,
});
const terms = {
  version: 2, programme: true, changed: false, rates, clickDays: 30, holdDays: 14, schedule: "monthly", payday: 5, minPayout: 50_000, minBooking: 0, basis: "net",
  methods: ["promptpay", "bank"], guestName: "masked", accepted: { version: 2, at: Date.parse("2026-12-01T03:00:00Z") },
};
/** Numbers arrive masked from the server (partnerProfiles.me). */
const me = {
  name: "สมชาย", slug: "somchai", partnerType: "driver", locale: null, terms: { acceptedVersion: 2, acceptedAt: 1 }, needs: [],
  payout: { kind: "promptpay", id: "•••-•••-5678" },
  tax: { payee: "individual", legalName: "สมชาย ใจดี", taxId: "1-1020-•••••-••-8", taxBranch: null, address: null },
};

let root: Root;
const writeText = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.results.clear();
  backend.pages.clear();
  backend.paginated = [];
  backend.status = "Exhausted";
  backend.queryArgs.clear();
  backend.mutations.clear();
  backend.invalidate.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = (node: ReactElement) =>
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  act(async () => root.render(createElement(IntlProvider, { locale: "th", messages: th, timeZone: "Asia/Bangkok", children: node })));
const $ = <E extends Element = HTMLElement>(selector: string) => document.querySelector<E>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.trim() === text);
const click = (element: HTMLElement | undefined | null) => act(async () => { expect(element).toBeTruthy(); element!.click(); });
const full = (path: string) => new URL(path, window.location.origin).href;
const bare = (path: string) => full(path).replace(/^https?:\/\//, "");
/** The modules a QR code for this value draws. */
const qrPath = (value: string) => renderToStaticMarkup(createElement(QrCode, { value, label: "x" })).match(/<path d="([^"]+)"/)?.[1];
const pathOf = (svg: Element | null) => svg?.querySelector("path")?.getAttribute("d");

describe("partner Home", () => {
  it("draws the QR for the partner's canonical link, with their code and Thai copy by default", async () => {
    backend.results.set(HOME, home);
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th")));
    await show(createElement(PortalHome));

    const pass = $('[data-testid="partner-qr-pass"]')!;
    const qr = pass.querySelector('svg[data-slot="qr-code"]');
    expect(qr?.getAttribute("aria-label")).toBe(T.home.qrLabel.replace("{link}", bare("/r/somchai")));
    expect(pathOf(qr)).toBe(qrPath(full("/r/somchai")));
    expect($('[data-testid="partner-code"]')?.textContent).toBe("SOMCHAI");
    expect($("h1")?.textContent).toBe("สวัสดี สมชาย");
    expect(pass.textContent).toContain("ค่าคอม สปา 10% · ที่พัก 5%");
    expect(pass.textContent).toContain(T.home.clickWindow.replace("{days}", "30"));
    const line = byText("a", T.home.shareLine) as HTMLAnchorElement;
    expect(line.href.startsWith("https://line.me/R/share?text=")).toBe(true);
    expect(decodeURIComponent(line.href)).toContain(full("/r/somchai"));
    expect(byText("button", T.home.saveImage)).toBeTruthy();
    expect(document.body.textContent).toContain(T.home.moneyTitle);
    expect($('a[href="/partners/media-kit"]')).toBeTruthy();
  });

  it("builds the chosen link: destination and language change the link and QR, missing ones are made", async () => {
    backend.results.set(HOME, home);
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th")));
    await show(createElement(PortalHome));
    const builder = () => $('[data-testid="partner-link-builder"]')!;
    const url = () => $('[data-testid="partner-link-url"]')?.textContent;
    expect(builder().textContent).toContain(T.links.title);
    expect(url()).toBe(bare("/r/somchai-stays-th"));
    expect(pathOf(builder().querySelector('svg[data-slot="qr-code"]'))).toBe(qrPath(full("/r/somchai-stays-th")));
    expect(backend.mutations.get(ENSURE)).not.toHaveBeenCalled();

    await click(byText('[data-testid="partner-link-builder"] button', T.links.destinations.spa));
    expect(backend.mutations.get(ENSURE)).toHaveBeenCalledWith({ destination: "spa", language: "th" });
    expect(url()).toBeUndefined();
    expect(builder().textContent).toContain(T.links.making);

    // The server made it; the live query now has it.
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th"), link("spa", "th", "/r/somchai-spa-th")));
    await show(createElement(PortalHome));
    expect(url()).toBe(bare("/r/somchai-spa-th"));
    const qr = builder().querySelector('svg[data-slot="qr-code"]');
    expect(qr?.getAttribute("aria-label")).toBe(T.links.qrLabel.replace("{link}", bare("/r/somchai-spa-th")));
    expect(pathOf(qr)).toBe(qrPath(full("/r/somchai-spa-th")));

    await click(byText('[data-testid="partner-link-builder"] button', T.links.languages.en));
    expect(backend.mutations.get(ENSURE)).toHaveBeenLastCalledWith({ destination: "spa", language: "en" });
  });

  it("copies the full link and says so, then returns to Copy", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    backend.results.set(HOME, home);
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th")));
    await show(createElement(PortalHome));
    await click(byText('[data-testid="partner-link-builder"] button', T.links.copy));
    expect(writeText).toHaveBeenCalledWith(full("/r/somchai-stays-th"));
    expect(byText('[data-testid="partner-link-builder"] button', T.links.copied)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(COPIED_MS); });
    expect(byText('[data-testid="partner-link-builder"] button', T.links.copy)).toBeTruthy();

    writeText.mockRejectedValueOnce(new Error("denied"));
    await click(byText('[data-testid="partner-link-builder"] button', T.links.copy));
    expect(builder().textContent).toContain(T.links.copyFailed);
    function builder() { return $('[data-testid="partner-link-builder"]')!; }
  });

  it("asks the server for events since the last visit and shows them without a time when dates are hidden", async () => {
    localStorage.setItem("partnerHomeSeenAt", "1765000000000");
    backend.results.set(HOME, {
      ...home, recent: [{ id: "e1", kind: "approved", service: { kind: "stay", name: "Pool Villa", nights: 2 }, amount: 12_000, at: null }],
    });
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th")));
    await show(createElement(PortalHome));
    expect(backend.queryArgs.get(HOME)).toEqual({ since: 1765000000000 });
    expect(Number(localStorage.getItem("partnerHomeSeenAt"))).toBeGreaterThan(1765000000000);
    expect(document.body.textContent).toContain(T.home.since);
    expect(document.body.textContent).toContain(T.home.events.approved);
  });

  it("shows resort checking apart from payable, approved this year, and a New terms notice", async () => {
    backend.results.set(HOME, { ...home, newTerms: true, stages: { ...home.stages, checking: 5_000 } });
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th")));
    await show(createElement(PortalHome));
    const text = document.body.textContent!;
    expect(text).toContain(T.home.checking);
    expect(text).toContain(T.home.paidThisYear);
    const notice = $('[data-testid="partner-new-terms"]')!;
    expect(notice.textContent).toContain(T.home.newTerms);
    expect(notice.querySelector("a")?.getAttribute("href")).toBe("/partners/settings");

    backend.results.set(HOME, home);
    await show(createElement(PortalHome));
    expect(document.body.textContent).not.toContain(T.home.checking);
    expect($('[data-testid="partner-new-terms"]')).toBeNull();
  });

  it("opens a paused link again: a paused link is asked for like a missing one", async () => {
    backend.results.set(HOME, home);
    backend.results.set(LINKS, links({ ...link("stays", "th", "/r/somchai-stays-th"), active: false }));
    await show(createElement(PortalHome));
    expect(backend.mutations.get(ENSURE)).toHaveBeenCalledWith({ destination: "stays", language: "th" });
    expect($('[data-testid="partner-link-builder"]')!.textContent).toContain(T.links.paused);
  });

  it("says when a link couldn't be made, and Try again asks once more", async () => {
    backend.mutations.set(ENSURE, vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null));
    backend.results.set(HOME, home);
    backend.results.set(LINKS, links(link("stays", "th", "/r/somchai-stays-th")));
    await show(createElement(PortalHome));
    await click(byText('[data-testid="partner-link-builder"] button', T.links.destinations.spa));
    const builder = $('[data-testid="partner-link-builder"]')!;
    expect(builder.querySelector('[role="alert"]')?.textContent).toBe(T.links.failed);
    expect(backend.mutations.get(ENSURE)).toHaveBeenCalledTimes(1);

    await click(byText('[data-testid="partner-link-builder"] button', T.links.retry));
    expect(backend.mutations.get(ENSURE)).toHaveBeenCalledTimes(2);
    expect(backend.mutations.get(ENSURE)).toHaveBeenLastCalledWith({ destination: "spa", language: "th" });
    expect(builder.querySelector('[role="alert"]')).toBeNull();
    expect(builder.textContent).toContain(T.links.making);
  });
});

describe("partner Customers", () => {
  const row = (id: string, stage: string, guest: string | null) => ({
    id, service: { kind: "stay", name: "Pool Villa", nights: 2 }, stage, guest, date: "2026-12-15", holdUntil: null, guestAmount: null, commission: 12_000,
  });

  it("filters by stage on the server and shows masked rows with a privacy footer", async () => {
    backend.pages.set("all", [row("a", "booked", "S***"), row("b", "paid", "P***")]);
    backend.pages.set("waiting", [row("a", "booked", "S***")]);
    backend.results.set(TERMS, terms);
    await show(createElement(PortalCustomers));

    expect(backend.paginated.at(-1)).toEqual({ filter: "all" });
    const rows = () => $$('[data-testid="partner-customer-row"]');
    expect(rows()).toHaveLength(2);
    expect(rows()[0]!.textContent).toContain("Pool Villa · 2 คืน");
    expect(rows()[0]!.textContent).toContain("S***");
    expect(rows()[0]!.textContent).toContain(T.customers.stages.bookedStay);
    expect(rows()[1]!.textContent).toContain(T.customers.stages.paid);
    expect($('[data-testid="partner-customers-footer"]')?.textContent)
      .toBe(`${T.customers.footerMasked} · ${T.customers.footerHold.replace("{days}", "14")}`);

    await click(byText("button", T.customers.filters.waiting));
    expect(backend.paginated.at(-1)).toEqual({ filter: "waiting" });
    expect(rows()).toHaveLength(1);

    await click(byText("button", T.customers.filters.payable));
    expect(rows()).toHaveLength(0);
    expect(document.body.textContent).toContain(T.customers.emptyFilter);
  });

  it("doesn't say empty while older pages may still match", async () => {
    backend.status = "CanLoadMore";
    backend.results.set(TERMS, terms);
    await show(createElement(PortalCustomers));
    await click(byText("button", T.customers.filters.paid));
    expect(document.body.textContent).not.toContain(T.customers.emptyFilter);
    expect($('[data-testid="partner-customers-more"]')?.textContent).toBe(T.customers.lookFurther);
    expect(byText("button", T.customers.loadMore)).toBeTruthy();

    backend.status = "Exhausted";
    await show(createElement(PortalCustomers));
    expect(document.body.textContent).toContain(T.customers.emptyFilter);
    expect($('[data-testid="partner-customers-more"]')).toBeNull();
  });
});

describe("partner Settings", () => {
  it("moves through the settings stack and back, offering only the payout methods the resort allows", async () => {
    backend.results.set(ME, me);
    backend.results.set(TERMS, terms);
    await show(createElement(PortalSettings));
    const heading = () => $('[data-slot="stack-panel"] h2')?.textContent;
    expect(heading()).toBe(T.settings.title);
    expect($('[data-row="payout"]')?.textContent).toContain("•••-•••-5678");
    expect($('[data-row="terms"]')?.textContent).toContain("v2");

    await click($('[data-row="payout"]'));
    expect(heading()).toBe(T.settings.payoutAccount);
    expect($('[data-row="promptpay"]')).toBeTruthy();
    expect($('[data-row="bank"]')).toBeTruthy();
    expect($('[data-row="wise"]')).toBeNull();
    await click($(`[aria-label="${T.settings.back.replace("{title}", T.settings.title)}"]`));
    expect(heading()).toBe(T.settings.title);

    await click($('[data-row="lang"]'));
    await click($('[data-row="en"]'));
    expect(backend.mutations.get("marketing/partnerProfiles:setLocale")).toHaveBeenCalledWith({ locale: "en" });
    expect(backend.invalidate).toHaveBeenCalled();
  });

  it("shows the tax ID only masked, also when read from a photo of the ID card", async () => {
    backend.results.set(ME, me);
    backend.results.set(TERMS, terms);
    await show(createElement(PortalSettings));
    expect($('[data-row="tax"]')?.textContent).toContain("1-1020-•••••-••-8");

    await click($('[data-row="tax"]'));
    expect($('[data-slot="stack-panel"] h2')?.textContent).toBe(T.settings.taxId);
    await click($('[data-row="scan"]'));
    const reader = $('[data-testid="partner-id-read"]')!;
    expect(reader.textContent).toContain(T.settings.scanPrivacy);
    const input = reader.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["card"], "card.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });

    expect($('[data-testid="partner-id-masked"]')?.textContent).toBe("1-1020-•••••-••-8");
    expect(document.body.textContent).not.toContain("1102012345678");
    await click(byText('[data-testid="partner-id-read"] button', T.shell.setup.save));
    expect(backend.mutations.get(SET_TAX)).toHaveBeenCalledWith({ payee: "individual", legalName: "สมชาย ใจดี", taxId: "1102012345678" });
  });

  it("offers the ID card photo only to individual payees, and a read never changes the payee type", async () => {
    const company = { payee: "company", legalName: "Somchai Tours Co., Ltd.", taxId: "0-1055-•••••-••-1", taxBranch: "00001", address: "Bangkok" };
    backend.results.set(ME, { ...me, tax: company });
    backend.results.set(TERMS, terms);
    await show(createElement(PortalSettings));
    await click($('[data-row="tax"]'));
    expect($('[data-row="scan"]')).toBeNull();
    expect($('[data-row="type"]')).toBeTruthy();

    // Even if a reader is opened for a company, the save keeps its type and branch.
    await show(createElement(IdCardRead, { current: company as never, onDone: vi.fn(), onType: vi.fn() }));
    const input = $('[data-testid="partner-id-read"] input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [new File(["card"], "card.jpg", { type: "image/jpeg" })], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await click(byText('[data-testid="partner-id-read"] button', T.shell.setup.save));
    expect(backend.mutations.get(SET_TAX)).toHaveBeenCalledWith({
      payee: "company", legalName: "Somchai Tours Co., Ltd.", taxId: "1102012345678", taxBranch: "00001", address: "Bangkok",
    });
  });

  it("offers Accept when the terms changed, and the terms list no rate while the programme is off", async () => {
    backend.results.set(ME, me);
    backend.results.set(TERMS, { ...terms, changed: true });
    await show(createElement(PortalSettings));
    expect($('[data-row="terms"]')?.textContent).toContain(T.settings.termsNew);

    await show(createElement(PartnerTermsText, { terms: { ...terms, programme: false } as never }));
    const text = $('[data-testid="partner-terms-text"]')!.textContent!;
    expect(text).toContain(T.settings.termsProgrammeOff);
    expect(text).not.toContain("10%");
  });
});

describe("partner Earnings", () => {
  it("shows the period's totals by category, with no day chart, when the resort hides dates", async () => {
    backend.results.set("marketing/portal:series", {
      categories: ["stays", "spa"], points: [], totals: [40_000, 3_000], dated: false, bookings: 2, earned: 43_000, clicks: 5, partial: false,
    });
    await show(createElement(PortalEarnings));
    const totals = $('[data-testid="partner-earnings-totals"]')!;
    expect(totals.textContent).toContain(T.links.destinations.stays);
    expect(totals.textContent).toContain("฿400");
    expect(totals.textContent).toContain(T.earnings.totalsOnly);
    expect($('[data-slot="metric-chart"]')).toBeNull();

    backend.results.set("marketing/portal:series", {
      categories: ["stays"], points: [{ date: "2026-12-15", parts: [40_000] }], totals: [40_000], dated: true, bookings: 1, earned: 40_000, clicks: 5, partial: false,
    });
    await show(createElement(PortalEarnings));
    expect($('[data-slot="metric-chart"]')).toBeTruthy();
    expect($('[data-testid="partner-earnings-totals"]')).toBeNull();
  });
});

describe("partner Media kit", () => {
  it("lists the picked photos, each with its own link, instead of opening popups", async () => {
    const open = vi.spyOn(window, "open");
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click");
    backend.results.set("marketing/portal:mediaKit", {
      enabled: true,
      items: ["pool", "spa", "beach"].map((name) => ({ id: name, url: `https://cdn.example/${name}.jpg`, alt: name, caption: {} })),
    });
    await show(createElement(PortalMediaKit));
    const frame = (number: number, alt: string) => $(`[aria-label="${T.mediaKit.frame.replace("{number}", String(number)).replace("{alt}", alt)}"]`);
    await click(frame(1, "pool"));
    await click(frame(3, "beach"));
    await click(byText("button", T.mediaKit.action.replace("{count}", "2")));

    expect(open).not.toHaveBeenCalled();
    expect(clicked).not.toHaveBeenCalled();
    const sheet = $('[data-testid="partner-kit-picked"]')!;
    const anchors = [...sheet.querySelectorAll<HTMLAnchorElement>("a")];
    expect(anchors.map((a) => a.href)).toEqual(["https://cdn.example/pool.jpg", "https://cdn.example/beach.jpg"]);
    expect(anchors.every((a) => a.target === "_blank" && a.rel.includes("noopener"))).toBe(true);
    expect(anchors[1]!.getAttribute("aria-label")).toBe(T.mediaKit.openPhoto.replace("{number}", "3").replace("{alt}", "beach"));
  });
});
