import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { IntlProvider } from "use-intl";
import { useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { AdminSessionActions } from "@/components/admin/AdminSessionActions";
import { AdminSessionDetail } from "@/components/admin/AdminSessionDetail";
import { AdminFrame, AdminShell } from "@/components/admin/AdminShell";
import type { AdminSession } from "@/components/admin/admin-chat-types";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { OrderId } from "@/components/checkout/types";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend } from "./checkout-transport";
import en from "../../messages/en.json";
import { HeldSessionProvider } from "@/lib/react/held-session";
import { setSignIn } from "./clerk-mock";
import { registerFixtureFunctions } from "./convex-mock";
import { playScenario, press, typeText, waitFor } from "./scenario-play";
import "@/app.css";

/*
 * The real admin frame (header, sidebar, rail, tab bar, approvals) around a page, on fixture data.
 * Query parameters:
 *   role=owner|manager|cashier   who is signed in (manager by default)
 *   path=/admin/chats            the page: Chats (a reply draft) or /admin/checkout (the till)
 *   therapist=1                 their sign-in is linked to a therapist: My services shows
 *   scope=other                 give desk roles only a non-resort branch
 *   pending=0|1|2                cashier requests waiting (1 by default): a 15% discount, then ฿100 off
 *   slowAnswer=800               an approval's answer comes this many ms after its request left the list
 *   signin=1                    the whole shell with its sign-in, which `window.setSignIn` ends and starts; the page
 *                               shows a guest, and has a panel outside the page's own root
 *   scenario=marketing-search   the owner (marketing admin) types "new" in sidebar search: a coupon, a link
 *                               and a campaign match, with "New coupon" and "New link" under Create
 */
const params = new URLSearchParams(location.search);
const gate = params.get("gate");
const role = (["owner", "manager", "cashier"] as const).find((value) => value === params.get("role")) ?? "manager";
const path = params.get("path") ?? "/admin/chats";
const pending = Number(params.get("pending") ?? 1);
const scenario = params.get("scenario");
const EMAILS = { owner: "narin@auraliscove.co", manager: "ploy@auraliscove.co", cashier: "mint@auraliscove.co" } as const;

const resortBranch = { id: "fx-samui" as Id<"branches">, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" } as const;
const otherBranch = { id: "fx-phuket" as Id<"branches">, key: "phuket", slug: "phuket", name: "Phuket", state: "active" } as const;
const deskBranch = params.get("scope") === "other" ? otherBranch : resortBranch;

const operations = role !== "cashier";
const access: StaffAccessView = {
  email: EMAILS[role], role, pendingInvitation: null, companyScope: role === "owner", branches: role === "owner" ? [] : [deskBranch], marketingInvitation: null,
  marketingRole: scenario === "marketing-search" && role === "owner" ? "admin" : null, cashierRules: DEFAULT_CASHIER_RULES,
  ...(params.has("therapist") ? { therapist: true as const } : {}),
  capabilities: {
    checkout: true, approve: operations, operations, manageTeam: role === "owner", settings: role === "owner",
    bookings: operations, services: operations, customers: operations, orders: operations, chats: operations,
    properties: operations, roster: operations, reports: operations, marketing: role === "owner",
  },
};

if (gate) {
  const branches: StaffAccessView["branches"] = [
    resortBranch,
    { ...otherBranch, name: "Phuket" + "ReservationOffice".repeat(5), state: "setup" },
  ];
  const gateAccess: StaffAccessView = {
    ...access,
    email: "a".repeat(63) + "@example.com",
    role: gate === "choose" ? "manager" : null,
    branches: gate === "choose" ? branches : [],
    pendingInvitation: gate === "desk" ? {
      role: "cashier", expiresAt: Date.now() + 86_400_000, branchIds: [branches[1].id], branches: [branches[1]],
    } : null,
    marketingInvitation: gate === "marketing" ? { role: "marketer", expiresAt: Date.now() + 86_400_000 } : null,
    capabilities: gate === "choose" ? access.capabilities : Object.fromEntries(
      Object.keys(access.capabilities).map(key => [key, false]),
    ) as StaffAccessView["capabilities"],
  };
  registerFixtureFunctions({ queries: { "auth/staffAccess:myAccess": () => gateAccess } });
}

const service = (n: number) => ({ kind: "service" as const, serviceId: `fxsvc${String(n).padStart(6, "0")}` as Id<"services"> });

async function seed(backend: Awaited<ReturnType<typeof createFixtureBackend>>): Promise<OrderId | null> {
  if (role === "cashier") return (await backend.useActions().addItem({ item: service(1) })).orderId;
  const actions = backend.useActions();
  // A cashier's requests, as on a shared till: a 15% discount on a ฿1,200 massage, then ฿100 off a foot spa.
  const first = await actions.addItem({ item: service(1) });
  if (pending >= 1) await backend.seedApproval({ orderId: first.orderId, payload: { kind: "discount", lineId: first.lineId, discount: { type: "percent", value: 1500 } }, reason: "Guest waited 40 minutes", requesterEmail: EMAILS.cashier });
  if (pending >= 2) {
    const second = await actions.addItem({ item: service(7) });
    await backend.seedApproval({ orderId: second.orderId, payload: { kind: "discount", lineId: second.lineId, discount: { type: "amount", value: 10000 } }, reason: "Regular guest", requesterEmail: EMAILS.cashier });
  }
  return first.orderId;
}

const now = Date.UTC(2026, 10, 14, 8);
const session: AdminSession = {
  _id: "fixture-chat" as Id<"conversations">,
  channel: "whatsapp",
  visitorName: "Maya Lin",
  propertyName: "Tideglass Pool Residence",
  createdAt: now - 3_600_000,
  isActive: true,
  adminStatus: "open",
  inboxState: "needs_staff",
  aiPaused: true,
  keepWithStaff: true,
  latestGuestMessageId: "fixture-message" as Id<"messages">,
};

/** The chat detail with a reply being written: the draft must survive approving from the header. */
function ChatsPage() {
  const [draft, setDraft] = useState("");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AdminSessionActions session={session} now={now} onDeleted={() => {}}>
        {({ actions, followUp, actionError }) => (
          <AdminSessionDetail
            selectedSession={session}
            compact
            actions={actions}
            actionError={actionError}
            followUp={followUp}
            onBack={() => {}}
            canLoadOlderMessages={false}
            loadOlderMessages={() => {}}
            loadingTranscript={false}
            loadingOlderMessages={false}
            messages={[{ _id: "fixture-message" as Id<"messages">, role: "user", content: "Can I book a foot spa tomorrow morning?", timestamp: now - 60_000 }]}
            now={now}
            replyDraft={draft}
            onReplyDraftChange={setDraft}
            onSendReply={async () => {}}
            replyPending={false}
            replyError={null}
            replyStatus={null}
            replyWindow={{ applies: true, closesAt: now + 3_600_000, lastGuestMessageAt: now - 60_000 }}
          />
        )}
      </AdminSessionActions>
    </div>
  );
}

