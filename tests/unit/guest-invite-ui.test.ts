// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";

// Guest invites in the account, on the public pages and in the admin. Real component
// tree; only the Convex client, Clerk and the router are replaced.
const backend = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: true },
  results: new Map<string, unknown>(),
  queried: [] as { name: string; args: unknown }[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  search: "",
  pathname: "/account/invite",
  push: vi.fn(),
}));
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
const answer = (name: string, args: unknown) => {
  backend.queried.push({ name, args });
  const value = backend.results.get(name);
  return typeof value === "function" ? (value as (args: unknown) => unknown)(args) : value;
};
/** As Convex: `useQuery` throws a failed read; `useQueries` hands the Error back. */
const subscribed = (name: string, args: unknown) => {
  const value = answer(name, args);
  if (value instanceof Error) throw value;
  return value;
};
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useConvexAuth: () => backend.auth,
  useConvex: () => ({ query: async (ref: unknown, args: unknown) => answer(nameOf(ref), args) }),
  useQuery: (ref: unknown, args: unknown) => (args === "skip" ? undefined : subscribed(nameOf(ref), args)),
  useQueries: (requests: Record<string, { query: unknown; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, answer(nameOf(request.query), request.args)])),
  useMutation: (ref: unknown) => {
    const name = nameOf(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
    return backend.mutations.get(name);
  },
  useAction: () => vi.fn(),
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ isLoaded: true, signOut: vi.fn() }),
  useClerk: () => ({ openUserProfile: vi.fn() }),
  SignIn: () => createElement("div", { "data-testid": "clerk-sign-in" }),
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  usePathname: () => backend.pathname,
  useSearchParams: () => new URLSearchParams(backend.search),
  useRouter: () => ({ push: backend.push, replace: vi.fn(), prefetch: vi.fn() }),
}));

const { IntlProvider } = await import("use-intl");
const { AccountShell } = await import("@/components/account/AccountShell");
const { AccountInvite } = await import("@/components/account/AccountInvite");
const { AccountInviteTile } = await import("@/components/account/AccountInviteTile");
const { InviteBanner } = await import("@/components/invite/InviteBanner");
const { BookingSuccessClient } = await import("@/components/booking/BookingSuccessClient");
const { useBookingCouponState } = await import("@/components/booking/useBookingCouponState");
const { CustomerInvites } = await import("@/components/admin/customers/CustomerInvites");
const { GuestsTab } = await import("@/components/admin/marketing/affiliates/GuestsTab");
const { StaffAccessProvider } = await import("@/components/admin/staff-access");
const { getSharedGuestMessages } = await import("@/lib/i18n/messages-loader");
const { readInvite, saveInvite } = await import("@/lib/invite/landing");

const I = en.Invite;
const DAY = 86_400_000;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.auth = { isLoading: false, isAuthenticated: true };
  backend.results.clear();
  backend.queried = [];
  backend.mutations.clear();
  backend.search = "";
  backend.pathname = "/account/invite";
  backend.push.mockReset();
  window.localStorage.clear();
  backend.results.set("pos/guestAccount:account", { status: "linked", name: "Mali Srisuk", email: "mali@example.com", guestSince: Date.UTC(2026, 5, 12), linkedAt: 1 });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

// Messages the test fails on: a namespace a route doesn't load would show raw keys.
const missing: string[] = [];
const onError = (error: Error) => void missing.push(error.message);
const show = (node: ReactElement, messages: Record<string, unknown> = en) =>
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  act(async () => root.render(createElement(IntlProvider, { locale: "en", messages, onError, timeZone: "Asia/Bangkok", children: node })));
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const testId = (id: string) => $(`[data-testid="${id}"]`);
const byLabel = (label: string) => $(`[aria-label="${label}"]`);
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

