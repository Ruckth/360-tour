import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { usePagePathname, useRouter } from "@/platform/navigation";
import { AdminShell } from "@/components/admin/AdminShell";
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import { branchStorageKeys } from "@/components/admin/branch/branch-selection";
import CheckoutProducts from "@/components/checkout/CheckoutProducts";
import { CountSheet } from "@/components/stock/CountSheet";
import { PurchaseOrderDetailView } from "@/components/stock/PurchaseOrderDetailView";
import { PurchaseRequestDetailView } from "@/components/stock/PurchaseRequestDetailView";
import { ConnectionStrip } from "@/components/global/ConnectionStrip";
import { StockActivityView } from "@/components/stock/StockActivityView";
import { StockBalancesView } from "@/components/stock/StockBalancesView";
import { StockCountsView } from "@/components/stock/StockCountsView";
import { StockExpansionView } from "@/components/stock/StockExpansionView";
import { StockProductsView } from "@/components/stock/StockProductsView";
import { StockPurchasingHubView } from "@/components/stock/StockPurchasingHubView";
import { StockSectionShell } from "@/components/stock/StockSectionNav";
import { StockValuationView } from "@/components/stock/StockValuationView";
import { SupplierReceiptDetailView } from "@/components/stock/SupplierReceiptDetailView";
import en from "../../messages/en.json";
import commerce from "../../messages/commerce/en.json";
import { STOCK_PEOPLE, type StockPerson, type StockScenario } from "../support/stock-people";
import { signInAs } from "./clerk-mock";
import { enableLiveNavigation, fixtureRouter } from "./navigation-mock";
import { openStockDatabase } from "./stock-transport";
import "@/app.css";

/*
 * Every Stock page, Today and Checkout's Products in the real admin shell, on a database of the app's own Convex functions
 * (tests/support/stock-backend.ts). Links open the next page in place and keep the database. Query parameters:
 *   path=/admin/today            the page, with its own search params encoded: /admin/stock/purchasing?tab=orders.
 *                                Any /admin/stock/... page, with the order, receipt, request and count pages
 *   as=lead                      who is signed in: owner, lead, receiver, requester, approver, buyer, or none
 *                                (no stock role); STOCK_PEOPLE
 *   till=1                       the signed-in person is a cashier, so Checkout shows the Stock line
 *   scenario=day                 a resort day with something waiting on every page; stocktake: 100 items, no count
 *                                open; empty: no products; lot-recount: day with a lot item flagged for a recount
 *   theme=dark                   the dark theme
 *   locale=ru                    the Stock words in another language
 * `window.stockFixture.as("buyer")` signs in someone else on the same database, starting on Today (or `href`);
 * `.locale("ru")` shows the same page in another language and `.refresh()` reads what is on screen again.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = (["day", "stocktake", "empty", "lot-recount"] as const satisfies readonly StockScenario[]).find((value) => value === params.get("scenario")) ?? "day";
const isPerson = (value: string | null): value is StockPerson => value !== null && value in STOCK_PEOPLE;
const asked = params.get("as");
const start: StockPerson = isPerson(asked) ? asked : "lead";
window.__fixtureProductionLinks = true;
enableLiveNavigation({ paths: true });

const STOCK_PAGES: Record<string, () => ReactNode> = {
  balances: () => <StockBalancesView />, counts: () => <StockCountsView />, activity: () => <StockActivityView />, valuation: () => <StockValuationView />,
  products: () => <StockProductsView />, purchasing: () => <StockPurchasingHubView />, expansion: () => <StockExpansionView />,
};
const DETAIL_PAGES: Record<string, (id: string) => ReactNode> = {
  "counts": (id) => <CountSheet key={id} sessionId={id as Id<"stockCountSessions">} />,
  "purchasing/orders": (id) => <PurchaseOrderDetailView orderId={id as Id<"purchaseOrders">} />,
  "purchasing/receipts": (id) => <SupplierReceiptDetailView receiptId={id as Id<"supplierReceipts">} />,
  "purchasing/requests": (id) => <PurchaseRequestDetailView key={id} requestId={id as Id<"purchaseRequests">} />,
};
const REDIRECTS: Partial<Record<string, "/admin/today" | "/admin/stock/balances">> = { "/admin": "/admin/today", "/admin/stock": "/admin/stock/balances" };

function StockPage({ path }: { path: string }) {
  const page = STOCK_PAGES[path] as (() => ReactNode) | undefined;
  if (page) return page();
  const slash = path.lastIndexOf("/");
  const detail = DETAIL_PAGES[path.slice(0, slash)] as ((id: string) => ReactNode) | undefined;
  return detail ? detail(path.slice(slash + 1)) : <NotHere />;
}
/** The till's Products pane, with the branches Checkout's access answer names. */
function TillProducts() {
  const access = useQuery(api.commerce.settings.getAccess, {});
  return access ? <CheckoutProducts branches={access.branches} busy={false} run={async () => false} onOpenOrder={async () => false} /> : null;
}
const NotHere = () => <p className="p-6 text-sm">This page is not part of the Stock fixture.</p>;

