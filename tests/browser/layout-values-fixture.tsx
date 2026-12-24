import type { Id } from "convex/_generated/dataModel";
import { CONSENT_WORDING, WITHDRAWAL_WORDING } from "convex/shared/customerConsent";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { AccountSettings } from "@/components/account/AccountSettings";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { AdminBranchProvider } from "@/components/admin/branch/branch-context";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CouponChip } from "@/components/admin/marketing/MarketingBits";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { StockActivityView } from "@/components/stock/StockActivityView";
import en from "../../messages/en.json";
import { registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Screens and parts with long values that no fuller fixture renders, for the layout suite. Query
 * parameters:
 *   part=account   Account › Settings for a linked guest (?layout: a 254-character email and a long name)
 *   part=coupon    a campaign's coupon row (?layout: a long code)
 *   part=stock     Stock › Activity for a stock lead (path=/admin/stock/activity)
 *   theme=dark     the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const part = params.get("part");

const profile = {
  name: layoutMode ? LONG.name : "Nicha Sutham", email: layoutMode ? LONG.maxEmail : "nicha@example.com", phone: null,
  birthday: "05-10", anniversary: null, revision: 1, occasionsRevision: 1,
};
registerFixtureFunctions({
  queries: {
    "pos/guestAccount:account": () => ({ status: "linked", name: profile.name, email: profile.email, guestSince: Date.UTC(2026, 5, 12), linkedAt: 1 }),
    "pos/guestAccount:profile": () => profile,
    "pos/guestAccount:consent": () => ({
      channels: [
        { channel: "email", label: "Email", granted: true, at: Date.UTC(2026, 5, 12), byGuest: true },
        { channel: "phone", label: "Phone or SMS", granted: null, at: null, byGuest: false },
      ],
      wording: CONSENT_WORDING, withdrawal: WITHDRAWAL_WORDING,
    }),
    "pos/guestContacts:pending": () => null,
    "pos/guestProfileOptions:mine": () => ({ dietary: null, pillow: null, occasion: null, messageLanguage: null, revision: 1, updatedAt: 1 }),
    "pos/guestPrivacy:deletionRequest": () => null,
    "commerce/stock:access": () => ({ read: true, lead: true }),
    "commerce/stock:openReportCount": () => 0,
  },
});

const branch = { id: "fxbranch-samui" as Id<"branches">, key: "koh-samui", name: "Koh Samui", slug: "koh-samui", state: "active" as const };
const access: StaffAccessView = {
  email: "ploy@auraliscove.co", role: "manager", pendingInvitation: null, companyScope: false, branches: [branch],
  marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: false, settings: false, bookings: true, services: true, customers: true,
    orders: true, chats: true, properties: true, roster: true, reports: true, marketing: false,
  },
};

function Part() {
  // The account page's own column (AccountShell): max-w-5xl with its side padding.
  if (part === "account") return <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6"><AccountSettings /></main>;
  // A campaign's coupon row (CampaignsView): the chip beside the benefit and the state badge.
  if (part === "coupon") return (
    <main className="p-4">
      <ul aria-label="Coupons" className="divide-y divide-border rounded-lg border border-border">
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
          <CouponChip code={layoutMode ? LONG.token : "SUMMER25"} />
          <span className="min-w-0 flex-1 text-muted-foreground">15% off</span>
        </li>
      </ul>
    </main>
  );
  return (
    <StaffAccessProvider access={access}>
      <AdminBranchProvider><main className="p-4"><StockActivityView /></main></AdminBranchProvider>
    </StaffAccessProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
    <ConfirmProvider><div className="min-h-dvh bg-background text-foreground"><Part /></div></ConfirmProvider>
  </IntlProvider>,
);