const OFFERS = [
  { category: "stays", benefit: { kind: "fixed", amount: 50_000 }, minimum: { kind: "nights", nights: 2 } },
  { category: "spa", benefit: { kind: "percent", bps: 1500 }, minimum: { kind: "none" } },
];
const mine = (over: Record<string, unknown> = {}) => ({
  enabled: true, eligible: true, code: "MALI42", path: "/i/MALI42", opens: 3, offers: OFFERS, firstName: "Mali",
  terms: {
    who: "stayed", tier: "gold", reward: { kind: "fixed", amount: 50_000 }, bookWithinDays: 14, newGuestStrict: true,
    releaseDays: 7, validMonths: 12, usableAt: ["spa", "dining"], capPerYear: 10, milestones: [{ friends: 3, bonus: 100_000 }],
  },
  share: {
    channels: ["line", "whatsapp", "messenger", "copy", "qr"],
    message: { en: "{name} invited you to {resort}: {offer}.", th: "{name} ชวนคุณมา {resort}: {offer}", zh: "{name} 邀请您来 {resort}：{offer}" },
  },
  ...over,
});
const friend = (over: Record<string, unknown>) => ({
  id: `credit-${String(over.initial)}`, initial: "N", kind: "stay", step: "booked", bookedAt: Date.UTC(2026, 10, 1), reward: 50_000, rewardState: "waiting", ...over,
});
const friends = (rows: unknown[], over: Record<string, unknown> = {}) => ({
  friends: rows, more: false, rewarded: 1, rewardsThisYear: 1, capPerYear: 10, milestones: [{ friends: 3, bonus: 100_000, reached: false }],
  credit: { given: 50_000, waiting: 50_000, used: 0, latestAt: Date.UTC(2026, 10, 20), validMonths: 12, usableAt: ["spa", "dining"] },
  ...over,
});

