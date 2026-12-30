import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { resortTodayIso } from "convex/shared/time";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { AdminFrame } from "@/components/admin/AdminShell";
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { GuestPaymentsSettings } from "@/components/admin/GuestPaymentsSettings";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { TransferChecksView } from "@/components/admin/TransferChecksView";
import { PayClient } from "@/components/booking/PayClient";
import { addDaysIso } from "@/lib/booking/dates";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import en from "../../messages/en.json";
import "@/app.css";

/*
 * A stay paid by bank transfer, on fixture data. Query parameters:
 *   view=today|transfers|settings|pay   the page (Today by default); the staff pages stand in the admin frame
 *   check=<id>                          Guest transfers opened on that one
 *   guest=ready|reserved|sent|part|none pay: before, with the account shown, sent, answered as part paid, and no way to pay online
 *   card=trial|refused                  settings: card in its test, proven but not confirmed; or a Stripe test key on the live site
 * `fixture-settings-saved` saves another bank name, as a colleague would.
 */
type Queue = FunctionReturnType<typeof api.bookings.transferChecks.queue>;
type Row = Queue["waiting"][number];
type PayOptions = FunctionReturnType<typeof api.bookings.transferChecks.stayPayOptions>;
type Settings = FunctionReturnType<typeof api.settings.guestPayments.get>;
const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "today", guest = params.get("guest") ?? "ready";
const now = Date.now(), MIN = 60_000, HOUR = 60 * MIN, day = (n: number) => addDaysIso(resortTodayIso(now), n);
const id = <T extends string>(value: string) => value as Id<T & never>;

const row = (patch: Partial<Record<keyof Row, unknown>>) => ({
  checkId: "check1", obligation: "stay", bookingId: "booking1", reference: "MIN-2611", state: "submitted", amountMinor: 1_200_000, currency: "THB",
  bank: "Sample Bank · 000-0-00000-0", guestName: "Mina", propertyName: "Sea Fern Villa", checkIn: day(20), checkOut: day(23),
  bookingRevision: 4, stayChanged: false, stayStillHeld: true, releasesStayAt: null, owedMinor: 1_200_000, createdAt: now - 26 * HOUR,
  submittedAt: now - 25 * HOUR, deadlineAt: now - HOUR, dueAt: now + HOUR, closedAt: null, closeReason: null, credit: null, receiptNumber: null, postedMinor: null, ...patch,
}) as unknown as Row;
let waiting = [
  row({}),
  row({ checkId: "check2", bookingId: "booking2", reference: "THE-2612", guestName: "Theo", propertyName: "Tideglass Pool Residence", amountMinor: 2_890_000, owedMinor: 2_890_000, checkIn: day(9), checkOut: day(13), submittedAt: now - 40 * MIN, createdAt: now - HOUR, deadlineAt: now + 23 * HOUR, dueAt: now + 23 * HOUR }),
];
let recent: Row[] = [];
const queue = (): Queue => ({ waiting: [...waiting], notSent: [], recent: [...recent], exceptions: [], offered: true }) as unknown as Queue;

let settings = {
  revision: 3, stayGuestTransfer: true, guestOrderPay: false, guestPayPages: false, rememberGuestDetails: false,
  transferAccount: { bankName: "Sample Bank", accountName: "Auralis Cove Co., Ltd.", accountNumber: "000-0-00000-0", version: 1 }, transferCheckHours: 24,
  stripeHostedCard: false, stripeCardTrialEmail: null, stripeCardProof: null,
  stripeHostedPromptPay: false, stripePromptPayTrialEmail: null, stripePromptPayProof: null,
  stripeEmbeddedPromptPay: false, stripeEmbeddedPromptPayTrialEmail: null, stripeEmbeddedPromptPayProof: null,
  readiness: { transfer: "on", card: "off", cardProof: null, testMode: null, promptpay: "off", embeddedPromptpay: "off", promptPayProof: null, newStayHoldMinutes: 60 },
} as unknown as Settings;
if (params.get("card") === "trial") settings = {
  ...settings, stripeHostedCard: true, stripeCardTrialEmail: "owner@example.com",
  readiness: { ...settings.readiness, card: "trial", cardProof: { paymentIntentId: "pi_sample_test_payment", amountMinor: 100_000, confirmedAt: null } },
};
if (params.get("card") === "refused") settings = { ...settings, readiness: { ...settings.readiness, card: "needs_stripe", promptpay: "needs_stripe", testMode: "refused" } };
window.addEventListener("fixture-settings-saved", () => {
  settings = { ...settings, revision: settings.revision + 1, transferAccount: { ...settings.transferAccount!, bankName: "Another Bank" } };
  notifyFixtureStore();
});

