import type { Id } from "convex/_generated/dataModel";
import { CUSTOMER_PERMISSIONS, type CustomerPermission } from "convex/shared/customerPermissions";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import BloodTestCard from "@/components/admin/customer-visit/health/BloodTestCard";
import ConsentNotice from "@/components/admin/customer-visit/health/ConsentNotice";
import NumbersCard from "@/components/admin/customer-visit/health/NumbersCard";
import PlanCard from "@/components/admin/customer-visit/health/PlanCard";
import ScanCard from "@/components/admin/customer-visit/health/ScanCard";
import WarningsPanel from "@/components/admin/customer-visit/health/WarningsPanel";
import type { VisitCardProps, VisitData } from "@/components/admin/customer-visit/types";
import { GuestResults } from "@/components/results/GuestResults";
import { Button } from "@/components/ui/button";
import type { Locale } from "@/i18n/routing";
import { loadHealthMessages } from "@/lib/health-messages";
import en from "../../messages/en.json";
import { VISIT_PEOPLE, VISIT_SWITCHES, type VisitGrant, type VisitPerson, type VisitSwitches } from "../support/visit-people";
import { signInAs } from "./clerk-mock";
import { serveCustomerFiles } from "./customer-file-route";
import { enableLiveNavigation } from "./navigation-mock";
import { openFixtureDatabase } from "./stock-transport";
import "@/app.css";

/*
 * The health cards of the customer visit page and the customer's results page, on the customer visit fixture's
 * database, about the invented customer Somchai, without the admin shell (the visit page that holds them comes
 * with its own part). Query parameters: as=doctor (tests/support/visit-people.ts),
 * switches=health (on: the page without health records). `window.healthFixture.results(secret, locale)` shows the
 * results page on the same database, `.cards(person)` the cards again.
 */
const params = new URLSearchParams(location.search);
const askedSwitches = params.get("switches") ?? "health";
const switches = Object.hasOwn(VISIT_SWITCHES, askedSwitches) ? askedSwitches as VisitSwitches : "health";
const asked = params.get("as");
const start: VisitPerson = asked && asked in VISIT_PEOPLE ? asked as VisitPerson : "doctor";
enableLiveNavigation({ paths: true });

function Cards({ customerId, permissions }: { customerId: Id<"customers">; permissions: readonly CustomerPermission[] }) {
  const [warnings, setWarnings] = useState(false);
  const props: VisitCardProps = { customerId, permissions, visit: { key: "" } as VisitData };
  // What the visit page mounts above its steps, for a visit with these cards.
  const health = { key: "", today: true, cards: [{ id: "nums" }], steps: [] } as unknown as VisitData;
  return (
    <main className="grid min-w-0 gap-4 p-4">
      <Button className="justify-self-start" variant="outline" onClick={() => setWarnings(true)}>Warnings</Button>
      <ConsentNotice visit={health} customerId={customerId} permissions={permissions} />
      <PlanCard {...props} />
      <NumbersCard {...props} />
      <ScanCard {...props} />
      <BloodTestCard {...props} />
      {warnings ? <WarningsPanel {...props} onClose={() => setWarnings(false)} /> : null}
    </main>
  );
}

async function main() {
  const database = await openFixtureDatabase<VisitPerson>("visit", { switches }, start);
  serveCustomerFiles(database.callAsPerson, database.refresh);
  const customerId = (database as unknown as { customers: Record<string, Id<"customers">> }).customers.somchai;
  const root = createRoot(document.getElementById("root")!);
  function cards(person: VisitPerson) {
    const grant: VisitGrant = VISIT_PEOPLE[person];
    database.signIn(person);
    signInAs(grant.email);
    root.render(
      <IntlProvider key={person} locale="en" timeZone="Asia/Bangkok" messages={en}>
        <ConfirmProvider><Cards customerId={customerId} permissions={grant.role === "owner" ? CUSTOMER_PERMISSIONS : grant.access ?? []} /></ConfirmProvider>
      </IntlProvider>,
    );
  }
  async function results(token: string, locale: Locale) {
    const messages = await loadHealthMessages(locale);
    root.render(<IntlProvider key={`results-${locale}`} locale={locale} timeZone="Asia/Bangkok" messages={en}><GuestResults token={token} locale={locale} messages={messages} /></IntlProvider>);
  }
  /** A colleague's hand-written "ask the doctor first", while a form is open. */
  const hold = () => database.write("visits/warnings:open", { customerId, text: "", sensitivity: "care", rule: "hold", operationKey: crypto.randomUUID() });
  Object.assign(window, { healthFixture: { cards, results, hold } });
  cards(start);
}
void main();