describe("Invite friends tab", () => {
  it("is in the account menu only while guest invites are on", async () => {
    backend.pathname = "/account";
    backend.results.set("marketing/invites:mine", { enabled: false });
    await show(createElement(AccountShell, null, null));
    const hrefs = () => $$(`nav[aria-label="${en.Account.sectionsLabel}"] a`).map((a) => a.getAttribute("href"));
    expect(hrefs()).not.toContain("/account/invite");

    backend.results.set("marketing/invites:mine", mine());
    await show(createElement(AccountShell, null, null));
    expect(hrefs().filter((href) => href === "/account/invite")).toHaveLength(2);
    const phone = $$(`nav[aria-label="${en.Account.sectionsLabel}"]`)[1]!;
    expect([...phone.querySelectorAll("a")].map((a) => a.textContent)).toContain(en.Account.tabs.invite);
    expect(phone.querySelector(".grid-cols-6")).not.toBeNull();

    // A failed read hides the tab; the account around it still works.
    backend.results.set("marketing/invites:mine", new Error("Server error"));
    await show(createElement(AccountShell, null, createElement("p", { "data-testid": "section" }, "Overview")));
    expect(hrefs()).not.toContain("/account/invite");
    expect(hrefs()).toContain("/account/wallet");
    expect(testId("section")?.textContent).toBe("Overview");
  });

  it("explains why a guest can’t invite yet, by the programme’s rule", async () => {
    backend.results.set("marketing/invites:myFriends", friends([], { credit: { given: 0, waiting: 0, used: 0, latestAt: null, validMonths: 12, usableAt: [] } }));
    for (const [reason, copy] of [
      ["no_completed_stay", I.closedStay], ["not_member", I.closedMember], ["below_tier", "Inviting friends opens at Gold."], ["paused", I.closedPaused],
    ] as const) {
      backend.results.set("marketing/invites:mine", mine({ eligible: false, reason, code: undefined, path: undefined }));
      await show(createElement(AccountInvite));
      expect(testId("invite-closed")?.textContent).toContain(copy);
      expect(testId("pass-card")).toBeNull();
      expect(testId("invite-link")).toBeNull();
    }
    backend.results.set("marketing/invites:mine", { enabled: false });
    await show(createElement(AccountInvite));
    expect(document.body.textContent).toContain(I.closedOff);
  });

  it("puts the programme’s rules on the back of the card", async () => {
    backend.results.set("marketing/invites:mine", mine());
    backend.results.set("marketing/invites:myFriends", friends([]));
    await show(createElement(AccountInvite));
    expect(testId("invite-headline")?.textContent).toBe("Give ฿500, get ฿500");
    await click(byLabel(I.flip));
    expect(testId("pass-card")?.dataset.flipped).toBe("true");
    const rules = [...testId("invite-rules")!.querySelectorAll("li")].map((li) => li.textContent);
    expect(rules).toEqual([
      "Friends new to the resort get ฿500 off a first stay of 2+ nights and 15% off a first spa visit.",
      "They book within 14 days of opening your link.",
      "7 days after they stay, ฿500 resort credit lands in your Wallet. Up to 10 rewards a year.",
    ]);

    // The looser new-guest rule and a percentage reward read from the settings too.
    backend.results.set("marketing/invites:mine", mine({
      terms: { ...mine().terms, newGuestStrict: false, reward: { kind: "percent", bps: 1000 }, bookWithinDays: 1, capPerYear: 1 },
    }));
    await show(createElement(AccountInvite));
    expect([...testId("invite-rules")!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Friends booking with us for the first time get ฿500 off a first stay of 2+ nights and 15% off a first spa visit.",
      "They book within 1 day of opening your link.",
      "7 days after they stay, 10% of their first spend as resort credit lands in your Wallet. Up to 1 reward a year.",
    ]);
  });

  it("copies the link and shares on the apps the owner turned on, each with a screen-reader label", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    backend.results.set("marketing/invites:mine", mine({ share: { ...mine().share, channels: ["line", "copy"] } }));
    backend.results.set("marketing/invites:myFriends", friends([]));
    await show(createElement(AccountInvite));
    const link = `${window.location.origin}/i/MALI42`;
    // The link is a read-only field: focusable, named for screen readers, and easy to select by hand.
    const field = testId("invite-link") as HTMLInputElement;
    expect([field.tagName, field.readOnly, field.value, field.getAttribute("aria-label")]).toEqual(["INPUT", true, link.replace(/^https?:\/\//, ""), I.linkLabel]);
    await click($$("button").find((button) => button.textContent === I.copy));
    expect(writeText).toHaveBeenCalledWith(link);
    expect($$("button").some((button) => button.textContent === I.copied)).toBe(true);
    // LINE only: no WhatsApp, Messenger or QR button.
    expect(byLabel("Send on LINE")).not.toBeNull();
    expect(byLabel("Send on WhatsApp")).toBeNull();
    expect(byLabel("Send on Messenger")).toBeNull();
    expect(byLabel(I.showQr)).toBeNull();
    expect(byLabel(I.moreWays)).not.toBeNull();

    // Every channel on: each app has its own labelled button, and the QR sheet shows the link's code.
    backend.results.set("marketing/invites:mine", mine());
    await show(createElement(AccountInvite));
    for (const app of ["LINE", "WhatsApp", "Messenger"]) expect(byLabel(`Send on ${app}`)?.tagName).toBe("BUTTON");
    await click(byLabel(I.showQr));
    expect(document.body.textContent).toContain(I.qrTitle);
    expect(byLabel(I.qrLabel)).not.toBeNull();
  });

  it("fills the share sheet with the owner’s message, the offer, the guest’s name and the link", async () => {
    backend.results.set("marketing/invites:mine", mine());
    backend.results.set("marketing/invites:myFriends", friends([]));
    await show(createElement(AccountInvite));
    await click(byLabel("Send on LINE"));
    const link = `${window.location.origin}/i/MALI42`;
    // The owner's message has no {link}: the link goes on its own line, since LINE and WhatsApp send text only.
    const shown = testId("invite-message")?.textContent ?? "";
    expect(shown).toMatch(/^Mali invited you to .+: ฿500 off a first stay of 2\+ nights\.\n/);
    expect(shown.endsWith(`\n${link}`)).toBe(true);
    // Web share pages open a new tab; Messenger's app link opens in place (a blank tab would stay behind).
    const tiles = $$("a[href]").filter((a) => /^(https:\/\/(line\.me|wa\.me)|fb-messenger:)/.test(a.getAttribute("href") ?? ""));
    expect(tiles.map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([
      [`https://line.me/R/share?text=${encodeURIComponent(shown)}`, "_blank"],
      [`https://wa.me/?text=${encodeURIComponent(shown)}`, "_blank"],
      [`fb-messenger://share/?link=${encodeURIComponent(link)}`, null],
    ]);
  });

  it("lists friends by their first letter only, with progress, the milestone and the credit", async () => {
    backend.results.set("marketing/invites:mine", mine());
    backend.results.set("marketing/invites:myFriends", friends([
      friend({ initial: "N", step: "stayed", stayedAt: Date.UTC(2026, 10, 12), releaseAt: Date.UTC(2026, 10, 19) }),
      friend({ initial: "D", step: "credit", stayedAt: Date.UTC(2026, 9, 3), creditAt: Date.UTC(2026, 9, 10), rewardState: "added" }),
      friend({ initial: "P", step: "cancelled", reward: 0, rewardState: "cancelled" }),
    ], { rewarded: 2, rewardsThisYear: 2 }));
    await show(createElement(AccountInvite));
    // The newest friend as a plan of steps, the others as rows: a letter each, nothing else about who they are.
    const plan = $('section[aria-labelledby="invite-friends"]')!;
    expect(plan.textContent).toContain("N.");
    expect(plan.textContent).toContain("Booked a stay");
    expect(plan.textContent).toContain("฿500 credit");
    expect(plan.textContent).toContain("Due Nov 19");
    const rows = $$('[data-testid="invite-friend"]');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^DD\.Stayed in October 2026\+฿500$/), expect.stringMatching(/^PP\.Cancelled$/),
    ]);
    expect(testId("invite-milestone")?.textContent).toContain("Bonus at 3 friends");
    expect(testId("invite-milestone")?.textContent).toContain("1 more friend to go · +฿1,000");
    expect(document.body.textContent).toContain("2 of 10 rewards this year");
    expect(testId("invite-credit-total")?.textContent).toContain("฿500");
  });

  it("shows a friend’s booked stay without an amount while a percentage reward is still unknown", async () => {
    backend.results.set("marketing/invites:mine", mine());
    backend.results.set("marketing/invites:myFriends", friends([friend({ initial: "N", reward: 0 })], { credit: { ...friends([]).credit, given: 0, waiting: 0 } }));
    await show(createElement(AccountInvite));
    const plan = $('section[aria-labelledby="invite-friends"]')!;
    expect(plan.textContent).toContain("Booked a stay");
    expect(plan.textContent).toContain(I.creditTitle);
    expect(plan.textContent).not.toContain("฿0");
  });
});