function CheckoutPage({ initial }: { initial: OrderId | null }) {
  const [orderId, setOrderId] = useState(initial);
  return <CheckoutView orderId={orderId} onOrderChange={setOrderId} onPaid={() => {}} />;
}

async function main() {
  if (gate) {
    createRoot(document.getElementById("root")!).render(
      <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
        <AdminShell>Branch workspace</AdminShell>
      </IntlProvider>,
    );
    return;
  }
  const backend = await createFixtureBackend({ staff: { role, email: EMAILS[role], rules: DEFAULT_CASHIER_RULES } });
  const orderId = await seed(backend);
  if (params.has("slowAnswer")) backend.intercept(api.pos.staffApprovals.approve, async (args, next) => {
    const result = await next(args);
    await new Promise((done) => setTimeout(done, Number(params.get("slowAnswer"))));
    return result;
  });
  if (params.has("signin")) {
    registerFixtureFunctions({ queries: { "auth/staffAccess:myAccess": () => access } });
    Object.assign(window, { setSignIn });
    createRoot(document.getElementById("root")!).render(
      <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
        <HeldSessionProvider>
          <AdminShell>
            <ChatsPage />
            {createPortal(<aside style={{ position: "fixed", bottom: 0 }}><p style={{ visibility: "visible" }}>Guest in a panel</p><input aria-label="Panel note" /></aside>, document.body)}
          </AdminShell>
        </HeldSessionProvider>
      </IntlProvider>,
    );
    return;
  }
  createRoot(document.getElementById("root")!).render(
    <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
      <StaffAccessProvider access={access}>
        <>
          <div data-fixture-ready="" className="contents">
            <AdminFrame userEmail={EMAILS[role]}>
              {path.startsWith("/admin/checkout") ? <CheckoutPage initial={orderId} /> : <ChatsPage />}
            </AdminFrame>
          </div>
        </>
      </StaffAccessProvider>
    </IntlProvider>,
  );
}
void main();

if (scenario === "marketing-search") {
  // Sidebar search for "new": the New Year coupon, its link and campaign; no stays, chats or treatments match.
  registerFixtureFunctions({
    queries: {
      "bookings/admin:findStays": () => ({ stays: [], more: false, older: false }),
      "messaging/adminChat:listSessions": () => ({ sessions: [], continueCursor: "", isDone: true }),
      "services/admin:searchAppointments": () => ({ results: [] }),
      "marketing/touchpoints:search": () => ({
        coupons: [
          { _id: "fxcpn000010", code: "NEWYEAR27", status: "active" },
          { _id: "fxcpn000011", code: "NEWYEAR26", status: "archived" },
        ],
        links: [{ _id: "fxlnk000010", slug: "new-year", name: "New Year countdown dinner", status: "active" }],
        campaigns: [{ _id: "fxcmp000010", name: "New Year 2027", status: "active" }],
      }),
    },
  });
  const searchBox = () => document.querySelector<HTMLInputElement>('input[aria-label="Search admin pages"]');
  playScenario([
    // The frame renders once the fixture backend is up (slow on a cold start). On a phone the search
    // sits in Menu: open it first.
    async () => { const first = await waitFor(() => searchBox() ?? document.querySelector<HTMLElement>("[data-admin-menu]"), 30_000); if (first !== searchBox()) press(first); },
    async () => typeText(await waitFor(searchBox), "new"),
  ]);
}
