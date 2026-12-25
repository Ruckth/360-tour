import { api } from "convex/_generated/api";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { CARD_IDS, VISIT_CARDS } from "convex/shared/visitActivities";
import type { Id } from "convex/_generated/dataModel";
import { Check, ChevronRight, Eye, Minus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { contactLabel, initials } from "@/components/admin/customers/customer-ui";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import VisitPreview from "../page/VisitPreview";
import { nameOf, type Person } from "./people";

const REACH = { none: "Opens no customer", today: "Opens customers with a visit today", everyone: "Opens every customer" } as const;

/**
 * What this person gets, as the server answers it for them (visits/access:seeAs): where they start, whose
 * page they can open, and what is on it. Reads only, and never their sign-in.
 */
export default function SeeAsPanel({ person, onClose }: { person: Person; onClose: () => void }) {
  const name = nameOf(person);
  const { data, status } = useQueryStatus(api.visits.access.seeAs, useForToday({ grantId: person.grantId }));
  // Health cards need health records on for the shop too.
  const health = useStaffAccess().customerSwitches?.health === true;
  /** One of their customers, opened as they get it. */
  const [opened, setOpened] = useState<Id<"customers"> | null>(null);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent panel className="content-start max-md:max-h-[92dvh] md:w-[34rem]" data-testid="see-as">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">The page as {name}</DialogTitle>
          <DialogDescription>What {name} sees right now. Changes you save show here at once.</DialogDescription>
        </DialogHeader>
        <p className="flex min-w-0 items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
          <Eye aria-hidden className="size-4 shrink-0" /><span className="min-w-0">Only for looking. You are still signed in as yourself, and nothing here can be changed.</span>
        </p>
        {status === "pending" ? <SkeletonRows label={`Loading what ${name} sees`} rows={5} />
          : status === "error" ? <p role="alert" className="text-sm text-destructive">Couldn’t load what {name} sees. Close this and try again.</p>
          : data === null ? <p role="status" className="text-sm text-muted-foreground">{name} no longer has access, so they see nothing.</p>
          : opened ? <CustomerPage grantId={person.grantId} customerId={opened} name={name} onBack={() => setOpened(null)} />
          : <div className="grid min-w-0 gap-5">
            <Part title="Where they start">
              <Row on={data.reach !== "none" || data.checkout}>{data.checkout ? (data.role === "manager" ? "Today" : "Checkout") : data.reach === "none" ? "Nothing opens" : "Customers"}</Row>
              <Row on={data.checkout}>{data.checkout ? "Has Checkout" : "No Checkout, orders or receipts"}</Row>
              <Row on={data.reach !== "none"}>{REACH[data.reach]}</Row>
            </Part>
            {data.reach === "none" ? null : (
              <Part title="Today’s customers for them">
                {data.customers.length === 0 ? <li className="py-2 text-sm text-muted-foreground">No customers today.</li> : data.customers.map((customer) => (
                  <li key={customer.id} className="min-w-0">
                    <button type="button" className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-sm py-1.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setOpened(customer.id)}>
                      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold">{initials(customer.name)}</span>
                      <span className="min-w-0 flex-1 text-sm"><span className="block font-medium [overflow-wrap:anywhere]">{customer.name}</span><span className="block text-xs text-muted-foreground">{contactLabel(customer.contact)}</span></span>
                      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                ))}
                {data.more ? <li className="py-2 text-xs text-muted-foreground">And more.</li> : null}
              </Part>
            )}
            {data.reach === "none" ? null : (
              <Part title="On a customer’s page">
                {CARD_IDS.map((id) => {
                  const { label, need } = VISIT_CARDS[id];
                  return <Row key={id} on={need === null || data.permissions.includes(need) && (health || need !== "healthSee")}>{label}</Row>;
                })}
                <Row on={data.permissions.includes("money")}>Money tab</Row>
              </Part>
            )}
            {data.reach === "none" ? null : (
              <Part title="What they can do">
                {CUSTOMER_PERMISSION_GROUPS.flatMap((group) => group.permissions).map(({ key, label }) => <Row key={key} on={data.permissions.includes(key)}>{label}</Row>)}
              </Part>
            )}
          </div>}
        <div className="flex justify-end"><Button variant="outline" onClick={onClose}>Stop looking</Button></div>
      </DialogContent>
    </Dialog>
  );
}

function CustomerPage({ grantId, customerId, name, onBack }: { grantId: Person["grantId"]; customerId: Id<"customers">; name: string; onBack: () => void }) {
  const { data, status } = useQueryStatus(api.visits.access.seeAsPage, useForToday({ grantId, customerId }));
  return (
    <div className="grid min-w-0 gap-3">
      <Button type="button" variant="ghost" className="min-h-11 justify-self-start" onClick={onBack}>Back to their list</Button>
      {status === "pending" ? <SkeletonRows label={`Loading what ${name} sees`} rows={5} />
        : status === "error" ? <p role="alert" className="text-sm text-destructive">Couldn’t load what {name} sees. Close this and try again.</p>
        : data.kind === "closed" ? <p role="status" className="text-sm">You can’t open this customer’s page yourself.</p>
        : <VisitPreview data={data.page} permissions={data.permissions} />}
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-1">
      <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
      <ul className="min-w-0 divide-y divide-border border-y border-border">{children}</ul>
    </section>
  );
}

/** Shown or not, in words for screen readers and with an icon, never by colour alone. */
function Row({ on, children }: { on: boolean; children: ReactNode }) {
  const Icon = on ? Check : Minus;
  return (
    <li className={cn("flex min-h-9 min-w-0 items-center gap-2 py-1.5 text-sm", !on && "text-muted-foreground")}>
      <Icon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{children}<span className="sr-only">{on ? "" : " (not for them)"}</span></span>
    </li>
  );
}