describe("account overview", () => {
  it("links to the tab when the guest has a code, and offers Your turn when they don’t", async () => {
    backend.pathname = "/account";
    backend.results.set("marketing/invites:mine", mine());
    backend.results.set("marketing/invites:myFriends", friends([friend({ step: "credit", rewardState: "added" })]));
    await show(createElement(AccountInviteTile));
    const tile = testId("overview-invite")!;
    expect(tile.querySelector("a")?.getAttribute("href")).toBe("/account/invite");
    expect(tile.textContent).toContain("1 friend stayed");

    backend.results.set("marketing/invites:mine", mine({ code: undefined, path: undefined }));
    await show(createElement(AccountInviteTile));
    expect(testId("overview-your-turn")?.textContent).toContain("Thanks for staying, Mali.");
    await click($$("button").find((button) => button.textContent === I.open));
    expect(backend.mutations.get("marketing/invites:ensureMine")).toHaveBeenCalledWith({});
    expect(backend.push).toHaveBeenCalledWith("/account/invite");
    // The thanks follows who the programme opens invites to.
    for (const [who, copy] of [["members", "Thanks for being a member, Mali."], ["tier", "Thanks for coming back, Mali. Your guest tier"]] as const) {
      backend.results.set("marketing/invites:mine", mine({ code: undefined, path: undefined, terms: { ...mine().terms, who } }));
      await show(createElement(AccountInviteTile));
      expect(testId("overview-your-turn")?.textContent).toContain(copy);
    }

    backend.results.set("marketing/invites:mine", mine({ eligible: false, reason: "no_completed_stay", code: undefined }));
    await show(createElement(AccountInviteTile));
    expect(testId("overview-invite")).toBeNull();
    expect(testId("overview-your-turn")).toBeNull();

    // A failed read shows nothing rather than an error on the overview.
    backend.results.set("marketing/invites:mine", new Error("Server error"));
    await show(createElement(AccountInviteTile));
    expect(testId("overview-invite")).toBeNull();
    expect(document.body.textContent).toBe("");
  });
});

