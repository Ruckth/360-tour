// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstPage } from "@/shared/convex/first-page";
import { askedAhead } from "../support/asked-ahead";
import th from "../../messages/partners/th.json";
import en from "../../messages/partners/en.json";
import zh from "../../messages/partners/zh-CN.json";

// --- Real portal components; only the Convex client, Clerk and the router are replaced. ---
const backend = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: true },
  results: new Map<string, unknown>(),
  queried: [] as string[],
  opened: [] as [string, unknown][],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  pathname: "/partners",
  search: "",
  signOut: vi.fn(),
  user: null as null | { primaryEmailAddress?: { emailAddress: string }; primaryPhoneNumber?: { phoneNumber: string } },
}));
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
vi.mock("convex/react", () => ({
  useConvexAuth: () => backend.auth,
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = nameOf(ref);
    backend.queried.push(name);
    backend.opened.push([name, args]);
    return backend.results.get(name);
  },
  useMutation: (ref: unknown) => {
    const name = nameOf(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
    return backend.mutations.get(name);
  },
  usePaginatedQuery: (ref: unknown, args: object, { initialNumItems }: { initialNumItems: number }) => {
    backend.opened.push([nameOf(ref), firstPage(args, initialNumItems)]);
    return { results: [], status: "LoadingFirstPage", loadMore: vi.fn() };
  },
  useConvex: () => ahead.client,
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ isLoaded: true, signOut: backend.signOut }),
  useUser: () => ({ isLoaded: true, user: backend.user }),
  SignIn: (props: { forceRedirectUrl: string }) => createElement("div", { "data-testid": "clerk-sign-in", "data-redirect": props.forceRedirectUrl }),
}));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => backend.pathname,
  useSearchParams: () => new URLSearchParams(backend.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const ahead = askedAhead();
const { IntlProvider } = await import("use-intl");
const { PartnerShell } = await import("@/components/partners/PartnerShell");
const { PartnerJoin } = await import("@/components/partners/PartnerJoin");
const { partnerLocaleOf, PARTNER_LOCALE_COOKIE } = await import("@/components/partners/partner-locale");
const { loadPartnerLayoutData } = await import("@/start-app/partners/partner-layout.server");
const { documentLang } = await import("@/start-app/request-locale");

const T = th.Partners;
const AVAILABLE = "auth/partners:available";
const STATUS = "auth/partners:status";
const ME = "marketing/partnerProfiles:me";
const PREVIEW = "auth/partners:invitePreview";
const CLAIM = "auth/partners:claim";
const me = (over: Record<string, unknown> = {}) => ({
  name: "Somchai Driver", slug: "somchai", partnerType: "driver", locale: null,
  terms: { acceptedVersion: 0, acceptedAt: 1 }, payout: null, tax: null, needs: [], ...over,
});

let root: Root;
const onLocaleChange = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.auth = { isLoading: false, isAuthenticated: true };
  backend.results.clear();
  backend.queried = [];
  backend.opened = [];
  ahead.asked.length = 0;
  localStorage.clear();
  backend.mutations.clear();
  backend.pathname = "/partners";
  backend.search = "";
  backend.signOut.mockReset();
  backend.user = { primaryEmailAddress: { emailAddress: "owner@resort.example" } };
  onLocaleChange.mockReset();
  backend.results.set(AVAILABLE, true);
  sessionStorage.clear();
  document.cookie = `${PARTNER_LOCALE_COOKIE}=; max-age=0; path=/`;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const show = (node: ReactElement, messages: object = th, locale = "th") =>
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  act(async () => root.render(createElement(IntlProvider, { locale, messages, timeZone: "Asia/Bangkok", children: node })));
const shell = (children: ReactElement = createElement("p", { "data-testid": "page" }, "page"), locale: "th" | "en" | "zh" = "th") =>
  // eslint-disable-next-line react/no-children-prop -- the shell's props type requires children.
  createElement(PartnerShell, { locale, onLocaleChange, children });
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.trim() === text);
const click = (element: HTMLElement | undefined | null) => act(async () => { element!.click(); });
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const refusal = (reason: string) => new ConvexError({ code: "refused", message: "Refused", reason });

