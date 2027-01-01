// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { CONSENT_WORDING, WITHDRAWAL_WORDING } from "../../convex/shared/customerConsent";
import type { Consent } from "@/components/account/account-types";
import { resortTodayIso } from "convex/shared/time";
import { keepNextVilla, readNextVilla } from "@/lib/booking/next-villa";
import { askedAhead } from "../support/asked-ahead";
import { chooseOption } from "../support/select-field";

// --- Real component tree; only the Convex client, Clerk and the router are replaced. ---
const backend = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: true },
  results: new Map<string, unknown>(),
  queried: [] as { name: string; args: unknown }[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  search: "",
  pathname: "/account",
  replace: vi.fn(),
  signOut: vi.fn(),
}));
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
const answer = (name: string, args: unknown) => {
  backend.queried.push({ name, args });
  const value = backend.results.get(name);
  if (value instanceof Error) throw value;
  return typeof value === "function" ? (value as (args: unknown) => unknown)(args) : value;
};
const ahead = askedAhead();
const client = { ...ahead.client, query: async (ref: unknown, args: unknown) => answer(nameOf(ref), args) };
vi.mock("convex/react", () => ({
  useConvexAuth: () => backend.auth,
  useConvex: () => client,
  useQuery: (ref: unknown, args: unknown) => answer(nameOf(ref), args),
  useQueries: (requests: Record<string, { query: unknown; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, answer(nameOf(request.query), request.args)])),
  useMutation: (ref: unknown) => {
    const name = nameOf(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue({}));
    return backend.mutations.get(name);
  },
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ isLoaded: true, signOut: backend.signOut }),
  useClerk: () => ({ openUserProfile: vi.fn() }),
  SignIn: (props: { forceRedirectUrl: string }) => createElement("div", { "data-testid": "clerk-sign-in", "data-redirect": props.forceRedirectUrl }),
}));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => backend.pathname,
  useSearchParams: () => new URLSearchParams(backend.search),
  useRouter: () => ({ push: vi.fn(), replace: backend.replace, prefetch: vi.fn() }),
}));

const { IntlProvider } = await import("use-intl");
const { AccountShell } = await import("@/components/account/AccountShell");
const { AccountOverview, VillaAccount } = await import("@/components/account/AccountOverview");
const { AccountPoints } = await import("@/components/account/AccountPoints");
const { AccountWallet } = await import("@/components/account/AccountWallet");
const { AccountBookingDetail } = await import("@/components/account/AccountBookings");
const { ConsentChannels, NameForm, OccasionsForm } = await import("@/components/account/AccountSettings");
const { PassCard } = await import("@/components/account/PassCard");
const { GuestEnrollment, StayPreferencesSection, YourDataSection } = await import("@/components/account/GuestSelfService");
const S = en.AccountSelfService;

const A = en.Account;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.auth = { isLoading: false, isAuthenticated: true };
  backend.results.clear();
  backend.queried = [];
  ahead.asked.length = 0;
  backend.mutations.clear();
  backend.search = "";
  backend.pathname = "/account";
  backend.replace.mockReset();
  backend.signOut.mockReset();
  backend.results.set("pos/guestAccount:account", { status: "linked", name: "Nicha Sutham", email: "nicha@example.com", guestSince: Date.UTC(2026, 5, 12), linkedAt: 1 });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const show = (node: ReactElement, locale = "en") =>
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  act(async () => root.render(createElement(IntlProvider, { locale, messages: en, timeZone: "Asia/Bangkok", children: node })));
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.trim() === text);
const click = (element: HTMLElement | undefined | null) => act(async () => { element!.click(); });

const row = (over: Record<string, unknown> = {}) => ({
  key: "stay:1", kind: "stay", title: "Pool Villa", status: "upcoming", from: "2027-01-10", to: "2027-01-13",
  startAt: null, guests: 2, reference: "AC-2701", ...over,
});
const points = (over: Record<string, unknown> = {}) => ({
  program: "on", earnRule: { points: 1, perAmount: 10000, currency: "THB" }, balance: 1240, expiresOn: "2027-06-30",
  earned: 1400, reversed: 0, expired: 160, redeemed: 0, ...over,
});