describe("friend landing", () => {
  const resolved = { firstName: "Mali", offers: OFFERS, bookWithinDays: 30, channels: ["line", "copy"] };

  it("shows the hero banner from ?invite= and keeps the invite for the booking window", async () => {
    backend.search = "invite=mali42";
    backend.results.set("marketing/invites:resolve", resolved);
    await show(createElement(InviteBanner, { variant: "hero" }));
    expect(backend.queried.find((query) => query.name === "marketing/invites:resolve")?.args).toEqual({ code: "MALI42" });
    const banner = testId("invite-banner")!;
    expect(banner.textContent).toContain("Mali invited you · ฿500 off your first stay");
    expect(banner.textContent).toContain("Stays of 2 nights or more · Book within 30 days");
    expect(banner.querySelector("a")?.getAttribute("href")).toBe("/#villas");
    expect(readInvite()).toMatchObject({ code: "MALI42", firstName: "Mali", bookWithinDays: 30 });

    // Villa and booking pages: the slim banner from storage, counting down.
    backend.search = "";
    saveInvite({ code: "MALI42", firstName: "Mali", openedAt: Date.now() - 25 * DAY, bookWithinDays: 30 });
    await show(createElement(InviteBanner, { variant: "slim" }));
    expect(testId("invite-banner-slim")?.textContent).toContain("Book within 5 days");
  });

  it("ends the invite after its days, says so once, and forgets one that no longer resolves", async () => {
    backend.results.set("marketing/invites:resolve", resolved);
    saveInvite({ code: "MALI42", firstName: "Mali", openedAt: Date.now() - 31 * DAY, bookWithinDays: 30 });
    await show(createElement(InviteBanner, { variant: "slim" }));
    expect(testId("invite-banner-slim")).toBeNull();
    expect($('[role="status"]')?.textContent).toBe("Mali’s invite has ended.");
    expect(readInvite()).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await show(createElement(InviteBanner, { variant: "slim" }));
    expect(document.body.textContent).not.toContain("invite has ended");

    // Paused or invites off: the link resolves to nothing and the stored invite goes.
    saveInvite({ code: "MALI42", firstName: "Mali", openedAt: Date.now(), bookWithinDays: 30 });
    backend.results.set("marketing/invites:resolve", null);
    await show(createElement(InviteBanner, { variant: "slim" }));
    expect(testId("invite-banner-slim")).toBeNull();
    expect(readInvite()).toBeNull();
  });

  it("pre-fills the booking coupon with the invite and notes it under the price; a refusal ends it", async () => {
    saveInvite({ code: "MALI42", firstName: "Mali", openedAt: Date.now(), bookWithinDays: 30 });
    const preview = { couponStatus: "applied", couponDiscount: 50_000, subtotal: 900_000, total: 850_000, discountAmount: 0 };
    backend.results.set("marketing/public:previewCoupon", () => preview);
    let state: ReturnType<typeof useBookingCouponState> | undefined;
    function Harness() {
      state = useBookingCouponState({
        initialCoupon: "", liveClient: { query: async (ref: unknown, args: unknown) => answer(nameOf(ref), args) } as never,
        property: { slug: "villa", source: "live", currency: "THB" }, checkIn: "2026-11-20", checkOut: "2026-11-22", nights: 2,
        isRange: false, quote: { subtotal: 900_000, discountAmount: 0 }, setError: () => {}, setPriceRaise: () => {},
      });
      return null;
    }
    await show(createElement(Harness));
    // Pre-filled from the link: the booking sends it as a link invite (a partner link then wins).
    expect(state).toMatchObject({ activeCouponCode: "MALI42", couponSource: "link", couponVia: "link" });
    await wait(200);
    expect(state?.phase.kind).toBe("applied");
    expect(state?.couponNote).toBe("Invite from Mali · once, on your first stay");
    // The same code typed by the guest counts as typed.
    await act(async () => state!.changeCouponDraft("mali42"));
    await act(async () => state!.applyCoupon());
    expect(state).toMatchObject({ activeCouponCode: "MALI42", couponSource: "typed" });
    expect(state?.couponVia).toBeUndefined();

    // Refused at the price check (not a new guest): the invite is forgotten.
    backend.results.set("marketing/public:previewCoupon", () => ({ ...preview, couponStatus: "invalid", couponDiscount: 0, problem: { code: "not_new_guest" } }));
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await show(createElement(Harness));
    await wait(200);
    expect(state?.phase.kind).toBe("rejected");
    expect(readInvite()).toBeNull();
  });
});