/** What the app's admin routes render for this path. */
function AdminPage() {
  const pathname = usePagePathname();
  const router = useRouter();
  const target = REDIRECTS[pathname];
  useEffect(() => {
    if (target) router.replace(target);
  }, [router, target]);
  if (target) return null;
  if (pathname === "/admin/today") return <AdminTodayView />;
  // The till's Products pane alone: the rest of Checkout has nothing to do with stock.
  if (pathname === "/admin/checkout") return <div className="@container mx-auto w-full max-w-5xl p-4"><TillProducts /></div>;
  // The section shell stays mounted from one Stock page to the next, as the layout route does.
  return pathname.startsWith("/admin/stock/") ? <StockSectionShell><StockPage path={pathname.slice("/admin/stock/".length)} /></StockSectionShell> : <NotHere />;
}

async function main() {
  const database = await openStockDatabase({ scenario, ...(params.has("till") ? { cashier: start } : {}) }, start);
  // For layout checks in the longer languages; only the Stock texts follow it.
  const textsIn = async (locale: string) => {
    const words = locale === "en" ? commerce : (await import(`../../messages/commerce/${locale}.json`) as { default: typeof commerce }).default;
    return { locale, messages: { ...en, ...words } };
  };
  let texts = await textsIn(params.get("locale") ?? "en");
  const root = createRoot(document.getElementById("root")!);
  let shown = start;
  function show(person: StockPerson) {
    shown = person;
    const email = STOCK_PEOPLE[person];
    signInAs(email);
    // Everyone has two branches; this device already works at the main one.
    const keys = branchStorageKeys(email);
    sessionStorage.setItem(keys.session, database.branchId);
    localStorage.setItem(keys.device, database.branchId);
    root.render(
      <IntlProvider key={`${person}:${texts.locale}`} locale={texts.locale} timeZone="Asia/Bangkok" messages={texts.messages}>
        <div data-fixture-ready="" data-signed-in={person} className="contents">
          <AdminShell><AdminPage /></AdminShell>
        </div>
        {/* As in the app, where staff pages carry no guest messages. */}
        <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{}}><ConnectionStrip /></IntlProvider>
      </IntlProvider>,
    );
  }
  const stockFixture = {
    branchId: database.branchId, otherBranchId: database.otherBranchId, refused: database.refused,
    as(person: StockPerson, href = "/admin/today") {
      flushSync(() => root.render(null));
      database.signIn(person);
      void fixtureRouter.replace(href, { ignoreBlocker: true });
      show(person);
    },
    refresh: () => database.refresh(),
    async locale(next: string) {
      texts = await textsIn(next);
      show(shown);
    },
  };
  Object.assign(window, { stockFixture });
  show(start);
}
void main();
