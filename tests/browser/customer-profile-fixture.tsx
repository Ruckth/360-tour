import { customerLens } from "convex/shared/customerLens";
import { DEFAULT_CASHIER_RULES, staffCapabilities } from "convex/shared/staffTypes";
import { createRoot } from "react-dom/client";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { CustomerProfile } from "@/components/admin/customers/CustomerProfile";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { CustomerQuickView } from "@/components/admin/customers/CustomerQuickView";
import { parseProfileTab } from "@/components/admin/customers/customer-ui";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { registerFixtureFunctions } from "./convex-mock";
import { bySelector, playScenario, press, waitFor } from "./scenario-play";
import "@/app.css";

/*
 * The customer profile and its quick view on mocked data (Customers redesign PR 5).
 * Query parameters:
 *   view=page|quick|list  the full page (default), the quick view panel, or the Customers list
 *   lens=owner|nofinance|desk   owner with Finance, owner without it, or a lens with no money, balances or contact
 *   tab=transactions|balances|activity|details
 *   tags=many            20 tags on a customer with a very long name
 *   theme=dark
 * Marketing where staff are (each opens its tab):
 *   scenario=chase-review   Activity › To chase with a review request (Copy review link) and a return offer (Copy offer link)
 *   scenario=chase-offer    the same, with the return offer's coupon list open
 *   scenario=chase-two      the same, with a second offer row (a birthday)
 *   scenario=invites        Details › Invites with the guest's invite link, Copy link and QR
 *   scenario=invite-qr      the same, with the QR dialog open
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const view = params.get("view") === "quick" ? "quick" : params.get("view") === "list" ? "list" : "page";
const scenario = params.get("scenario");
const mode = params.get("lens") ?? "owner";
const many = params.get("tags") === "many";
const DAY = 86_400_000;
const now = Date.now();
const at = (days: number) => now + days * DAY;
const day = (days: number) => new Date(at(days)).toISOString().slice(0, 10);

const access: StaffAccessView = {
  email: "narin@auraliscove.co", role: "owner", pendingInvitation: null, companyScope: true, branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: { ...staffCapabilities("owner"), marketing: true },
};
const base = customerLens({ role: "owner", companyScope: true, capabilities: { ...staffCapabilities("owner"), approve: true }, finance: mode !== "nofinance" });
const lens = mode === "desk" ? { ...base, money: false, due: false, adjustCredit: false, finance: false, contact: false, consent: false, chats: false, merge: false } : base;

const name = many ? "Maximiliano Alessandro Bartholomew-Fitzgerald-Van der Westhuizen" : "Nicha Sutham";
const palette = ["rose", "blue", "green", "violet", "amber", "teal", "orange", "grey"] as const;
const tagNames = many
  ? ["Honeymoon", "Sea view", "Vegan", "Corporate · Acme", "Repeat guest", "Late checkout", "Allergy", "Birthday trip", "Do not upsell", "Gluten free", "Early check-in", "Airport transfer", "Spa member", "Wine club", "Dive course", "Photographer", "Press", "Friends of owner", "Long stay", "Quiet room"]
  : ["Honeymoon", "Sea view", "Vegan", "Corporate · Acme"];
const tags = tagNames.map((tag, index) => ({ _id: `fxtag${index}`, name: tag, color: palette[index % palette.length], archived: false }));
const profile = { _id: "fxcust000001", name, phone: "+66 81 234 4821", email: "nicha.sutham@example.com", notes: "Allergic to peanuts. Likes a late check-out.", revision: 2, archivedAt: undefined, mergedInto: undefined, mergeProgress: null };
const value = { counted: true, tierSpend: 8_640_000, tier: "gold", tierAt: at(-60), lifecycle: "active", stays: 4, autoStays: 1, lastStay: day(-40), lastVisit: day(-12), stayStatus: "upcoming", stayDate: day(20), spend: 8_640_000, partial: false, otherCurrency: false, updating: false,
  finance: mode === "nofinance" ? null : { vip: true, score: 78, revenueScore: 63, retentionScore: 95, marginScore: 70, marginBps: 4100, marginCoverageBps: 6000, serviceRevenue: 1_200_000, coveredRevenue: 1_000_000, serviceCost: 400_000 } };
const bill = { _id: "fxord000005", title: "Order #5", due: 850_000, currency: "THB", state: "due", updatedAt: at(-3) };
const unpaid = { total: 850_000, counted: 1, bills: [bill], moreBills: false, otherCurrency: false, checkPayment: 0, awaitingApproval: 0, couponReview: 0, reviewRows: 0, unchecked: 0, unbilled: scenario === "left-unpaid" ? [{ key: "stay:b1", kind: "stay", bookingId: "fxbkg000001", title: "Stay at Tideglass Pool Residence", checkIn: day(-5), checkOut: day(-2), at: at(-5), currency: "THB", owed: 2_940_000, from: day(-2) }] : [], moreUnbilled: false, owed: scenario === "left-unpaid" ? 3_790_000 : 850_000 };
const balances = { items: [
  { kind: "credit", id: "c1", label: "Credit · Main", branch: "Main", balance: 150_000, total: 200_000, state: "active", expiresAt: null, validThrough: null, expiringSoon: false, lastUsedAt: at(-5), from: null },
  { kind: "package", id: "g1", label: "Thai massage x5", branch: "Main", balance: 3, total: 5, state: "active", expiresAt: at(90), validThrough: at(90), expiringSoon: false, lastUsedAt: at(-20), from: null },
], summary: { voucherBalance: 0, creditBalance: 150_000, creditUsable: true, sessions: 3, instruments: 2, expiringSoon: 0, incomplete: false }, partial: false };
const head = (key: string, days: number) => ({ key, at: at(days), from: null });
const money = { currency: "THB", inSpend: true, onBill: null };
const transactions = { partial: false, next: null, rows: lens.money ? [
  { kind: "stay", ...head("b9", 20), ...money, amount: 4_200_000, paid: 1_260_000, status: "deposit", bookingId: "b9", property: "Pool Villa", checkIn: day(20), checkOut: day(23), nights: 3, bookingStatus: "confirmed", stayStatus: null },
  { kind: "bill", ...head("o5", -3), ...money, inSpend: false, amount: 850_000, paid: 0, status: "unpaid", orderId: "o5", title: "Order #5", due: 850_000, billState: "due", inUnpaid: true },
  { kind: "receipt", ...head("o3", -38), ...money, amount: 185_000, paid: 185_000, status: "paid", orderId: "o3", title: "Receipt R-000003", voided: false, noMoneyReceived: false, refunded: 0 },
  { kind: "stay", ...head("b2", -44), ...money, amount: 3_800_000, paid: 3_800_000, status: "paid", onBill: null, bookingId: "b2", property: "Ocean Suite", checkIn: day(-44), checkOut: day(-40), nights: 4, bookingStatus: "confirmed", stayStatus: "checked_out" },
  { kind: "credit", ...head("e1", -45), change: "issue", label: "Credit · Main", before: 0, after: 200_000, reason: null },
] : [
  { kind: "stay", ...head("b9", 20), currency: "THB", inSpend: true, onBill: null, status: "deposit", bookingId: "b9", property: "Pool Villa", checkIn: day(20), checkOut: day(23), nights: 3, bookingStatus: "confirmed", stayStatus: null },
  { kind: "stay", ...head("b2", -44), currency: "THB", inSpend: true, onBill: null, status: "paid", bookingId: "b2", property: "Ocean Suite", checkIn: day(-44), checkOut: day(-40), nights: 4, bookingStatus: "confirmed", stayStatus: "checked_out" },
] };
const outreach = (key: string, reason: string, trigger: string, due: number) => ({
  key, kind: "outreach", reason, due: day(due), dueState: due < 0 ? "overdue" : due === 0 ? "today" : "upcoming", amount: null, date: day(due - 1), count: 1, billId: null, followUpId: null,
  owner: null, mine: false, snoozedUntil: null, lastOutcome: null, channels: ["email", "whatsapp"], trigger, until: day(due + 14), taskId: null, revision: null,
});
const chase = { counted: true, updating: false, partial: false, more: 0, moreCapped: false, items: [
  ...(scenario?.startsWith("chase-") ? [outreach("review:b2", "Review request · Ocean Suite", "review_request", -1), outreach("return", "Return offer", "return_offer", 0)] : []),
  ...(scenario === "chase-two" ? [outreach("birthday", "Birthday", "birthday", 0)] : []),
  { key: "manual:1", kind: "manual", reason: "Confirm airport transfer", due: day(0), dueState: "today", amount: null, date: null, count: 1, billId: null, owner: "Nok", mine: true, snoozedUntil: null, lastOutcome: null, channels: null, taskId: "t1", revision: 0 },
] };
// The offer a guest can be sent (two coupons with a live link) and the saved Google review link.
const shareables = {
  coupons: [
    { _id: "fxcpn000001", code: "SONGKRAN15", benefit: { kind: "percent", percent: 1500 }, bookTo: "2027-04-16", linkSlug: "songkran" },
    { _id: "fxcpn000002", code: "WELCOME500", benefit: { kind: "fixed", amount: 50_000 }, linkSlug: null },
    { _id: "fxcpn000003", code: "COMEBACK10", benefit: { kind: "percent", percent: 1000 }, linkSlug: "welcome-back" },
  ],
  links: [],
};
const invites = {
  friends: {
    friends: [
      { id: "fxcred000001", initial: "K", kind: "stay", step: "stayed", bookedAt: at(-40), stayedAt: at(-20), creditAt: at(-6), reward: 50_000, rewardState: "added", what: "Garden Villa · 2 nights" },
      { id: "fxcred000002", initial: "P", kind: "visit", step: "booked", bookedAt: at(-3), reward: 30_000, rewardState: "waiting", what: "Thai massage", stayOn: day(9) },
    ],
    more: false, rewarded: 1, rewardsThisYear: 1, capPerYear: 10, milestones: [],
    credit: { given: 50_000, waiting: 30_000, used: 0, latestAt: at(-6), validMonths: 12, usableAt: ["stays", "spa"] },
  },
  inviter: { _id: "fxinviter01", code: "NICHA7K", status: "active", creditOwed: 0 },
  invitedBy: null, releaseDays: 14, canManage: true, linkLive: true,
};
const timeline = { partial: false, next: null, events: [
  { kind: "profile", key: "r1", at: at(-2), from: null, change: "tag_added", tags: ["Honeymoon"], other: null, movedOrders: null, movedStays: null },
  { kind: "profile", key: "r2", at: at(-30), from: null, change: "edited", other: null, movedOrders: null, movedStays: null },
  { kind: "chat", key: "h1", at: at(-6), from: null, channel: "whatsapp", conversationId: "fxconv1", name: "Nicha" },
] };
const channels = ["email", "whatsapp", "sms", "line"].map((channel, index) => ({ channel, granted: index < 2 ? true : null, at: at(-50), source: "staff", by: "Nok", withdrawnAt: null }));

// The Customers list: invented guests with every kind of row (a next stay, a last one, nothing at all).
const listRow = (id: string, rowName: string, extra: Record<string, unknown>, contact: unknown = { kind: "phone", last4: "4821" }, rowTags: unknown[] = []) => ({ _id: id, name: rowName, contact, archived: false, mergedInto: null, value: { ...value, finance: undefined, vip: null, ...extra }, tags: rowTags });
const listRows = [
  listRow("fxcust000001", name, {}, undefined, tags.slice(0, 3)),
  listRow("fxcust000002", "Daniel Weber", { tier: "silver", stayStatus: "in_house", stayDate: day(2), spend: 2_450_000 }, { kind: "email", masked: "d***@weber.example" }),
  listRow("fxcust000003", "Maximiliano Alessandro Bartholomew-Fitzgerald", { tier: "none", stayStatus: "none", stayDate: null, partial: true, otherCurrency: true }),
  listRow("fxcust000004", "Mali Chan", { tier: "none", stayStatus: "none", stayDate: null, lastStay: null, spend: 0 }, { kind: "none" }),
  listRow("fxcust000005", "Somchai Prasert", { tier: "bronze", stayStatus: "none", stayDate: null, spend: 120_000 }),
  listRow("fxcust000006", "Anna Lindqvist", { tier: "platinum", stayStatus: "arriving", stayDate: day(0), spend: 21_000_000 }),
];
const listPage = { page: listRows, isDone: true, continueCursor: "" };
// Credits saved here, each answered only when the test lets it.
const credits: unknown[] = [];
let answer: (() => void) | null = null;
Object.assign(window, { credits: () => credits.length, answerCredit: () => answer?.() });
const creditOptions = { usable: true, partial: false, branches: [{ branchId: "fxbranch1", name: "Main", balance: 150_000 }], selected: { branchId: "fxbranch1", balance: 150_000, removable: 0, partial: false } };
registerFixtureFunctions({
  queries: {
    // The same answer every time, as a live query keeps it.
    "pos/customers:listCustomers": () => listPage,
    "bookings/guestLinks:linkReviewCount": () => ({ count: 2, more: false }),
    "pos/customerSearch:customerSuggest": () => ({ customers: [], tags: [], records: [] }),
    "visits/erasure:available": () => true,
    "visits/erasure:status": () => ({ phase: "none" }),
    "visits/erasure:preview": () => ({ points: 120, blockers: [], questions: [] }),
    "pos/customerCredit:creditOptions": () => creditOptions,
    "pos/customers:getCustomer": () => profile,
    "pos/customers:customerLens": () => lens,
    "pos/customers:customerMoney": () => ({ posSpend: 8_640_000, paidOrders: 3, receiptsCounted: 3, lastPaidAt: at(-12), openBills: 1, moreOpenBills: false, partial: { olderOrders: false, refundRecords: false, otherCurrency: false, merging: false } }),
    "pos/customers:customerOpenBills": (args) => ((args as { paginationOpts?: unknown }).paginationOpts ? { page: [{ _id: bill._id, title: bill.title, total: bill.due, currency: "THB", updatedAt: bill.updatedAt }], isDone: true, continueCursor: "" } : [{ _id: bill._id, title: bill.title, total: bill.due, currency: "THB", updatedAt: bill.updatedAt }]),
    "pos/customerValue:customerValue": () => value,
    "pos/customerHistory:customerUnpaid": () => unpaid,
    "pos/customerHistory:customerBalances": () => balances,
    "pos/customerHistory:customerTransactions": () => transactions,
    "pos/customerHistory:customerTimeline": () => timeline,
    "pos/customerFollowUps:customerChase": () => chase,
    "pos/customerTags:customerTags": () => ({ tags, full: false }),
    "pos/customerTags:listTags": () => tags,
    "settings/settings:publicProfile": () => ({ businessName: "Auralis Cove Retreat" }),
    "pos/customerConsent:customerOccasions": () => ({ birthday: "01-24", anniversary: null, revision: 1 }),
    "pos/customerConsent:customerConsent": () => ({ channels, history: [] }),
    "pos/memberships:customerMembership": () => ({ active: [{ id: "m1", name: "Spa Club", benefit: "10% off spa", startsOn: day(-200), endsOn: day(165) }], history: [], selling: true }),
    "pos/guestProfileOptions:forCustomer": () => ({ set: true, byGuest: true, preferences: { dietary: "Vegan", pillow: "firm", occasion: "Honeymoon", messageLanguage: "en", updatedAt: at(-20) } }),
    "pos/guestPrivacy:requestsForCustomer": () => [],
    "pos/guestAccount:linkStatus": () => ({ id: "ga1", linkedAt: at(-90), email: "nicha.sutham@example.com" }),
    "pos/customerLinks:customerConversations": () => ({ items: [{ _id: "fxconv1", channel: "whatsapp", name: "Nicha", lastAt: at(-6), link: { source: "staff", at: at(-6), by: "Nok" } }], more: false }),
    "pos/customerLinks:chatSuggestions": () => [],
    "marketing/invites:forCustomer": () => (scenario?.startsWith("invite") ? invites : null),
    "marketing/touchpoints:shareables": () => shareables,
    "settings/googleReviews:reviewRequestLink": () => (scenario ? "https://g.page/r/CaUrAlIsCoVe/review" : null),
    "bookings/guestLinks:customerStays": () => [],
    "bookings/guestLinks:staySuggestions": () => [],
  },
  mutations: {
    "pos/customerCredit:adjustCredit": async (args) => {
      credits.push(args);
      await new Promise<void>((resolve) => { answer = resolve; });
      return { balance: 200_000 };
    },
    "pos/customerTags:addTagToCustomers": (args) => (args as { customerIds: string[] }).customerIds,
    "pos/customerTags:removeTagFromCustomers": () => null,
  },
});

const tab = parseProfileTab(scenario?.startsWith("chase-") ? "activity" : scenario?.startsWith("invite") ? "details" : params.get("tab"));
createRoot(document.getElementById("root")!).render(
  <StaffAccessProvider access={access}><ConfirmProvider>
    <main className="min-h-dvh bg-background text-foreground" data-fixture-ready="">
      {view === "list" ? <CustomersDirectory archived={false} />
        : view === "quick"
        ? <><p className="p-6 text-sm text-muted-foreground">Customers list behind the panel</p><CustomerQuickView customerId="fxcust000001" onClose={() => undefined} /></>
        : <CustomerProfile customerId="fxcust000001" tab={tab} />}
    </main>
  </ConfirmProvider></StaffAccessProvider>,
);

if (scenario === "chase-offer") playScenario([async () => press(await waitFor(bySelector('[data-testid="chase-copy-offer"]')))]);
if (scenario === "invite-qr") playScenario([async () => press(await waitFor(() => document.querySelector<HTMLElement>('[data-testid="invite-share"] button[aria-label^="Show QR"]')))]);