const left = guest === "part" ? 200_000 : 0;
const stay = {
  _id: "booking1", checkIn: day(20), checkOut: day(23), guests: 2, nights: 3, subtotal: 1_200_000, discountAmount: 0, customPrice: false, total: 1_200_000,
  currency: "THB", paymentStatus: "pending", status: left ? "confirmed" : "pending", propertyName: "Sea Fern Villa", payState: "payable", amountDue: left || 1_200_000,
  amountPaid: left ? 1_000_000 : 0, netPaid: left ? 1_000_000 : 0, terms: { saved: false },
};
const guestCheck = (patch: object) => ({
  checkId: "check1", state: "reserved", amountMinor: 1_200_000, currency: "THB", reference: "MIN-2611",
  account: { bankName: "Sample Bank", accountName: "Auralis Cove Co., Ltd.", accountNumber: "000-0-00000-0", promptPayId: null },
  holdUntil: now + HOUR, submittedAt: null, closeReason: null, receiptNumber: null, receivedMinor: null, leftMinor: 0, ...patch,
});
const sent = { state: "submitted", submittedAt: now - 5 * MIN };
let check: object | null = guest === "reserved" ? guestCheck({}) : guest === "sent" ? guestCheck(sent)
  : guest === "part" ? guestCheck({ ...sent, state: "confirmed", receivedMinor: 1_000_000, leftMinor: left }) : null;
const options = () => ({
  transfer: { offered: guest !== "none" && (!check || guest === "part"), blocker: null, check },
  hosted: { card: guest !== "none", promptpay: { offered: guest !== "none" && !check, blocker: check ? "off" : null }, processing: false }, guestLocale: null,
}) as unknown as PayOptions;

const missed = (key: string, requesterEmail: string, ago: number, extra: object) => ({
  _id: key, requesterEmail, createdAt: now - ago - 10 * MIN, expiresAt: now - ago, status: "expired", actionable: false, orderId: `bill-${key}`, lineId: undefined, askedAgain: false, ...extra,
});

registerFixtureFunctions({
  queries: {
    "bookings/admin:listForAdmin": () => ({ complete: true, properties: [], blocks: [], dateBlocks: [], bookings: [] }),
    "services/admin:listSchedule": () => ({ appointments: [], services: [], staff: [], shifts: [], blocks: [] }),
    "pos/customerFollowUps:chaseDueCount": () => ({ count: 0, more: false }),
    "bookings/transferChecks:queue": queue,
    "bookings/transferChecks:waiting": () => ({
      count: waiting.length, more: false,
      rows: waiting.map((one) => ({ checkId: one.checkId, guestName: one.guestName, villa: one.propertyName, amountMinor: one.amountMinor, submittedAt: one.submittedAt })),
    }),
    "pos/staffApprovals:recentExpired": () => [
      missed("ask1", "nok@example.com", 35 * MIN, { kind: "discount", label: "discount", orderTitle: "Bill 1042", summary: { amount: 18_000, percent: 1500 }, reason: "Guest waited 40 minutes" }),
      missed("ask2", "ploy@example.com", 3 * HOUR, { kind: "refund", label: "refund", orderTitle: "Bill 1038", summary: { amount: 60_000 }, reason: "Treatment ended early" }),
    ],
    "settings/guestPayments:get": () => settings,
    "bookings/bookings:getById": () => stay,
    "bookings/transferChecks:stayPayOptions": options,
  },
  mutations: {
    "pos/commands/settleOrder:settleTransferCheck": (args) => {
      const { checkId, amountMinor } = args as { checkId: string; amountMinor: number };
      const done = waiting.find((one) => one.checkId === checkId)!;
      waiting = waiting.filter((one) => one !== done);
      recent = [{ ...done, state: "confirmed", closedAt: now, owedMinor: done.amountMinor - amountMinor, postedMinor: amountMinor, credit: { reference: "FT 2611-0001", amountMinor, receivedAt: now, recordedAt: now, recordedBy: "ploy@example.com" } } as Row];
      return { status: "confirmed", orderId: null, receiptNumber: null, replayed: false };
    },
    "bookings/transferChecks:correctAmount": (args) => {
      const { amountMinor } = args as { amountMinor: number };
      recent = recent.map((one) => ({ ...one, postedMinor: amountMinor, owedMinor: one.amountMinor - amountMinor, credit: { ...one.credit!, amountMinor } }));
      return { replayed: false };
    },
    "bookings/transferChecks:startTransfer": () => (check = guestCheck({})),
    "bookings/transferChecks:markTransferSent": () => (check = guestCheck(sent)),
    "settings/guestPayments:update": () => ({ revision: settings.revision + 1 }),
  },
});

const access: StaffAccessView = {
  email: "ploy@example.com", role: "owner", companyScope: true, branches: [{ id: id<"branches">("fx-samui"), key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" }],
  pendingInvitation: null, marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: true, settings: true, bookings: true, services: true, customers: true, orders: true, chats: true,
    properties: true, roster: true, reports: true, marketing: false,
  },
};
const staff = (page: ReactNode) => <StaffAccessProvider access={access}><ConfirmProvider><AdminFrame userEmail={access.email!}>{page}</AdminFrame></ConfirmProvider></StaffAccessProvider>;
const pages: Record<string, () => ReactNode> = {
  today: () => staff(<AdminTodayView />),
  transfers: () => staff(<TransferChecksView linked={params.get("check") ?? undefined} />),
  settings: () => staff(<div className="mx-auto w-full max-w-3xl p-4"><GuestPaymentsSettings /></div>),
  pay: () => <PayClient bookingId="booking1" accessToken="sample" />,
};
createRoot(document.getElementById("root")!).render(<IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>{pages[view]!()}</IntlProvider>);