describe("partner portal gate", () => {
  it("shows a plain Not available page while the switch is off, with no sign-in or partner reads", async () => {
    backend.results.set(AVAILABLE, false);
    backend.auth = { isLoading: false, isAuthenticated: false };
    await show(shell());
    expect($("h1")?.textContent).toBe(T.shell.unavailableTitle);
    expect($('[data-testid="clerk-sign-in"]')).toBeNull();
    expect($('[data-testid="page"]')).toBeNull();
    expect(backend.queried).toEqual([AVAILABLE]);
  });

  it("asks a signed-out partner to sign in, returning to the same portal page, and reads nothing private", async () => {
    backend.auth = { isLoading: false, isAuthenticated: false };
    backend.pathname = "/partners/earnings";
    backend.search = "month=2026-12";
    await show(shell());
    expect($("h1")?.textContent).toBe(T.shell.signInTitle);
    expect($('[data-testid="clerk-sign-in"]')?.dataset.redirect).toBe("/partners/earnings?month=2026-12");
    expect(backend.queried).toEqual([AVAILABLE]);
  });

  it("switches language on signed-out pages with a cookie", async () => {
    backend.auth = { isLoading: false, isAuthenticated: false };
    await show(shell());
    await click(byText('[role="radio"]', "English"));
    expect(document.cookie).toContain(`${PARTNER_LOCALE_COOKIE}=en`);
    expect(onLocaleChange).toHaveBeenCalledWith("en");
  });
});

describe("one wait for the whole portal", () => {
  const PAGES = {
    "/partners": () => import("@/components/partners/PortalHome").then((page) => page.PortalHome),
    "/partners/earnings": () => import("@/components/partners/PortalEarnings").then((page) => page.PortalEarnings),
    "/partners/customers": () => import("@/components/partners/PortalCustomers").then((page) => page.PortalCustomers),
    "/partners/settings": () => import("@/components/partners/PortalSettings").then((page) => page.PortalSettings),
    "/partners/payouts": () => import("@/components/partners/PortalPayouts").then((page) => page.PortalPayouts),
    "/partners/media-kit": () => import("@/components/partners/PortalMediaKit").then((page) => page.PortalMediaKit),
  };
  for (const [path, load] of Object.entries(PAGES)) {
    it(`${path}: with the first question goes everything the page reads, word for word`, async () => {
      const Page = await load();
      backend.pathname = path;
      localStorage.setItem("partnerHomeSeenAt", "1700000000000");
      backend.results.delete(AVAILABLE);
      await show(shell(createElement(Page)));
      // Nothing has been answered yet, and nothing of the page is on screen.
      expect(backend.queried).toEqual([AVAILABLE]);
      const asked = ahead.asked.map((question) => JSON.stringify(question));

      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      backend.results.set(AVAILABLE, true);
      backend.results.set(STATUS, { state: "linked", partnerName: "Somchai Driver" });
      backend.results.set(ME, me());
      backend.opened = [];
      await show(shell(createElement(Page)));
      const read = new Set(backend.opened.map((question) => JSON.stringify(question)));
      read.delete(JSON.stringify([AVAILABLE, {}]));
      // The link list is under the page's own answer, which this test never gives.
      const inside = path === "/partners" ? [JSON.stringify(["marketing/portal:links", {}])] : [];
      expect(asked.sort()).toEqual([...read, ...inside].sort());
    });
  }

  it("asks nothing private before the sign-in, or while the portal is off", async () => {
    backend.auth = { isLoading: true, isAuthenticated: false };
    await show(shell());
    backend.auth = { isLoading: false, isAuthenticated: false };
    await show(shell());
    backend.auth = { isLoading: false, isAuthenticated: true };
    backend.results.set(AVAILABLE, false);
    await show(shell());
    expect(ahead.asked).toEqual([]);
  });
});