describe("booking success", () => {
  it("shows who invited the guest on a confirmed stay, from the success page’s own messages", async () => {
    const booking = {
      _id: "b1", checkIn: "2030-01-10", checkOut: "2030-01-12", guests: 2, nights: 2, subtotal: 900_000, discountAmount: 50_000,
      customPrice: false, total: 850_000, currency: "THB", paymentStatus: "paid", status: "confirmed", propertyName: "Pool Villa",
      payState: "paid", amountDue: 0, terms: { saved: false }, promotion: { code: "MALI42", discount: 50_000, invitedBy: "Mali" },
    };
    backend.results.set("bookings/bookings:getById", booking);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }), getSharedGuestMessages("en", "success"));
    await wait(0);
    expect(testId("invited-by")?.textContent).toBe("Invited by Mali");
    expect(missing.splice(0)).toEqual([]);

    backend.results.set("bookings/bookings:getById", { ...booking, promotion: { code: "STAY10", discount: 50_000 } });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }), getSharedGuestMessages("en", "success"));
    await wait(0);
    expect(testId("invited-by")).toBeNull();
  });
});

describe("staff: the customer profile", () => {
  const forCustomer = (over: Record<string, unknown> = {}) => ({
    friends: friends([
      friend({ initial: "N", what: "Pool Villa · 2 nights", stayOn: "2026-11-20" }),
      friend({ initial: "D", what: "Pool Villa · 3 nights", step: "credit", rewardState: "added" }),
    ], { credit: { given: 50_000, waiting: 50_000, used: 20_000, latestAt: 1, validMonths: 12, usableAt: ["spa"] } }),
    inviter: { _id: "inviter1", code: "MALI42", status: "active", creditOwed: 0 }, invitedBy: "Somchai", releaseDays: 7, canManage: true, linkLive: true, ...over,
  });
  const operations = (on: boolean, marketing = true) => ({
    email: "desk@example.com", role: on ? "manager" : "cashier", companyScope: true, branches: [], pendingInvitation: null,
    marketingInvitation: null, marketingRole: null, cashierRules: {} as never,
    capabilities: { checkout: true, approve: on, operations: on, manageTeam: false, settings: false, bookings: on, services: on, customers: on, orders: on, chats: on, properties: on, roster: on, reports: on, marketing },
  });

  it("shows invited, credit and used, masked friends with what they booked, who invited this guest, and pause/block", async () => {
    backend.results.set("marketing/invites:forCustomer", forCustomer());
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    const panel = testId("customer-invites")!;
    expect(panel.getAttribute("aria-label")).toBe("Mali's invites");
    expect(panel.textContent).toContain("Invited by Somchai");
    expect(panel.textContent).toContain("Invited2");
    expect(panel.textContent).toContain("Credit฿500");
    expect(panel.textContent).toContain("Used฿200");
    const rows = [...panel.querySelectorAll(`ul[aria-label="Friends Mali invited"] li`)].map((li) => li.textContent);
    expect(rows).toEqual([expect.stringContaining("Pool Villa · 2 nightsN***Stays Nov 20"), expect.stringContaining("D***Credit ฿500 released")]);
    // Each friend opens to when they booked, stayed and got the credit.
    const first = panel.querySelector<HTMLButtonElement>(`ul[aria-label="Friends Mali invited"] li button`)!;
    expect(first.getAttribute("aria-expanded")).toBe("false");
    await click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(panel.querySelector('[data-slot="row-detail"]')?.textContent).toBe("Booked Nov 1");
    expect($$("button").map((button) => button.textContent)).toEqual(expect.arrayContaining(["Pause code", "Block code"]));

    // Without the partners permission: no pause or block.
    backend.results.set("marketing/invites:forCustomer", forCustomer({ canManage: false }));
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    expect($$("button").map((button) => button.textContent)).not.toContain("Pause code");
  });

  it("shows credit the guest owes from their next invite credit, only when there is some", async () => {
    backend.results.set("marketing/invites:forCustomer", forCustomer());
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    expect(testId("invite-credit-owed")).toBeNull();
    backend.results.set("marketing/invites:forCustomer", forCustomer({ inviter: { _id: "inviter1", code: "MALI42", status: "paused", statusReason: "Checking", creditOwed: 30_000 } }));
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    const owed = testId("invite-credit-owed")!;
    expect(owed.textContent).toBe("Owed from next invite credit: ฿300");
    expect(owed.className).toContain("text-muted-foreground");
    expect(testId("customer-invites")!.textContent).toContain("Code MALI42 is paused: Checking.");
  });

  it("offers the guest's invite link and QR only while the link opens", async () => {
    backend.results.set("marketing/invites:forCustomer", forCustomer());
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    expect(testId("invite-share")?.textContent).toContain("/i/MALI42");
    expect($$("button").map((button) => button.getAttribute("aria-label"))).toContain("Show QR code for Mali’s invite link");
    expect(testId("invite-link-off")).toBeNull();

    // Invites switched off or the profile archived: /i/MALI42 shows nothing, so there is nothing to copy.
    backend.results.set("marketing/invites:forCustomer", forCustomer({ linkLive: false }));
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    expect(testId("invite-share")).toBeNull();
    expect(testId("invite-link-off")?.textContent).toContain("Mali’s invite link doesn’t open now");

    // A paused code says so instead.
    backend.results.set("marketing/invites:forCustomer", forCustomer({ inviter: { _id: "inviter1", code: "MALI42", status: "paused", creditOwed: 0 }, linkLive: false }));
    await show(createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali Srisuk" }));
    expect(testId("invite-share")).toBeNull();
    expect(testId("invite-link-off")).toBeNull();
    expect(testId("customer-invites")!.textContent).toContain("Code MALI42 is paused.");
  });

  it("asks for nothing without the operations capability", async () => {
    backend.results.set("marketing/invites:forCustomer", forCustomer());
    await show(createElement(StaffAccessProvider, { access: operations(false) as never }, createElement(CustomerInvites, { customerId: "c1" as never, name: "Mali" })));
    expect(testId("customer-invites")).toBeNull();
    expect(backend.queried.some((query) => query.name === "marketing/invites:forCustomer")).toBe(false);
  });
});

describe("staff: Affiliates › Guests", () => {
  const summary = {
    enabled: true, status: { on: true, who: "tier", tier: "gold" }, opened: 128, booked: 9, newGuests: 7, creditGiven: 350_000,
    blocked: { total: 4, own_invite: 1, not_new_guest: 3, invite_used: 0 },
    top: [{ customerId: "c1", name: "Mali", friends: 4, credit: 200_000 }, { customerId: "c2", name: "S***", friends: 1, credit: 50_000 }], partial: false,
  };

  it("summarises shared, booked and credit given, blocked codes, top inviters and the status with a Settings link", async () => {
    backend.results.set("marketing/invites:programmeSummary", summary);
    backend.results.set("marketing/invites:listInviters", { rows: [{ _id: "i1", code: "MALI42", status: "paused", statusReason: "Coupon site", label: "Mali Srisuk", opens: 12, customerId: "c1" }], more: false });
    await show(createElement(GuestsTab));
    expect(backend.queried.find((query) => query.name === "marketing/invites:programmeSummary")?.args).toEqual({ period: "month" });
    const status = testId("guests-status")!;
    expect(status.textContent).toContain("Invites are on for guests at Gold or higher.");
    expect(status.querySelector("a")?.getAttribute("href")).toBe("/admin/marketing/affiliates?tab=settings#guest-invites");
    const text = testId("guests-tab")!.textContent;
    expect(text).toContain("Shared128");
    expect(text).toContain("Booked9");
    expect(text).toContain("7 new guests");
    expect(text).toContain("Credit given฿3,500");
    expect(testId("guests-blocked")?.textContent).toBe("Blocked automatically: 4 · 1 own code · 3 not new guests");
    const top = $('ul[aria-label="Top inviters"]')!;
    expect([...top.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/customers/c1", "/admin/customers/c2"]);
    expect(top.textContent).toContain("S***");
    const codes = $('ul[aria-label="Invite codes"]')!;
    expect(codes.textContent).toContain("Mali Srisuk · Coupon site");
    expect([...codes.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/customers/c1"]);

    backend.results.set("marketing/invites:programmeSummary", { enabled: false });
    await show(createElement(GuestsTab));
    expect(document.body.textContent).toContain("Guest invites are off");
  });
});
