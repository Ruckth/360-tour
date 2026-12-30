import type { Id } from "convex/_generated/dataModel";
import { Suspense, useEffect, useState, type ComponentProps } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { usePagePathname, usePageSearchParams, useRouter } from "@/platform/navigation";
import { withSearch } from "@/platform/href";
import FormFill from "@/components/admin/customer-visit/forms/FormFill";
import SettingsPage from "@/components/admin/customer-visit/settings/SettingsPage";
import { parseSettingsTab } from "@/components/admin/customer-visit/settings/settings-tabs";
import type { FormSaved } from "@/components/admin/customer-visit/types";
import { AdminBookingsView } from "@/components/admin/AdminBookingsView";
import { AdminShell } from "@/components/admin/AdminShell";
import HandOverGate from "@/components/admin/customer-visit/steps/hand-over/HandOverGate";
import { AdminBranchProvider } from "@/components/admin/branch/branch-context";
import VisitRoute from "@/components/admin/customer-visit/VisitRoute";
import VisitPreview from "@/components/admin/customer-visit/page/VisitPreview";
import { listScope } from "@/components/admin/customer-visit/list/parts/scope";
import VisitList from "@/components/admin/customer-visit/list/VisitList";
import BookAgain from "@/components/admin/customer-visit/contact/BookAgain";
import BookNextPanel from "@/components/admin/customer-visit/contact/BookNextPanel";
import ContactPanel from "@/components/admin/customer-visit/contact/ContactPanel";
import { parseVisitParams, parseVisitTab } from "@/components/admin/customer-visit/page/visit-url";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { AdminStaffBookingsView } from "@/components/admin/AdminStaffBookingsView";
import { AdminStaffTabs } from "@/components/admin/AdminStaffTabs";
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import { canOpenResortDesk } from "@/components/admin/admin-access";
import { isAdminStaffTab } from "@/components/admin/admin-routes";
import { branchStorageKeys } from "@/components/admin/branch/branch-selection";
import { ChatsView } from "@/components/admin/ChatsView";
import FilesCard from "@/components/admin/customer-visit/files/FilesCard";
import BloodTestCard from "@/components/admin/customer-visit/health/BloodTestCard";
import ConsentNotice from "@/components/admin/customer-visit/health/ConsentNotice";
import PlanCard from "@/components/admin/customer-visit/health/PlanCard";
import { CustomerProfile } from "@/components/admin/customers/CustomerProfile";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { ConnectionStrip } from "@/components/global/ConnectionStrip";
import { MarketingAccessGate } from "@/components/admin/marketing/MarketingAccess";
import { MarketingSectionNav } from "@/components/admin/marketing/MarketingSectionNav";
import { DashboardScreen } from "@/components/admin/marketing/dashboard/DashboardScreen";
import { ProfitabilityScreen } from "@/components/admin/profitability/ProfitabilityScreen";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { ManageTags } from "@/components/admin/customers/ManageTags";
import { TeamSettings } from "@/components/admin/TeamSettings";
import { customerPath, parseProfileTab, parseQuickView } from "@/components/admin/customers/customer-ui";
import { HotelSectionShell } from "@/components/admin/HotelSectionShell";
import { useStaffAccess } from "@/components/admin/staff-access";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { BackToCustomer } from "@/components/checkout/BackToCustomer";
import { orderPath } from "@/components/checkout/checkout-source";
import BillPapers from "@/components/admin/customer-visit/papers/BillPapers";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { UnfinishedErasures } from "@/components/admin/customers/EraseCustomer";
import { UnlessErased } from "@/components/admin/customers/PageLink";
import type { OrderId } from "@/components/checkout/types";
import en from "../../messages/en.json";
import commerce from "../../messages/commerce/en.json";
import { VISIT_PEOPLE, VISIT_SCENARIOS, VISIT_SWITCHES, type VisitPerson, type VisitSwitches } from "../support/visit-people";
import { signInAs } from "./clerk-mock";
import { client, notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { PapersPage } from "./customer-visit/papers-page";
import { enableLiveNavigation, fixtureRouter } from "./navigation-mock";
import { openFixtureDatabase } from "./stock-transport";
import { serveCustomerFiles } from "./customer-file-route";
import "@/app.css";

/*
 * The customer pages and everything staff use around them today (Today, Spa calendar, Hotel, Chats, Checkout,
 * receipts, Marketing's dashboard and Profitability) in the real admin shell, on a database of the app's own Convex functions (tests/support/visit-backend.ts)
 * holding invented customers. Links open the next page in place and keep the database. Query parameters:
 *   path=/admin/customers      the page, with its own search params encoded: /admin/customers?view=chase
 *   as=owner                   who is signed in: owner, nurse, doctor, therapist, frontdesk, manager, cashier
 *                              (tests/support/visit-people.ts)
 *   scenario=day               23 December 2026, 09:30, with today's visits; quiet: nothing booked today
 *   switches=off               the visit page's switches: off (today's pages), on, health, tax, all. Any but off
 *                              also gives nurse, doctor, therapist and front desk their lists (VisitGrant.access)
 *   reports=filled             Marketing's reports have added up every past sale
 *   theme=dark                 the dark theme
 *   path=/admin/customers/nicha the visit page (switches on) of a customer by first name; also
 *                              /admin/customers/visit/<key> for a visit without a linked customer
 *   shell=off                  the page without the admin shell, to look at a page by itself
 * Papers have no page of their own before the Money tab: path=/admin/papers/tom lists one customer's papers
 * and opens them in the panel; /admin/papers/guest?token= is what the customer's link shows.
 * `window.visitFixture.as("cashier")` signs in someone else on the same database; `.customers` holds the ids by
 * first name; `.refresh()` reads what is on screen again; `.refused` names every query the server refused.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = VISIT_SCENARIOS.find((value) => value === params.get("scenario")) ?? "day";
const askedSwitches = params.get("switches") ?? "off";
const switches = Object.hasOwn(VISIT_SWITCHES, askedSwitches) ? askedSwitches as VisitSwitches : "off";
const isPerson = (value: string | null): value is VisitPerson => value !== null && value in VISIT_PEOPLE;
const asked = params.get("as");
const start: VisitPerson = isPerson(asked) ? asked : "owner";
window.__fixtureProductionLinks = true;
enableLiveNavigation({ paths: true });

const NotHere = () => <p className="p-6 text-sm">This page is not part of the customer visit fixture.</p>;
const noDesk = <p role="status" className="p-6 text-sm text-muted-foreground">You don’t have access to this resort desk.</p>;

/** What admin.customers.settings.tsx renders. */
function Settings() {
  const search = usePageSearchParams();
  const tab = parseSettingsTab(search.get("tab"));
  const missing = <p className="p-6 text-sm">This page isn’t here.</p>;
  if (!useStaffAccess().customerSwitches?.visit) return missing;
  return <Suspense><SettingsPage tab={tab}>{missing}</SettingsPage></Suspense>;
}

/** How "See the page as" draws the page: /admin/see-as?who=<first name>, with the signed-in person's own answer. */
function SeeAsExample() {
  const search = usePageSearchParams();
  const mine = useQuery(api.visits.access.mine, {});
  const data = useQuery(api.visits.visit.open, { customerId: customerIds[search.get("who") ?? ""] as Id<"customers"> });
  return mine && data ? <div className="p-4"><VisitPreview data={data} permissions={mine.permissions} /></div> : null;
}

/** What admin.customers.$id.tsx renders. */
function Customer({ id }: { id: string }) {
  const search = usePageSearchParams();
  const router = useRouter();
  const visitPage = useStaffAccess().customerSwitches?.visit === true;
  const profile = <CustomerProfile key={id} customerId={id} tab={parseProfileTab(search.get("tab"))}
    onTab={(next) => router.replace(next === "transactions" ? customerPath(id) : withSearch(customerPath(id), `tab=${next}`), { scroll: false })} />;
  if (!visitPage) return profile;
  const params = parseVisitParams(Object.fromEntries(search));
  return <UnlessErased customerId={id} erased={profile}><VisitRoute customerId={id} tab={parseVisitTab(search.get("tab"))} {...params}>{profile}</VisitRoute></UnlessErased>;
}

/** The files card alone, until the Visit tab draws it: /admin/files-card?customer=<id>&visit=<key>. */
function FilesCardAlone() {
  const search = usePageSearchParams();
  const visit = { key: search.get("visit") ?? "", activityKey: "massage" } as ComponentProps<typeof FilesCard>["visit"];
  return <div className="p-4"><FilesCard visit={visit} customerId={search.get("customer") as Id<"customers">} permissions={["care", "photoSee", "photoAdd", "forms", "del", "openAll"]} /></div>;
}

/** The blood test card with the doctor's plan, until the Visit tab draws it: /admin/lab-card?customer=<id>. */
function LabCardAlone() {
  const search = usePageSearchParams();
  const mine = useQuery(api.visits.access.mine, {});
  if (!mine) return null;
  const props = { visit: { key: "", cards: [{ id: "lab" }], steps: [] } as unknown as ComponentProps<typeof BloodTestCard>["visit"], customerId: search.get("customer") as Id<"customers">, permissions: mine.permissions };
  return <div className="grid gap-4 p-4"><ConsentNotice {...props} /><PlanCard {...props} /><BloodTestCard {...props} /></div>;
}

/** The customers by first name, so a fixture address can name one. */
let customerIds: Record<string, string> = {};

/** shell=off: what the pages need from the admin shell, without its own gate. */
function Bare({ children }: { children: React.ReactNode }) {
  const access = useQuery(api.auth.staffAccess.myAccess, {});
  if (!access) return null;
  return <StaffAccessProvider access={access}><ConfirmProvider><AdminBranchProvider>{children}</AdminBranchProvider></ConfirmProvider></StaffAccessProvider>;
}

/** What admin.customers.index.tsx renders, for the parts of its address the recordings use. */
function Directory() {
  const search = usePageSearchParams();
  const view = search.get("view");
  const directory = <CustomersDirectory archived={view === "archived"} review={view === "review"} chase={view === "chase" ? "all" : undefined} qv={parseQuickView(search.get("qv") ?? undefined)} />;
  const visitPage = useStaffAccess().customerSwitches?.visit === true;
  return <><UnfinishedErasures />{visitPage ? <VisitList scope={listScope(Object.fromEntries(search))}>{directory}</VisitList> : directory}</>;
}

/** The Marketing pages. Profitability reads the router's own state, so it gets a router in memory. */
const profitability = createRouter({ routeTree: createRootRoute({ component: () => <ProfitabilityScreen /> }), history: createMemoryHistory() });
const MARKETING_PAGES: Partial<Record<string, () => React.ReactNode>> = { dashboard: () => <DashboardScreen />, profitability: () => <RouterProvider router={profitability} /> };

function Receipt({ orderId }: { orderId: string }) {
  const router = useRouter();
  return <><BackToCustomer orderId={orderId} /><ReceiptView orderId={orderId as OrderId} onNewSale={() => router.push("/admin/checkout", { ignoreBlocker: true })} onOpenOrder={(id) => router.push(orderPath(id as Id<"orders">))} /><BillPapers orderId={orderId as OrderId} /></>;
}

type ExampleVisit = { visit: string; revision: number; customerId: Id<"customers">; name: string; service: string };
type Extra = <T>(method: string, ...args: unknown[]) => Promise<T>;
let extra: Extra;

/**
 * How another part embeds FormFill (not a page of the app): `path=/admin/visit-form?who=Nicha&form=massageq`,
 * with `&handed=1&lang=th` for the customer, `&history=1` with an earlier answer and warnings. The visit comes from the database.
 */
function FormExample() {
  const search = usePageSearchParams();
  const mine = useQuery(api.visits.access.mine, {});
  const [visits, setVisits] = useState<ExampleVisit[]>();
  const [saved, setSaved] = useState<(FormSaved & { id: string }) | null>(null);
  const [closed, setClosed] = useState(false);
  const history = search.get("history") === "1";
  useEffect(() => {
    void extra<ExampleVisit[]>("visitsToday").then(async (rows) => {
      const person = rows.find((row) => row.name.startsWith(search.get("who") ?? ""))?.customerId;
      if (history && person) await extra("addHistory", person);
      setVisits(rows);
    });
    // Once: the page's parameters don't change while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!visits || !mine) return <p className="p-6 text-sm">Loading</p>;
  const visit = visits.find((row) => row.name.startsWith(search.get("who") ?? "")) ?? visits[0];
  if (!visit) return <p className="p-6 text-sm">No visit today.</p>;
  return (
    <div className="mx-auto grid w-full max-w-xl gap-3 px-4 py-4">
      <p className="text-sm text-muted-foreground">{visit.name}, {visit.service}</p>
      {closed ? <p role="status">Closed</p> : (
        <FormFill visitKey={visit.visit} visitRevision={saved?.visitRevision ?? visit.revision}
          formKey={search.get("form") ?? "massageq"} permissions={mine.permissions}
          handedOver={search.get("handed") === "1"} language={(search.get("lang") as MessageLanguage | null) ?? undefined}
          onDone={(id, result) => setSaved({ id, ...result })} onCancel={() => setClosed(true)} />
      )}
      {saved && <p data-testid="saved" className="text-sm">Saved. {saved.kept ? "Answers kept." : "Health answers not kept."} {saved.warningIds.length} warnings.</p>}
    </div>
  );
}

/** The contact and "Book next" panels, which the visit page's header opens: `path=/admin/visit-panel?who=Nicha&panel=book`. */
function PanelExample() {
  const search = usePageSearchParams();
  const mine = useQuery(api.visits.access.mine, {});
  const [visits, setVisits] = useState<ExampleVisit[]>();
  const [open, setOpen] = useState(true);
  useEffect(() => { void extra<ExampleVisit[]>("visitsToday").then(setVisits); }, []);
  const row = visits?.find((visit) => visit.name.startsWith(search.get("who") ?? ""));
  if (!row || !mine) return <p className="p-6 text-sm">Loading</p>;
  const visit = { key: row.visit } as ComponentProps<typeof BookAgain>["visit"];
  if (search.get("panel") === "again") return <div className="p-4"><BookAgain visit={{ ...visit, appointmentId: row.visit.slice(2) as Id<"appointments"> }} customerId={row.customerId} permissions={mine.permissions} onClose={() => setOpen(false)} /></div>;
  const close = () => setOpen(false);
  if (!open) return <p role="status">Closed</p>;
  return search.get("panel") === "book" ? <BookNextPanel visit={visit} customerId={row.customerId} onClose={close} /> : <ContactPanel customerId={row.customerId} onClose={close} />;
}

/** What the app's admin routes render for this path. NEW PAGES of the customer visit project go here. */
function AdminPage() {
  const pathname = usePagePathname();
  const router = useRouter();
  const access = useStaffAccess();
  useEffect(() => {
    if (pathname === "/admin") router.replace("/admin/today");
  }, [router, pathname]);
  const [, , section, id] = pathname.split("/");
  if (pathname === "/admin/today") return <AdminTodayView />;
  if (pathname === "/admin/files-card") return <FilesCardAlone />;
  if (pathname === "/admin/lab-card") return <LabCardAlone />;
  if (pathname === "/admin/checkout") return <AdminCheckoutPage />;
  if (pathname === "/admin/visit-form") return <FormExample />;
  if (pathname === "/admin/see-as") return <SeeAsExample />;
  if (pathname === "/admin/visit-panel") return <PanelExample />;
  if (section === "customers" && id === "settings") return <Settings />;
  if (pathname === "/admin/customers/tags") return <ManageTags />;
  if (pathname === "/admin/settings") return <div className="p-4 sm:p-6"><TeamSettings /></div>;
  if (section === "papers" && id) return <PapersPage id={id} />;
  if (section === "customers" && id === "visit") {
    const key = pathname.split("/")[4];
    return access.customerSwitches?.visit ? <VisitRoute customerId={null} visit={key}><NotHere /></VisitRoute> : <NotHere />;
  }
  if (section === "customers") return id ? <Customer id={customerIds[id] ?? id} /> : <Directory />;
  const marketing = section === "marketing" ? MARKETING_PAGES[id ?? ""] : undefined;
  if (marketing) return <MarketingAccessGate><MarketingSectionNav>{marketing()}</MarketingSectionNav></MarketingAccessGate>;
  if (section === "receipt" && id) return <Receipt orderId={id} />;
  if (pathname === "/admin/hotel") return canOpenResortDesk(access, "bookings") ? <HotelSectionShell><AdminBookingsView /></HotelSectionShell> : noDesk;
  if (section === "staff" && id && isAdminStaffTab(id)) return <AdminStaffTabs><AdminStaffBookingsView tab={id} /></AdminStaffTabs>;
  if (pathname === "/admin/chats") return canOpenResortDesk(access, "chats") ? <ChatsView /> : noDesk;
  return <NotHere />;
}

async function main() {
  const database = await openFixtureDatabase<VisitPerson>("visit", { scenario, switches }, start);
  extra = database.extra;
  if (params.get("reports") === "filled") { await extra("fillReports"); await extra("settle"); }
  serveCustomerFiles(database.callAsPerson, database.refresh);
  customerIds = (database as unknown as { customers: Record<string, string> }).customers;
  const root = createRoot(document.getElementById("root")!);
  function show(person: VisitPerson) {
    const { email } = VISIT_PEOPLE[person];
    signInAs(email);
    const keys = branchStorageKeys(email);
    sessionStorage.setItem(keys.session, database.branchId);
    localStorage.setItem(keys.device, database.branchId);
    root.render(
      <IntlProvider key={person} locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerce }}>
        <div data-fixture-ready="" data-signed-in={person} className="contents">
          {/* The root route puts the hand-over lock in front of every staff page; so does this. */}
          <HandOverGate>{params.get("shell") === "off" ? <Bare><AdminPage /></Bare> : <AdminShell><AdminPage /></AdminShell>}</HandOverGate>
        </div>
        {/* As in the app, where staff pages carry no guest messages. */}
        <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{}}><ConnectionStrip /></IntlProvider>
      </IntlProvider>,
    );
  }
  const visitFixture = {
    customers: (database as unknown as { customers: Record<string, string> }).customers,
    as(person: VisitPerson, href = "/admin/today") {
      flushSync(() => root.render(null));
      database.signIn(person);
      void fixtureRouter.replace(href, { ignoreBlocker: true });
      show(person);
    },
    refresh: () => database.refresh(),
    addReturning: (customerId: string) => database.extra("addReturning", customerId),
    addChat: (customerId: string) => database.extra("addChat", customerId),
    stored: () => database.extra("stored"),
    // The compare spec (customer-compare.spec.ts): a write as someone, and a query answered with made-up rows.
    run: (person: VisitPerson, name: string, args: Record<string, unknown>) => database.extra("runFixtureMutation", person, name, args).then(() => database.refresh()),
    answer: (name: string, value: unknown) => { registerFixtureFunctions({ queries: { [name]: () => value } }); notifyFixtureStore(); },
    /** The person signed in keeps only these switches, as when a colleague changes their list. */
    async mayOnly(customerPermissions: CustomerPermission[]) {
      const now: object = await client.query(api.auth.staffAccess.myAccess, {} as never);
      visitFixture.answer("auth/staffAccess:myAccess", { ...now, customerPermissions });
    },
    /** Today's visits with a linked customer, and a write as whoever is signed in: what another screen would do. */
    visitsToday: () => database.extra("visitsToday"),
    write: database.write,
    fillSellerTaxId: async () => { await database.extra("fillSellerTaxId"); await database.refresh(); },
    refused: database.refused,
    /** Data a page can't make through the app (tests/support/visit-backend.ts), then read the screen again. */
    async extra(method: "addErasable" | "addHistory" | "addManyVisits" | "addUnpaidStay" | "beginWalkIn", ...args: unknown[]) {
      const value = await database.extra(method, ...args);
      await database.refresh();
      return value;
    },
  };
  Object.assign(window, { visitFixture });
  show(start);
}
void main();