describe("linking a sign-in to a partner", () => {
  it("explains in Thai why a sign-in can't link", async () => {
    for (const reason of ["not_found", "ambiguous", "taken", "archived", "removed"] as const) {
      backend.results.set(STATUS, { state: "unlinked", reason });
      await show(shell());
      expect($('[role="status"]')?.textContent, reason).toBe(T.shell.reasons[reason]);
      expect(byText("button", T.shell.linkButton), reason).toBeUndefined();
      expect($('[data-testid="page"]')).toBeNull();
    }
  });

  it("links a matching verified contact with one tap, and shows a refusal's reason", async () => {
    backend.results.set(STATUS, { state: "unlinked", reason: "claimable", partnerName: "Somchai Driver" });
    await show(shell());
    expect($('[role="status"]')?.textContent).toBe("พบพาร์ทเนอร์ “Somchai Driver” ที่ตรงกับบัญชีนี้");
    const claim = backend.mutations.get(CLAIM)!;
    claim.mockRejectedValueOnce(refusal("taken"));
    await click(byText("button", T.shell.linkButton));
    expect(claim).toHaveBeenCalledWith({});
    expect($('[role="status"]')?.textContent).toBe(T.shell.reasons.taken);
  });

  it("asks before linking a waiting invite, naming the sign-in and the partner, and links only on Link", async () => {
    sessionStorage.setItem("partnerInvite", "tok_123");
    backend.results.set(STATUS, { state: "unlinked", reason: "not_found" });
    backend.results.set(PREVIEW, { valid: true, partnerName: "Somchai Driver" });
    await show(shell());
    expect(backend.queried).toContain(PREVIEW);
    expect($('[role="status"]')?.textContent).toBe(
      "เชื่อมบัญชีที่เข้าสู่ระบบอยู่ (owner@resort.example) กับพาร์ทเนอร์ “Somchai Driver” ไหม? ถ้าไม่ใช่บัญชีของคุณ ให้ออกจากระบบก่อน");
    const claim = backend.mutations.get(CLAIM)!;
    expect(claim).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("partnerInvite")).toBe("tok_123");
    await click(byText("button", T.shell.linkButton));
    expect(claim).toHaveBeenCalledWith({ token: "tok_123" });
    expect(claim).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("partnerInvite")).toBeNull();
  });

  it("signs out instead without spending the invite, keeping it for the right sign-in", async () => {
    sessionStorage.setItem("partnerInvite", "tok_123");
    backend.user = { primaryPhoneNumber: { phoneNumber: "+66812345678" } };
    backend.results.set(STATUS, { state: "unlinked", reason: "claimable", partnerName: "Someone Else" });
    backend.results.set(PREVIEW, { valid: true, partnerName: "Somchai Driver" });
    await show(shell());
    expect($('[role="status"]')?.textContent).toContain("(+66812345678)");
    expect($('[role="status"]')?.textContent).toContain("“Somchai Driver”");
    await click(byText("button", T.shell.signOut));
    expect(backend.signOut).toHaveBeenCalled();
    expect(backend.mutations.get(CLAIM)).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("partnerInvite")).toBe("tok_123");
  });

  it("says so when the waiting invite no longer works, drops it and claims nothing", async () => {
    sessionStorage.setItem("partnerInvite", "tok_old");
    backend.results.set(STATUS, { state: "unlinked", reason: "not_found" });
    backend.results.set(PREVIEW, { valid: false });
    await show(shell());
    expect($('[role="status"]')?.textContent).toBe(T.shell.reasons.invite_invalid);
    expect(byText("button", T.shell.linkButton)).toBeUndefined();
    expect(backend.mutations.get(CLAIM)).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("partnerInvite")).toBeNull();
  });

  it("shows why Link failed and drops the invite", async () => {
    sessionStorage.setItem("partnerInvite", "tok_123");
    backend.results.set(STATUS, { state: "unlinked", reason: "not_found" });
    backend.results.set(PREVIEW, { valid: true, partnerName: "Somchai Driver" });
    backend.mutations.set(CLAIM, vi.fn().mockRejectedValue(refusal("bound_elsewhere")));
    await show(shell());
    await click(byText("button", T.shell.linkButton));
    expect($('[role="status"]')?.textContent).toBe(T.shell.reasons.bound_elsewhere);
    expect(sessionStorage.getItem("partnerInvite")).toBeNull();
  });

  it("opens the portal for a sign-in already linked, without claiming the waiting invite", async () => {
    sessionStorage.setItem("partnerInvite", "tok_123");
    backend.results.set(STATUS, { state: "linked", partnerName: "Somchai Driver" });
    backend.results.set(ME, me());
    await show(shell());
    expect($('[data-testid="page"]')).not.toBeNull();
    expect(backend.queried).not.toContain(PREVIEW);
    expect(backend.mutations.get(CLAIM)).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("partnerInvite")).toBeNull();
  });

  it("keeps the join token in this tab and leaves for the portal with a new document", async () => {
    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, replace });
    await show(createElement(PartnerJoin, { token: "tok_join" }));
    expect(sessionStorage.getItem("partnerInvite")).toBe("tok_join");
    expect(replace).toHaveBeenCalledWith("/partners");
    expect($("h1")?.textContent).toBe(T.join.title);
  });
});

