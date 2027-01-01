import type { CustomerLens } from "convex/shared/customerLens";
import { useId, type ReactNode } from "react";
import type { CustomerDetail, CustomerId } from "@/components/checkout/types";
import { CustomerHistory } from "@/components/checkout/CustomerDetails";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import type { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { ConsentCard } from "./ConsentCard";
import { CustomerInvites } from "./CustomerInvites";
import { CustomerChats } from "./CustomerLinks";
import { CustomerStays } from "./CustomerStays";
import { GuestAccountLink } from "./GuestAccountLink";
import { GuestSelfServiceCard } from "./GuestSelfServiceCard";
import { MembershipCard } from "./MembershipCard";
import { OccasionsCard } from "./Occasions";
import { TierCard } from "./TierCard";
import { Failure } from "./customer-parts";
import { TOUCH } from "./customer-ui";
import { ValueCard } from "./customer-value";
import { useState } from "react";

/** A Details section: no card border, divided from its neighbours by a hairline; a section that renders nothing leaves no gap. */
function Slot({ children }: { children: ReactNode }) {
  return <div className="py-5 first:pt-0 empty:hidden">{children}</div>;
}

function Guarded({ id, message, children, tone = "card" }: { id: string; message: string; children: ReactNode; tone?: "card" | "quiet" }) {
  return (
    <InlineErrorBoundary resetKey={id} message={message} renderFallback={(retry) => tone === "quiet" ? null : <Failure className="p-0" message={message} retry={retry} />}>
      {children}
    </InlineErrorBoundary>
  );
}

function Notes({ profile, readOnly, onEdit }: { profile: CustomerDetail; readOnly: boolean; onEdit: () => void }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid content-start gap-2">
      <h3 id={id} className="text-lg font-semibold">Notes</h3>
      <p className={cn("text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", !profile.notes && "text-muted-foreground")}>{profile.notes || "No notes yet."}</p>
      {readOnly ? null : <Button variant="link" className={cn("h-auto justify-self-start p-0", TOUCH)} onClick={onEdit}>{profile.notes ? "Edit notes" : "Add notes"}</Button>}
    </section>
  );
}

function History({ customerId }: { customerId: CustomerId }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="ghost" className="-ml-4 justify-self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide history" : "Show history"}</Button>
    {open ? (
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load customer history. Try again.">
        <CustomerHistory customerId={customerId} heading="h4" />
      </InlineErrorBoundary>
    ) : null}
  </>;
}

/**
 * The Details tab: today's cards as plain, divided sections (contact and notes, stays, occasions,
 * membership, value, consent, guest account, invites, chats, duplicates and history). The components are
 * the old cards; only their wrapper changed. A section the lens removes is not rendered.
 * `wide`: two columns on the full page; the quick view stays in one.
 */
export function ProfileDetails({ profile, lens, wide, merged, archived, toast, pending, onEdit, onMerge }: {
  profile: CustomerDetail; lens: CustomerLens; wide: boolean; merged: boolean; archived: boolean; toast: ReturnType<typeof useToast>;
  pending: boolean; onEdit: () => void; onMerge: () => void;
}) {
  const id = profile._id;
  const saved = (message: string) => toast.show(message);
  const left = <>
    {/* Someone who reads care notes without the contact reads these too, and doesn't change them. */}
    {lens.contact || profile.notes ? <Slot><Notes profile={profile} readOnly={merged || !lens.edit} onEdit={onEdit} /></Slot> : null}
    {lens.stays ? (
      <Slot>
        <Guarded id={id} message="Couldn't load this customer's stays.">
          <CustomerStays id="stays" customerId={id} canLink={!merged && !archived && lens.queues} readOnly={merged || !lens.queues} toast={toast} className="" />
        </Guarded>
      </Slot>
    ) : null}
    {merged || !lens.contact ? null : (
      <Slot><Guarded id={id} message="Couldn't load this customer's occasions."><OccasionsCard customerId={id} canEdit={lens.edit} className="" onSaved={saved} /></Guarded></Slot>
    )}
    {merged || !lens.due ? null : <Slot><Guarded id={id} message="Couldn't load this customer's membership."><MembershipCard customerId={id} /></Guarded></Slot>}
  </>;
  const right = <>
    {merged || !lens.money ? null : (
      <Slot>
        <Guarded id={id} message="Couldn't load this customer's value.">
          <ValueCard id="value" customerId={id} className="grid content-start gap-3" />
          <TierCard customerId={id} name={profile.name} className="mt-3 justify-self-start" />
        </Guarded>
      </Slot>
    )}
    {merged || !lens.consent ? null : (
      <Slot><Guarded id={id} message="Couldn't load this customer's marketing consent."><ConsentCard id="consent" customerId={id} canEdit={lens.edit} canGrant={!archived} className="" onSaved={saved} /></Guarded></Slot>
    )}
    {merged || !lens.wishes ? null : (
      <Slot><Guarded id={id} message="Couldn't load what this guest set in their account."><GuestSelfServiceCard id="guest-preferences" customerId={id} requests={lens.queues} className="" /></Guarded></Slot>
    )}
    {merged || !lens.contact ? null : <Slot><Guarded id={id} message="Couldn't load invites." tone="quiet"><CustomerInvites customerId={id} name={profile.name} /></Guarded></Slot>}
    {lens.chats ? <Slot><Guarded id={id} message="Couldn't load this customer's chats."><CustomerChats customerId={id} canLink={!merged && !archived} className="" onSaved={saved} /></Guarded></Slot> : null}
    {lens.contact || lens.merge ? (
      <Slot>
        <section id="history" aria-labelledby={`${id}-dup`} className="grid content-start gap-3">
          <h3 id={`${id}-dup`} className="text-lg font-semibold">Duplicates &amp; history</h3>
          {!merged && lens.queues ? <Guarded id={id} message="Couldn't load the guest sign-in."><GuestAccountLink customerId={id} /></Guarded> : null}
          {!merged && lens.merge ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">Same person saved twice? Merge archives this profile and moves its orders and stays to the one you keep.</p>
              <Button variant="ghost" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={pending} onClick={onMerge}>Merge into another profile</Button>
            </div>
          ) : null}
          {lens.contact ? <History customerId={id} /> : null}
        </section>
      </Slot>
    ) : null}
  </>;
  return (
    <div className={cn("grid items-start gap-x-10", wide && "lg:grid-cols-[repeat(2,minmax(0,1fr))]")}>
      <div className="divide-y divide-border">{left}</div>
      <div className={cn("divide-y divide-border", wide ? "max-lg:border-t max-lg:border-border max-lg:pt-5" : "border-t border-border pt-5")}>{right}</div>
    </div>
  );
}
