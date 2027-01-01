import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import { createRoot } from "react-dom/client";
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { addDaysIso } from "@/lib/booking/dates";
import { registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * Today on a made-up day. ?day=full (12 arrivals, 9 leaving, 8 owing, things waiting) or empty.
 * ?who=owner (sees money), manager (no money), spa (spa desk only). ?fail=1: the messages and the spa day can't be read.
 * ?mayNotBook: somebody with their own list who doesn't change stays and massages.
 * ?visit=1: the guest's visit page is on. ?month=left (the default on a full day), done: what is left of the month before, for the owner.
 */
const params = new URLSearchParams(location.search);
const full = params.get("day") !== "empty", who = params.get("who") ?? "owner", fail = params.get("fail") === "1";
const monthLeft = full && params.get("month") !== "done";
/** `?villas=15`: a bigger resort, most of its guests in a villa of their own. */
const villaCount = Number(params.get("villas") ?? 3);
const none = { checkout: false, approve: false, operations: false, manageTeam: false, settings: false, bookings: false, services: false, customers: false, orders: false, chats: false, properties: false, roster: false, reports: false, marketing: false };
const all = Object.fromEntries(Object.keys(none).map((key) => [key, true])) as typeof none;
const access: StaffAccessView = {
  email: "desk@example.test", role: who === "owner" ? "owner" : "manager", pendingInvitation: null, companyScope: who !== "spa", branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: who === "spa" ? { ...none, services: true, operations: true } : all,
  ...(who === "owner" ? { marketingCapabilities: { sales: true } as never } : {}),
  ...(params.has("mayNotBook") ? { ownList: true as const, customerPermissions: [] } : {}),
  ...(params.get("visit") === "1" ? { customerSwitches: { visit: true } as never } : {}),
};

const now = Date.now(), today = resortTodayIso(now), start = resortMidnight(today), HOUR = 3_600_000, DAY = 24 * HOUR;
const NAMES = ["Ada Quist", "Bruno Vale", "Cleo Marsh", "Dario Fenn", "Elin Sorro", "Farid Holm", "Greta Lunde", "Hiro Tamsin", "Ines Calder", "Jonas Perrin", "Kaia Brook", "Lior Vance",
  "Mina Solberg", "Nils Arden", "Orla Bexley", "Pavel Dune", "Quinn Ashby", "Rhea Kestrel", "Soren Wick", "Tova Elm", "Uma Ferris", "Viggo Lake", "Wren Osei", "Xavi Moor"];
const VILLAS = ["Sea Fern Villa", "Tideglass Pool Residence", "Moss Garden Suite", "Coral Steps", "Driftwood House", "Ember Cove Villa with Garden and Private Pool", "Fig Tree Villa", "Gull Rock", "Harbour Loft", "Ivy Court", "Juniper Terrace", "Kelp Point", "Lantern House", "Mangrove Villa", "Nutmeg Cottage"].slice(0, villaCount);
const stay = (n: number, checkIn: string, checkOut: string, owed: number, extra: object = {}) => ({
  _id: `fxbkg${String(n).padStart(6, "0")}` as Id<"bookings">, guestName: NAMES[n], checkIn, checkOut, status: "confirmed", paymentStatus: owed ? "pending" : "paid",
  owed, villaDue: owed, spaDue: 0, spaApart: 0, currency: "THB", propertyId: `villa${n % Math.min(villaCount, 12)}`, revision: 1, ...extra,
});
// 12 arrive (3 owe), 9 leave (3 owe), 2 more in house who owe.
const stays = full ? [
  ...Array.from({ length: 12 }, (_, n) => stay(n, today, addDaysIso(today, 2), n < 3 ? 1_250_000 : 0)),
  ...Array.from({ length: 9 }, (_, n) => stay(12 + n, addDaysIso(today, -2), today, n < 3 ? 420_000 : 0, { stayStatus: "checked_in" })),
  stay(21, addDaysIso(today, -1), addDaysIso(today, 3), 980_000, { stayStatus: "checked_in" }),
  stay(22, addDaysIso(today, -1), addDaysIso(today, 3), 150_000, { stayStatus: "checked_in" }),
] : [];
const appointments = full ? [10, 11.5, 13, 14, 15.5, 17].map((hour, n) => ({
  _id: `fxapt${n}`, start: start + (hour + 1) * HOUR, end: start + (hour + 2) * HOUR, guestName: NAMES[n + 3], serviceNameSnapshot: n % 2 ? "Aromatherapy massage" : "Thai massage", status: n ? "booked" : "arrived",
  blockedUntil: start + (hour + 2.25) * HOUR, staffId: `fxstaff${n % 3}`, staffNameSnapshot: ["Nok", "Ploy", "Mali"][n % 3],
})) : [];
const visit = (id: string, days: number, status: string, paid: boolean, name: string) => ({ _id: id, start: start - days * DAY + 11 * HOUR, guestName: name, confirmationCode: id, service: "Thai massage", status, revision: 1, paid });
let unclosed = full ? [visit("v1", 3, "booked", true, "Ada Quist"), visit("v2", 2, "booked", false, "Bruno Vale"), visit("v3", 1, "arrived", true, "Cleo Marsh"), visit("v4", 1, "booked", false, "Dario Fenn")] : [];
const money = {
  day: today, in: full ? 4_825_000 : 0, out: full ? 250_000 : 0, otherCurrency: 0, partial: false, notCounted: 0,
  methods: full ? [{ method: "cash", in: 1_240_000, out: 250_000 }, { method: "card", in: 2_085_000, out: 0 }, { method: "transfer", in: 1_500_000, out: 0 }] : [],
  receipts: full ? [
    { id: "fxord1", kind: "order", label: "Ada Quist", ref: "Order #41", in: 1_240_000, out: 250_000, methods: ["cash"] },
    { id: "fxbkg000001", kind: "stay", label: "Bruno Vale", ref: "STAY-0001", in: 1_500_000, out: 0, methods: ["transfer"] },
    { id: "fxord2", kind: "order", label: "Walk-in", ref: "Order #42", in: 2_085_000, out: 0, methods: ["card"] },
  ] : [],
};
const down = () => { throw new Error("The server didn't answer"); };
const empty = () => ({ page: [], isDone: true, continueCursor: "" });

registerFixtureFunctions({
  queries: {
    "bookings/admin:listForAdmin": () => ({ complete: true, properties: [], villas: VILLAS.map((name, n) => ({ _id: `villa${n}`, name, status: "active" })), blocks: [], dateBlocks: [], bookings: stays }),
    "services/admin:listSchedule": fail ? down : () => ({ appointments }),
    "messaging/adminChat:queueCounts": () => ({ waiting: full ? 2 : 0, inProgress: 0 }),
    "pos/customerFollowUps:chaseDueCount": () => ({ count: full ? 3 : 0, more: false }),
    "bookings/guestLinks:arrivalCustomers": () => full ? [{ bookingId: "fxbkg000000", customerId: "fxcust000001", tier: "gold" }] : [],
    "bookings/guestLinks:todayCustomerLinks": () => [],
    "bookings/transferChecks:waiting": () => full ? { count: 1, more: false, rows: [{ checkId: "t1", guestName: "Elin Sorro", villa: "Sea Fern Villa", amountMinor: 2_167_500, submittedAt: now - 2 * DAY }] } : { count: 0, more: false, rows: [] },
    "pos/commands/returnItems:toPay": () => ({ rows: full ? [{ returnId: "r1", orderId: "o1", title: "Order #38", receiptNumber: 38, amount: 90_000, methods: [], dueAt: now + DAY }] : [], more: false }),
    "bookings/calendar/siteStays:today": () => ({ clashes: [], left: [], silent: full ? [{ id: "s1", site: "agoda", propertyId: "villa2", villa: "Moss Garden Suite", since: now - 5 * HOUR }] : [], news: [] }),
    "notifications/admin:problems": fail ? down : () => ({ failed: full ? [{ id: "job1", guestName: "Farid Holm", message: "stay_confirmed", contactAt: now - 3 * DAY, tries: [], bookingId: "b" }] : [], unsure: [], stuck: [], held: [], more: {}, paused: false }),
    "bookings/guestEmailDelivery:failed": () => [],
    "bookings/payments/stripe:hostedPaymentIssues": () => ({ waiting: [], review: full ? [{ id: "ev1", kind: "refund_failed", amountMinor: 90_000, currency: "THB", receivedAt: now - DAY, nextCheckAt: null, note: null }] : [] }),
    "bookings/payments/stripe:pendingCaptureReviews": empty,
    "services/payments/stripe:pendingCaptureReviews": empty,
    "marketing/touchpoints:todayLine": () => ({ referralsToDecide: full ? 2 : 0, referralsCapped: false, couponsEnding: full ? 1 : 0, couponsCapped: false }),
    "services/admin:unclosedVisits": (args) => ({ count: unclosed.length, more: false, since: unclosed[0]?.start ?? null, days: 60, ...((args as { list?: boolean }).list ? { rows: unclosed } : {}) }),
    // `?cover`: a therapist is off over two bookings of this afternoon.
    "services/cover:needsCover": () => ({ more: false, rows: params.has("cover") ? [15, 17].map((hour, n) => ({ appointmentId: `fxaway${n}`, staffId: "fxstaff1", start: start + hour * HOUR, until: start + (hour + 1) * HOUR })) : [] }),
    "marketing/report:dayMoney": () => money,
    "marketing/monthEnd:left": (): FunctionReturnType<typeof api.marketing.monthEnd.left> => {
      const row = (key: "visits" | "bills" | "sellers" | "payClosed" | "payPaid" | "partners" | "stock" | "costs" | "papers" | "counts", left = 0, more: object = {}) => ({ key, left: monthLeft ? left : 0, more: false, ...more });
      return [
        row("visits", 3, { at: "2026-10-28" }), row("bills", 2, { at: "fxord9" }), row("sellers"), row("payClosed"), row("payPaid", 1), row("partners"),
        row("stock", 2, { branches: ["Koh Samui", "Tideglass Pool Residence at Chaweng Beach"] }), row("costs", 100, { more: true }), row("papers"), row("counts", 1, { at: "2026-10-04" }),
      ];
    },
  },
  mutations: {
    "services/commands/updateAppointmentStatus:updateAppointmentStatus": (args) => {
      unclosed = unclosed.filter((row) => row._id !== (args as { appointmentId: string }).appointmentId);
      return null;
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StaffAccessProvider access={access}>
    <ConfirmProvider>
      <main className="min-h-dvh bg-background text-foreground" data-fixture-ready=""><AdminTodayView /></main>
    </ConfirmProvider>
  </StaffAccessProvider>,
);