describe("signed-in partner", () => {
  beforeEach(() => backend.results.set(STATUS, { state: "linked", partnerName: "Somchai Driver" }));

  it("asks for terms, then payout, then tax, and keeps the page closed until the terms are accepted", async () => {
    backend.results.set(ME, me({ terms: { acceptedVersion: null, acceptedAt: null }, needs: ["terms", "payout", "tax"] }));
    await show(shell());
    const steps = $$('[data-testid="partner-setup"] [data-slot="row"]').map((row) => row.querySelector('[data-slot="row-action"] .font-medium')?.textContent);
    expect(steps).toEqual([T.shell.setup.terms, T.shell.setup.payout, T.shell.setup.tax]);
    expect($('[data-testid="page"]')).toBeNull();
    // The programme's terms in force, accepted by the version shown.
    backend.results.set("marketing/portal:terms", {
      version: 3, programme: true, changed: true, rates: { stays: { kind: "off" }, spa: { kind: "percent", bps: 1000 }, dining: { kind: "off" } },
      clickDays: 30, holdDays: 14, schedule: "monthly", payday: 5, minPayout: 50_000, minBooking: 0, basis: "net",
      methods: ["promptpay", "bank", "wise"], guestName: "masked", accepted: { version: null, at: null },
    });
    await show(shell());
    expect($('[data-testid="partner-terms-text"]')?.textContent).toContain("สปา 10%");
    await click(byText("button", T.terms.accept));
    expect(backend.mutations.get("marketing/partnerProfiles:acceptTerms")).toHaveBeenCalledWith({ termsVersion: 3 });
  });

  it("shows the page with the remaining steps once terms are accepted, and nothing when all are done", async () => {
    backend.results.set(ME, me({ needs: ["tax"], payout: { kind: "bank", bank: "004", accountNo: "···1234", accountName: "Somchai" } }));
    await show(shell());
    expect($('[data-testid="page"]')).not.toBeNull();
    expect($('[data-testid="partner-setup"]')?.textContent).toContain("KBANK ···1234");
    backend.results.set(ME, me());
    await show(shell());
    expect($('[data-testid="partner-setup"]')).toBeNull();
  });

  it("checks a payout account before saving and saves it cleaned", async () => {
    backend.results.set(ME, me({ needs: ["payout", "tax"] }));
    await show(shell());
    const id = $<HTMLInputElement>('input[name="id"]')!;
    await type(id, "12345");
    await click(byText("button", T.shell.setup.save));
    expect(document.body.textContent).toContain(T.shell.setup.invalid.id);
    expect(backend.mutations.get("marketing/partnerProfiles:setPayout")).not.toHaveBeenCalled();
    await type(id, "081-234-5678");
    await click(byText("button", T.shell.setup.save));
    expect(backend.mutations.get("marketing/partnerProfiles:setPayout")).toHaveBeenCalledWith({ method: { kind: "promptpay", id: "+66812345678" } });
  });

  it("checks the tax ID's check digit before saving", async () => {
    backend.results.set(ME, me({ needs: ["tax"], payout: { kind: "wise", email: "s•••@example.com" } }));
    await show(shell());
    await type($<HTMLInputElement>('input[name="legalName"]')!, "Somchai Jaidee");
    await type($<HTMLInputElement>('input[name="taxId"]')!, "1102012345670");
    await click(byText("button", T.shell.setup.save));
    expect(document.body.textContent).toContain(T.shell.setup.invalid.taxId);
    await type($<HTMLInputElement>('input[name="taxId"]')!, "1-1020-12345-67-8");
    await click(byText("button", T.shell.setup.save));
    expect(backend.mutations.get("marketing/partnerProfiles:setTax")).toHaveBeenCalledWith({
      payee: "individual", legalName: "Somchai Jaidee", taxId: "1-1020-12345-67-8",
    });
  });

  it("has the five sections in Thai, side and bottom, with the current one marked", async () => {
    backend.results.set(ME, me());
    backend.pathname = "/partners/customers";
    await show(shell());
    const navs = $$("nav");
    expect(navs).toHaveLength(2);
    for (const nav of navs) {
      expect(nav.getAttribute("aria-label")).toBe(T.shell.navLabel);
      const links = [...nav.querySelectorAll<HTMLAnchorElement>("a")];
      expect(links.map((link) => link.textContent)).toEqual(["QR", "ยอด", "ลูกค้า", "ตั้งค่า", "โอนเงิน"]);
      expect(links.map((link) => link.getAttribute("href"))).toEqual(["/partners", "/partners/earnings", "/partners/customers", "/partners/settings", "/partners/payouts"]);
      expect(links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent)).toEqual(["ลูกค้า"]);
    }
    expect(document.body.textContent).toContain("360 Tour พาร์ทเนอร์");
    expect(document.body.textContent).toContain("SD");
  });

  it("follows the partner's saved language", async () => {
    backend.results.set(ME, me({ locale: "zh" }));
    await show(shell());
    expect(document.cookie).toContain(`${PARTNER_LOCALE_COOKIE}=zh`);
    expect(onLocaleChange).toHaveBeenCalledWith("zh");
  });

  it("applies the saved language on first load only, so a pending save can't flip the switch back", async () => {
    backend.results.set(ME, me({ locale: "th" }));
    await show(shell());
    expect(onLocaleChange).not.toHaveBeenCalled();
    // The partner picked English; the page is English while `me` still says Thai until the save lands.
    document.cookie = `${PARTNER_LOCALE_COOKIE}=en; path=/`;
    await show(shell(undefined, "en"), en, "en");
    expect(onLocaleChange).not.toHaveBeenCalled();
    expect(document.cookie).toContain(`${PARTNER_LOCALE_COOKIE}=en`);
    backend.results.set(ME, me({ locale: "en" }));
    await show(shell(undefined, "en"), en, "en");
    expect(onLocaleChange).not.toHaveBeenCalled();
  });

});

