import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Disclosure } from "@/components/ui/disclosure";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { useStaffAccess } from "./staff-access";

type On = FunctionReturnType<typeof api.settings.settings.setupChecklist>["switchedOn"];

/** Finished features that are off: what the owner gets, and what it takes first. */
const FEATURES: readonly [on: (on: On) => boolean, name: string, gets: string, needs: string][] = [
  [(on) => on.customerVisit, "Customer visit page", "One page for everything about a guest’s visit.", "your own legal checks"],
  [(on) => on.customerVisit && on.healthRecords, "Health answers", "Save a guest’s health answers and results with the visit.", "the customer visit page, and your privacy wording"],
  [(on) => on.customerVisit && on.taxDocuments, "Tax papers", "Tax invoices, invoices and credit notes.", "the customer visit page, and your accountant’s check"],
  [(on) => on.customerVisit && on.customerErase, "Erase a customer", "Delete a guest’s personal details for good when they ask.", "the customer visit page"],
  [(on) => on.staffPay, "Staff pay", "Commission and tips worked out each month.", "your pay rules"],
  [(on) => on.affiliateProgramme, "Affiliate programme", "Commission for people who send you guests.", "your commission and payout terms"],
  [(on) => on.affiliateProgramme && on.guestInvites, "Guest invites", "A guest sends a friend an offer.", "the affiliate programme"],
  [(on) => on.partnerPortal, "Partner sign-in", "Partners see their own links and earnings.", "partners to invite"],
  [(on) => on.withholding, "Withholding tax", "Tax lines on partner statements, and 50 ทวิ certificates.", "your tax adviser’s check"],
  [(on) => on.askAi, "Ask AI chat", "Ask for a task in your own words here in the admin.", "an AI key"],
  [(on) => on.myTrip, "My trip links", "A guest opens their booking from a private link.", "your website address"],
  [(on) => on.receiptQr, "Receipt QR", "A guest scans a receipt to keep it on their phone.", "your website address"],
];

/** The owner's read-only list. It switches nothing: the switches are set where the website is run. */
export function NotSwitchedOn() {
  return useStaffAccess().capabilities.manageTeam ? <List /> : null;
}

function List() {
  const switchedOn = useKeptQuery(api.settings.settings.setupChecklist, {})?.switchedOn;
  if (!switchedOn) return null;
  const off = FEATURES.filter(([on]) => !on(switchedOn));
  if (!off.length) return null;
  return (
    <Disclosure label={`Not switched on (${off.length})`} data-testid="not-switched-on">
      <ul className="divide-y divide-border">
        {off.map(([, name, gets, needs]) => (
          <li key={name} className="py-2 wrap-anywhere">
            <span className="block font-medium">{name}</span>
            <span className="block text-xs text-muted-foreground">{gets} Needs {needs}.</span>
          </li>
        ))}
      </ul>
      <p className="pt-2 text-xs text-muted-foreground">The person who looks after your website switches these on.</p>
    </Disclosure>
  );
}