describe("signed-out and sign-out", () => {
  it("shows Clerk sign-in that returns to the same localized account URL, and reads nothing private", async () => {
    backend.auth = { isLoading: false, isAuthenticated: false };
    backend.pathname = "/th/account/points";
    backend.search = "from=%2Frooms%2Fpool-villa";
    await show(createElement(AccountShell, null, createElement(AccountPoints)), "th");
    expect($('[data-testid="clerk-sign-in"]')?.dataset.redirect).toBe("/th/account/points?from=%2Frooms%2Fpool-villa");
    expect(backend.queried).toEqual([]);
    expect(byText("a", A.backToShop)?.getAttribute("href")).toBe("/th/rooms/pool-villa");
  });

  it("signs out and replaces the history entry with the shop page the guest came from", async () => {
    backend.search = "from=%2Fservices";
    backend.results.set("pos/guestAccount:overview", undefined);
    await show(createElement(AccountShell, null, createElement("p", null, "private")));
    sessionStorage.setItem("booking-draft:v1", "{}");
    keepNextVilla({ bookingId: "b1", property: "pool", checkIn: "2030-01-10", checkOut: "2030-01-12", contact: { guest: { name: "Guest", email: "guest@example.com", phone: { country: "TH", text: "0812345678" } } } });
    await click(byText("button", A.signOut));
    expect(backend.signOut).toHaveBeenCalledTimes(1);
    // The next guest at this browser finds no booking form filled in, nor the contact kept for a second villa.
    expect(sessionStorage.getItem("booking-draft:v1")).toBeNull();
    expect(readNextVilla()).toBeNull();
    expect(backend.replace).toHaveBeenCalledWith("/services");
  });

  it("phone tab bar marks the current section and keeps every section one tap away", async () => {
    backend.pathname = "/account/bookings/stay:1";
    await show(createElement(AccountShell, null, null));
    const nav = $$('nav[aria-label="' + A.sectionsLabel + '"]');
    expect(nav).toHaveLength(2);
    const phone = nav[1]!;
    expect([...phone.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/account", "/account/bookings", "/account/points", "/account/wallet", "/account/settings"]);
    expect(phone.querySelector('[aria-current="page"]')?.textContent).toBe(A.tabs.bookings);
  });
});

describe("account home in one wait", () => {
  it("asks for the overview, the bills and the wallet together with the account, and nothing before the sign-in", async () => {
    backend.results.delete("pos/guestAccount:account");
    await show(createElement(AccountShell, null, createElement(AccountOverview)));
    expect(new Set(backend.queried.map(({ name }) => name))).toEqual(new Set(["marketing/invites:mine", "pos/guestAccount:account"]));
    const today = resortTodayIso();
    expect(ahead.asked).toEqual([
      ["pos/guestAccount:overview", { today }], ["pos/guestAccount:bills", { today }], ["pos/guestAccount:wallet", { today }], ["marketing/invites:myFriends", {}],
    ]);
    ahead.asked.length = 0;
    backend.auth = { isLoading: false, isAuthenticated: false };
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await show(createElement(AccountShell, null, createElement(AccountOverview)));
    expect(ahead.asked).toEqual([]);
  });
});

describe("account link states", () => {
  it("offers to connect a single verified match and calls claim", async () => {
    backend.results.set("pos/guestAccount:account", { status: "unlinked", reason: "not_claimed", email: "nicha@example.com", canClaim: true });
    backend.results.set("pos/guestContacts:pending", null);
    await show(createElement(AccountOverview));
    expect($('[data-testid="account-unlinked"]')?.dataset.reason).toBe("not_claimed");
    await click(byText("button", A.claim));
    expect(backend.mutations.get("pos/guestAccount:claim")).toHaveBeenCalledWith({});
    expect(backend.queried.some((q) => q.name === "pos/guestAccount:overview")).toBe(false);
  });

  it("never offers to claim an ambiguous email", async () => {
    backend.results.set("pos/guestAccount:account", { status: "unlinked", reason: "ambiguous", email: "family@example.com", canClaim: false });
    await show(createElement(AccountOverview));
    expect(byText("button", A.claim)).toBeUndefined();
    expect(document.body.textContent).toContain(A.unlinked.ambiguous.title);
  });
});

describe("overview", () => {
  const overview = (over: Record<string, unknown> = {}) => ({
    name: "Nicha Sutham", guestSince: Date.UTC(2026, 5, 12), membership: null, membershipUnknown: false,
    bookings: { active: 2, current: null, next: row(), more: false }, points: points(), ...over,
  });

  it("puts points, their expiry and bookings first, each one tap from its detail", async () => {
    backend.results.set("pos/guestAccount:overview", overview());
    backend.results.set("pos/guestAccount:bills", { bills: [], totals: [], pendingReview: 0, more: false });
    backend.results.set("pos/guestAccount:wallet", { membership: null, items: [], partial: false });
    await show(createElement(AccountOverview));
    const pass = $('[data-testid="pass-points"]')!;
    expect(pass.getAttribute("href")).toBe("/account/points");
    expect(pass.getAttribute("aria-label")).toContain("1,240 points");
    expect(pass.getAttribute("aria-label")).toContain("Expire Jun 30, 2027");
    expect(pass.textContent).toContain("Jun 30, 2027");
    const bookings = $('[data-testid="overview-bookings"]')!;
    expect(bookings.getAttribute("href")).toBe("/account/bookings");
    expect(bookings.textContent).toContain("2");
    expect(bookings.textContent).toContain("Next Jan 10");
    expect(backend.queried.find((q) => q.name === "pos/guestAccount:overview")?.args).toEqual({ today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it("hides points when the resort has no programme and the guest holds none", async () => {
    backend.results.set("pos/guestAccount:overview", overview({ points: points({ program: "none", earnRule: null, balance: 0, expiresOn: null }) }));
    backend.results.set("pos/guestAccount:bills", { bills: [], totals: [], pendingReview: 0, more: false });
    backend.results.set("pos/guestAccount:wallet", { membership: null, items: [], partial: false });
    await show(createElement(AccountOverview));
    expect($('[data-testid="pass-points"]')).toBeNull();
  });

  it("a failed wallet read keeps the overview and offers retry instead of showing an empty wallet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    backend.results.set("pos/guestAccount:overview", overview());
    backend.results.set("pos/guestAccount:bills", { bills: [], totals: [], pendingReview: 0, more: false });
    backend.results.set("pos/guestAccount:wallet", new Error("boom"));
    await show(createElement(AccountOverview));
    expect($('[data-testid="account-overview"]')).not.toBeNull();
    expect(document.body.textContent).toContain(A.loadFailed);
    expect(document.body.textContent).not.toContain(A.walletEmpty);
  });

  it("does not claim a partially read wallet is empty", async () => {
    backend.results.set("pos/guestAccount:overview", overview());
    backend.results.set("pos/guestAccount:bills", { bills: [], totals: [], pendingReview: 0, more: false });
    backend.results.set("pos/guestAccount:wallet", { membership: null, items: [], partial: true });
    await show(createElement(AccountOverview));
    expect(document.body.textContent).toContain(A.walletPartial);
    expect(document.body.textContent).not.toContain(A.walletEmpty);
  });

  it("lists open bills per currency and never adds currencies together", async () => {
    await show(createElement(VillaAccount, { bills: {
      bills: [
        { key: "b1", title: "Bill 24117", due: 320000, currency: "THB", state: "due", updatedAt: 1 },
        { key: "b2", title: "Bill 24168", due: 12050, currency: "USD", state: "due", updatedAt: 1 },
        { key: "b3", title: "Bill 24170", due: null, currency: "THB", state: "pending_review", updatedAt: 1 },
      ],
      totals: [{ currency: "THB", due: 320000, count: 1 }, { currency: "USD", due: 12050, count: 1 }],
      pendingReview: 1, more: false,
    } }));
    expect($('[data-testid="bills-total-THB"]')?.textContent).toBe("฿3,200");
    expect($('[data-testid="bills-total-USD"]')?.textContent).toBe("$120.50");
    expect(document.body.textContent).toContain(A.amountToConfirm);
    expect(document.body.textContent).toContain(A.billsCurrencies);
  });
});

describe("points history", () => {
  const entries = [
    { key: "e1", kind: "earned", points: 320, at: 1, businessDate: "2026-12-02", label: "Stay · Pool Villa", bookingKey: "stay:9" },
    { key: "e2", kind: "expired", points: -160, at: 1, businessDate: "2026-03-01", label: "Points ended", bookingKey: null },
    { key: "e3", kind: "earned", points: 1080, at: 1, businessDate: "2025-11-20", label: "Spa · Aroma massage", bookingKey: "svc:4" },
  ];

  it("filters by kind and year, explains an empty filter and restores all history", async () => {
    backend.results.set("pos/guestAccount:points", { summary: points(), entries, next: null, isDone: true });
    await show(createElement(AccountPoints));
    expect($('[data-testid="points-balance"]')?.textContent).toBe("1,240");
    expect($('[data-testid="points-expiry"]')?.textContent).toContain("Jun 30, 2027");
    expect($$('[data-testid="points-row"]')).toHaveLength(3);
    await click(byText("button", A.pointsKind.expired));
    expect($$('[data-testid="points-row"]')).toHaveLength(1);
    expect($('[data-testid="points-count"]')?.textContent).toBe("1 entry");
    await chooseOption($('[data-testid="points-year"]')!, "2025");
    expect($('[data-testid="points-empty"]')?.textContent).toContain(A.pointsNoneFiltered);
    await click(byText("button", A.showAllHistory));
    expect($$('[data-testid="points-row"]')).toHaveLength(3);
  });

  it("opens the related booking and returns to points", async () => {
    backend.results.set("pos/guestAccount:points", { summary: points(), entries, next: null, isDone: true });
    await show(createElement(AccountPoints));
    const links = $$('[data-testid="points-row"] a').map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/account/bookings/stay%3A9?back=points", "/account/bookings/svc%3A4?back=points"]);
  });

  it("loads older pages with the previous page's cursor", async () => {
    backend.results.set("pos/guestAccount:points", (args: { paginationOpts: { cursor: string | null } }) =>
      args.paginationOpts.cursor === null
        ? { summary: points(), entries: entries.slice(0, 1), next: "c1", isDone: false }
        : { summary: points(), entries: entries.slice(1), next: null, isDone: true });
    await show(createElement(AccountPoints));
    expect($$('[data-testid="points-row"]')).toHaveLength(1);
    await click(byText("button", A.loadOlder));
    expect($$('[data-testid="points-row"]')).toHaveLength(3);
    expect(byText("button", A.loadOlder)).toBeUndefined();
    expect(backend.queried.filter((q) => q.name === "pos/guestAccount:points").at(-1)?.args).toEqual({ paginationOpts: { numItems: 25, cursor: "c1" } });
  });

  it("says points are paused rather than showing an earning rule when the programme is off", async () => {
    backend.results.set("pos/guestAccount:points", { summary: points({ program: "off", earnRule: null }), entries: [], next: null, isDone: true });
    await show(createElement(AccountPoints));
    expect(document.body.textContent).toContain(A.pointsProgramOff);
    expect($('[data-testid="points-empty"]')?.textContent).toContain(A.pointsNone);
  });
});

describe("wallet pass", () => {
  const wallet = {
    membership: { name: "Island Circle", startsOn: "2026-06-01", endsOn: "2027-05-31", discountPercent: 1000, categories: ["spa", "dining"] },
    items: [
      { key: "v1", kind: "voucher", label: "Gift voucher", branch: "Samui", balance: 200000, total: 300000, unit: "satang", currency: "THB", state: "active", expiresAt: Date.UTC(2026, 11, 15), expiringSoon: true, lastUsedAt: null },
      { key: "p1", kind: "package", label: "Spa package · 5 massages", branch: "Samui", balance: 3, total: 5, unit: "sessions", currency: null, state: "active", expiresAt: Date.UTC(2027, 2, 31), expiringSoon: false, lastUsedAt: Date.UTC(2026, 11, 2) },
      { key: "c0", kind: "credit", label: "Resort credit", branch: "Krabi", balance: 0, total: 50000, unit: "satang", currency: "THB", state: "used", expiresAt: null, expiringSoon: false, lastUsedAt: null },
    ],
    partial: true,
  };

  it("retains expired history when the wallet has no currently usable benefits", async () => {
    backend.results.set("pos/guestAccount:wallet", { membership: null, items: [wallet.items[2]], partial: false });
    await show(createElement(AccountWallet));
    expect(document.getElementById("wl-ended")?.textContent).toBe(A.usedAndExpired);
    expect(document.body.textContent).toContain("Resort credit");
    expect(byText("button", A.showAtCheckout)).toBeUndefined();
  });

  it("presents the selected benefit and the signed-in guest at checkout", async () => {
    backend.results.set("pos/guestAccount:wallet", wallet);
    await show(createElement(AccountWallet));
    await click(byText("button", A.showAtCheckout));
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.textContent).toContain("Island Circle");
    expect(sheet?.textContent).toContain("Nicha Sutham");
  });

  it("keeps the selected card through reordering and shows the replacement front after removal", async () => {
    backend.results.set("pos/guestAccount:wallet", wallet);
    await show(createElement(AccountWallet));
    await click($(`button[aria-label="${A.nextCard}"]`));
    await click($(`button[aria-label="${A.flip}"]`));
    const packageItem = { ...wallet.items[1], expiresAt: 1 };
    backend.results.set("pos/guestAccount:wallet", { ...wallet, items: [wallet.items[0], packageItem] });
    await show(createElement(AccountWallet));
    expect($('[data-testid="pass-card"]')?.getAttribute("aria-label")).toBe("Gift voucher, card 3 of 3");
    expect($('[data-testid="pass-card"]')?.getAttribute("data-flipped")).toBe("true");
    backend.results.set("pos/guestAccount:wallet", { ...wallet, items: [packageItem] });
    await show(createElement(AccountWallet));
    expect($('[data-testid="pass-card"]')?.getAttribute("aria-label")).toBe("Island Circle, card 1 of 2");
    expect($('[data-testid="pass-card"]')?.getAttribute("data-flipped")).toBe("false");
  });

  it("shows a known branch and leaves an unknown credit branch for the team to confirm", async () => {
    const credit = { ...wallet.items[2], state: "active", balance: 2800 };
    backend.results.set("pos/guestAccount:wallet", { membership: null, items: [credit], partial: false });
    await show(createElement(AccountWallet));
    expect($('[data-testid="wallet-detail"]')?.textContent).toContain("only at Krabi");
    backend.results.set("pos/guestAccount:wallet", { membership: null, items: [{ ...credit, branch: null }], partial: true });
    await show(createElement(AccountWallet));
    expect($('[data-testid="wallet-detail"]')?.textContent).toContain(A.amountToConfirm);
    expect($('[data-testid="wallet-detail"]')?.textContent).not.toContain("only at");
  });

  it("steps through cards by keyboard buttons, announces the position and lists ended items separately", async () => {
    backend.results.set("pos/guestAccount:wallet", wallet);
    await show(createElement(AccountWallet));
    expect($('[data-testid="wallet-position"]')?.textContent).toBe("1 / 3");
    expect($('[data-testid="pass-card"]')?.getAttribute("aria-label")).toBe("Island Circle, card 1 of 3");
    await click($(`button[aria-label="${A.nextCard}"]`));
    expect($('[data-testid="pass-card"]')?.getAttribute("aria-label")).toBe("Gift voucher, card 2 of 3");
    expect($('[data-testid="wallet-detail"]')?.textContent).toContain("฿2,000");
    expect(document.body.textContent).toContain("Gift voucher, card 2 of 3");
    await click($(`button[aria-label="${A.previousCard}"]`));
    await click($(`button[aria-label="${A.previousCard}"]`));
    expect($('[data-testid="wallet-detail"]')?.textContent).toContain("3 sessions");
    expect(document.body.textContent).toContain(A.walletPartial);
    expect(document.body.textContent).toContain(A.usedAndExpired);
    expect($('[aria-current="true"]')?.textContent).toContain("Spa package");
  });
});

describe("pass flip", () => {
  const labels = { flip: "Flip", unflip: "Front", showingFront: "Front shown", showingBack: "Back shown" };
  it("keeps only the visible face reachable and moves focus to the visible flip button", async () => {
    const { useState } = await import("react");
    function Stateful() {
      const [flipped, setFlipped] = useState(false);
      return createElement(PassCard, { id: "t", label: "Pass", tone: "member", flipped, onFlippedChange: setFlipped, labels,
        front: createElement("a", { href: "/account/points", "data-testid": "front-link" }, "1,240"), back: createElement("span", null, "Member no.") });
    }
    await show(createElement(Stateful));
    const front = $('[data-face="front"]')!;
    const back = $('[data-face="back"]')!;
    expect(front.hasAttribute("inert")).toBe(false);
    expect(back.hasAttribute("inert")).toBe(true);
    expect(back.getAttribute("aria-hidden")).toBe("true");
    const flip = front.querySelector("button")!;
    expect(flip.getAttribute("aria-expanded")).toBe("false");
    flip.focus();
    await click(flip);
    expect($('[data-testid="pass-card"]')?.dataset.flipped).toBe("true");
    expect($('[data-face="front"]')!.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe($('[data-face="back"] button'));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Front");
    expect(document.body.textContent).toContain("Back shown");
  });

  it("flips on a tap on the card surface but not on a tap on its link", async () => {
    const { useState } = await import("react");
    function Stateful() {
      const [flipped, setFlipped] = useState(false);
      return createElement(PassCard, { id: "t", label: "Pass", tone: "credit", flipped, onFlippedChange: setFlipped, labels,
        front: createElement("a", { href: "#", "data-testid": "front-link", onClick: (event: Event) => event.preventDefault() }, "1,240"), back: "Back" });
    }
    await show(createElement(Stateful));
    await click($('[data-testid="front-link"]'));
    expect($('[data-testid="pass-card"]')?.dataset.flipped).toBe("false");
    await click($("#t-faces"));
    expect($('[data-testid="pass-card"]')?.dataset.flipped).toBe("true");
  });
});

describe("booking detail", () => {
  it("answers 'not found' for a booking that is not this guest's, with a way back", async () => {
    backend.results.set("pos/guestAccount:booking", null);
    backend.search = "back=points";
    await show(createElement(AccountBookingDetail, { bookingKey: "stay:other" }));
    expect($('[data-testid="booking-not-found"]')).not.toBeNull();
    expect($('[data-testid="booking-back"]')?.getAttribute("href")).toBe("/account/points");
    expect($('[data-testid="booking-back"]')?.textContent).toBe(A.backTo.points);
  });

  it("shows money in the booking's currency, the agreed policy and its points", async () => {
    backend.results.set("pos/guestAccount:booking", {
      row: row({ status: "upcoming" }), nights: 3,
      money: { currency: "THB", total: 4500000, paid: 1350000, refunded: 0, owed: 3150000 },
      cancellationPolicy: "Free cancellation until 7 days before arrival.",
      points: [], services: [row({ key: "svc:1", kind: "service", title: "Aroma massage", from: "2027-01-11", to: null, startAt: Date.UTC(2027, 0, 11, 7), guests: 1 })],
      stayKey: null,
    });
    backend.results.set("pos/guestBookingActions:bookingActions", null);
    await show(createElement(AccountBookingDetail, { bookingKey: "stay:1" }));
    expect($('[data-testid="booking-owed"]')?.textContent).toBe("฿31,500");
    expect($('[data-testid="booking-policy"]')?.textContent).toBe("Free cancellation until 7 days before arrival.");
    expect(document.body.textContent).toContain(A.pointsAfterCheckout);
    expect(document.body.textContent).toContain("Aroma massage");
    expect(backend.queried.find((q) => q.name === "pos/guestAccount:booking")?.args).toEqual({ key: "stay:1" });
  });

  it("T13: says no policy was set for a saved blank policy, and 'not recorded' only when none was saved", async () => {
    const detail = (cancellationPolicy: string | null) => ({
      row: row({ status: "upcoming" }), nights: 3, money: { currency: "THB", total: 4500000, paid: 0, refunded: 0, owed: 4500000 },
      cancellationPolicy, points: [], services: [], stayKey: null,
    });
    backend.results.set("pos/guestBookingActions:bookingActions", null);
    backend.results.set("pos/guestAccount:booking", detail(""));
    await show(createElement(AccountBookingDetail, { bookingKey: "stay:1" }));
    expect(document.body.textContent).toContain(en.GuestPolicy.pay.noPolicySet);
    expect(document.body.textContent).not.toContain(A.policyNotRecorded);
    expect($('[data-testid="booking-policy"]')).toBeNull();
    backend.results.set("pos/guestAccount:booking", detail(null));
    await show(createElement(AccountBookingDetail, { bookingKey: "stay:2" }));
    expect(document.body.textContent).toContain(A.policyNotRecorded);
    expect(document.body.textContent).not.toContain(en.GuestPolicy.pay.noPolicySet);
  });
});

describe("offers consent", () => {
  const consent: Consent = {
    channels: [
      { channel: "email", label: "Email", granted: true, at: 1, byGuest: true },
      { channel: "line", label: "LINE", granted: null, at: null, byGuest: false },
    ],
    wording: CONSENT_WORDING,
    withdrawal: WITHDRAWAL_WORDING,
  };

  it("needs an explicit tick to turn a channel on and records the wording version shown", async () => {
    await show(createElement(ConsentChannels, { consent }));
    await click($(`button[aria-label="Turn on offers by LINE"]`));
    await click(byText("button", "Turn on LINE"));
    expect(document.body.textContent).toContain(A.agreeRequired);
    expect(backend.mutations.get("pos/guestAccount:setConsent")).not.toHaveBeenCalled();
    await click($<HTMLInputElement>('input[type="checkbox"]'));
    await click(byText("button", "Turn on LINE"));
    expect(backend.mutations.get("pos/guestAccount:setConsent")).toHaveBeenCalledWith({ channel: "line", granted: true, wording: CONSENT_WORDING.version });
    expect($('[role="status"]')?.textContent).toBe("Offers by LINE are on.");
  });

  it("turns a channel off in one step from the same row", async () => {
    await show(createElement(ConsentChannels, { consent }));
    await click($(`button[aria-label="Turn off offers by Email"]`));
    expect(backend.mutations.get("pos/guestAccount:setConsent")).toHaveBeenCalledWith({ channel: "email", granted: false, wording: WITHDRAWAL_WORDING.version });
  });
});

describe("profile concurrency guards", () => {
  const baseProfile = {
    name: "Nicha Sutham", email: "nicha@example.com", phone: null, birthday: null as string | null, anniversary: null as string | null,
    revision: 2, occasionsRevision: 4,
  };

  it("refuses a stale name save when the profile revision changed while editing", async () => {
    const update = vi.fn().mockResolvedValue({ revision: 4 });
    backend.mutations.set("pos/guestAccount:updateName", update);
    await show(createElement(NameForm, { profile: baseProfile }));
    await click(byText("button", A.change));
    const input = $<HTMLInputElement>('[data-testid="name-form"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Nicha Updated");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Simulate a live reactive profile edit from staff before the guest clicks Save.
    await show(createElement(NameForm, { profile: { ...baseProfile, name: "Nicha Desk Edit", revision: 3 } }));
    await click(byText("button", A.save));
    expect(update).not.toHaveBeenCalled();
    expect($('[role="alert"]')?.textContent).toBe(A.nameStale);
    expect($<HTMLInputElement>('[data-testid="name-form"] input')?.value).toBe("Nicha Desk Edit");
  });

  it("preserves untouched live occasions and refuses a stale save after a concurrent revision bump", async () => {
    const save = vi.fn().mockResolvedValue({ revision: 6 });
    backend.mutations.set("pos/guestAccount:setOccasions", save);
    await show(createElement(OccasionsForm, { profile: baseProfile }));
    await chooseOption($('[data-testid="occ-anniversary-month"]')!, "December");
    // Staff set birthday on the profile concurrently while the guest edited only anniversary.
    await show(createElement(OccasionsForm, { profile: { ...baseProfile, birthday: "05-10", occasionsRevision: 5 } }));
    await click(byText("button", A.saveOccasions));
    expect(save).not.toHaveBeenCalled();
    expect($('[role="alert"]')?.textContent).toBe(A.occasionsStale);
    // Reviewing and saving again keeps staff's birthday alongside the guest's anniversary.
    await click(byText("button", A.saveOccasions));
    expect(save).toHaveBeenCalledExactlyOnceWith({ birthday: "05-10", anniversary: "12-01", expectedRevision: 5 });
  });
});

describe("guest self-service", () => {
  it("creates a first-time guest record only after the explicit agreement, sending the server's wording version", async () => {
    backend.results.set("pos/guestEnrollment:status", { status: "eligible", email: "new@example.com", suggestedName: "New Guest", wording: "guest-enrollment-v1" });
    backend.mutations.set("pos/guestEnrollment:enroll", vi.fn().mockResolvedValue({ status: "linked", created: true }));
    await show(createElement(GuestEnrollment));
    expect($<HTMLInputElement>('[data-testid="account-enroll"] input[autocomplete="name"]')?.value).toBe("New Guest");
    await click(byText("button", S.enroll.submit));
    expect(document.body.textContent).toContain(S.agreeRequired);
    expect(backend.mutations.get("pos/guestEnrollment:enroll")).not.toHaveBeenCalled();
    await click($('[data-testid="account-enroll"] input[type="checkbox"]'));
    await click(byText("button", S.enroll.submit));
    expect(backend.mutations.get("pos/guestEnrollment:enroll")).toHaveBeenCalledWith({ name: "New Guest", agreement: "guest-enrollment-v1" });
  });

  it("offers nothing when the sign-in is not eligible to create a record", async () => {
    backend.results.set("pos/guestEnrollment:status", { status: "ineligible", reason: "previous_record" });
    await show(createElement(GuestEnrollment));
    expect($('[data-testid="account-enroll"]')).toBeNull();
  });

  it("saves stay preferences against the loaded revision and explains a concurrent edit", async () => {
    backend.results.set("pos/guestProfileOptions:mine", { dietary: "No nuts", pillow: null, occasion: null, messageLanguage: null, revision: 3, updatedAt: 1 });
    const save = vi.fn().mockRejectedValueOnce(new ConvexError({ code: "STALE" })).mockResolvedValue({ revision: 4, changed: true });
    backend.mutations.set("pos/guestProfileOptions:save", save);
    await show(createElement(StayPreferencesSection));
    await chooseOption($('[data-testid="prefs-pillow"]')!, S.prefs.pillows.firm);
    await chooseOption($('[data-testid="prefs-language"]')!, "ไทย");
    await click(byText("button", S.prefs.save));
    expect(save).toHaveBeenLastCalledWith({ dietary: "No nuts", pillow: "firm", occasion: null, messageLanguage: "th", expectedRevision: 3 });
    expect($('[role="alert"]')?.textContent).toBe(S.prefs.stale);
    await click(byText("button", S.prefs.save));
    expect($('[data-testid="preferences-form"] [role="status"]')?.textContent).toBe(S.prefs.saved);
  });

  it("downloads every page of every part, and asks for deletion only after confirming", async () => {
    const created: Blob[] = [];
    URL.createObjectURL = (blob: Blob) => { created.push(blob); return "blob:x"; };
    URL.revokeObjectURL = () => {};
    backend.results.set("pos/guestPrivacy:exportSummary", { format: "guest-account-export-v1", generatedAt: 1, profile: {}, preferences: {}, requests: [], parts: ["stays", "points"], owners: 1, complete: true });
    backend.results.set("pos/guestPrivacy:exportPage", (args: { part: string; cursor: string | null }) => ({
      part: args.part, services: [], consents: [],
      stays: args.part === "stays" ? [{ villa: args.cursor ?? "first" }] : [],
      points: args.part === "points" ? [{ label: "p" }] : [],
      next: args.part === "stays" && args.cursor === null ? { owner: 0, cursor: "second" } : null,
    }));
    backend.results.set("pos/guestPrivacy:deletionRequest", null);
    await show(createElement(YourDataSection));
    await click(byText("button", S.data.download));
    expect(document.body.textContent).toContain(S.data.downloaded);
    const file = JSON.parse(await created[0]!.text());
    expect(file.stays).toEqual([{ villa: "first" }, { villa: "second" }]);
    expect(file.points).toEqual([{ label: "p" }]);

    await click(byText("button", S.data.deleteStart));
    await click(byText("button", S.data.deleteSend));
    expect(backend.mutations.get("pos/guestPrivacy:requestDeletion")).not.toHaveBeenCalled();
    await click($('[data-testid="deletion-request"] input[type="checkbox"]'));
    await click(byText("button", S.data.deleteSend));
    expect(backend.mutations.get("pos/guestPrivacy:requestDeletion")).toHaveBeenCalledWith({ confirmation: "guest-deletion-v1" });
  });

  it("shows an open deletion request with the reply-by date instead of asking again", async () => {
    backend.results.set("pos/guestPrivacy:deletionRequest", { kind: "deletion", status: "received", requestedAt: Date.UTC(2026, 11, 4, 5), respondBy: "2027-01-03", handledAt: null });
    await show(createElement(YourDataSection));
    expect(document.body.textContent).toContain("Jan 3, 2027");
    expect(byText("button", S.data.deleteStart)).toBeUndefined();
  });
});