describe("portal language and dictionaries", () => {
  it("defaults to Thai and reads the cookie on the server", async () => {
    expect(partnerLocaleOf(undefined)).toBe("th");
    expect(partnerLocaleOf("fr")).toBe("th");
    expect(partnerLocaleOf("zh")).toBe("zh");
    const none = await loadPartnerLayoutData(() => undefined);
    expect(none.locale).toBe("th");
    expect(none.lang).toBe("th");
    expect((await loadPartnerLayoutData(() => "zh")).lang).toBe("zh-CN");
    expect(none.messages.Partners.shell.title).toBe("พาร์ทเนอร์");
    const english = await loadPartnerLayoutData((name) => (name === PARTNER_LOCALE_COOKIE ? "en" : undefined));
    expect(english.messages.Partners.shell.title).toBe("Partners");
    expect((await loadPartnerLayoutData(() => "zh")).messages.Partners.shell.title).toBe("合作伙伴");
  });

  it("gives /partners pages the portal's page language and leaves guest pages on the guest locale", async () => {
    const root = { routeId: "__root__", loaderData: { locale: "en" } };
    expect(documentLang([root, { routeId: "/partners", loaderData: { locale: "th", lang: "th" } }, { routeId: "/partners/" }], "en")).toBe("th");
    expect(documentLang([root, { routeId: "/partners", loaderData: { locale: "zh", lang: "zh-CN" } }], "en")).toBe("zh-CN");
    expect(documentLang([root, { routeId: "/{-$locale}/" }], "ja")).toBe("ja");
    expect(documentLang([root], undefined)).toBe("en");
    // The root document reads it for <html lang>.
    const source = readFileSync(resolve(__dirname, "../../src/start-app/routes/__root.tsx"), "utf8");
    expect(source).toContain("documentLang(state.matches, data?.locale)");
    expect(source).toContain("<html lang={lang}");
  });

  it("keeps the same keys, ICU arguments and section order in every language", () => {
    const leaves = (value: unknown, prefix = ""): [string, string][] =>
      typeof value === "string" ? [[prefix, value]]
        : Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
    const args = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((match) => match[1]).sort();
    const base = new Map(leaves(th));
    for (const dictionary of [en, zh]) {
      const other = new Map(leaves(dictionary));
      expect([...other.keys()]).toEqual([...base.keys()]);
      for (const [key, text] of base) expect(args(other.get(key)!), key).toEqual(args(text));
    }
    for (const dictionary of [th, en, zh]) {
      expect(Object.keys(dictionary.Partners)).toEqual(["shell", "join", "payouts", "terms", "home", "links", "earnings", "customers", "settings", "mediaKit"]);
    }
  });
});
