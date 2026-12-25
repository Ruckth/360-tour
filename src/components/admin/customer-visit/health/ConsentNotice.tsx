import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { HEALTH_CARD_FORMS } from "convex/shared/visitAnswers";
import { useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { lazyPart } from "../load/lazy-part";
import type { VisitData } from "../types";

const AskSheet = lazyPart(() => import("./ConsentPanel"), "AskSheet", { waiting: () => null });

const HEALTH_CARDS = ["nums", "scan", "lab", "plan"];
/** A visit where something about health would be kept. */
export const aboutHealth = (visit: VisitData) => visit.cards.some((card) => HEALTH_CARDS.includes(card.id))
  || visit.steps.some((step) => step.formKey === "healthq" || !!step.formKey && HEALTH_CARD_FORMS.includes(step.formKey));

/** Who the notice is for: the others are never told whether there is an agreement. */
export const noticeAllowed = (permissions: readonly CustomerPermission[]) => permissions.includes("healthSee") || permissions.includes("healthAdd");

type Props = { customerId: Id<"customers">; permissions: readonly CustomerPermission[] };

function Notice({ customerId, permissions }: Props) {
  const status = useQuery(api.visits.health.status, { customerId });
  const [asking, setAsking] = useState(false);
  /** Asked from here: the notice says so once it is agreed, and the keyboard stays with it. */
  const [asked, setAsked] = useState(false);
  const done = useRef<HTMLParagraphElement>(null);
  const agreed = status?.consent?.state === "agreed";
  useEffect(() => {
    if (!asked || !agreed) return;
    const timer = window.setTimeout(() => done.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [asked, agreed]);
  if (!status?.on) return null;
  if (agreed) return asked ? <p ref={done} role="status" tabIndex={-1} className="text-sm font-medium">Agreement recorded. Health answers are kept now.</p> : null;
  return (
    <section aria-label="Health records agreement" className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-foreground p-4">
      <div className="grid min-w-0 gap-0.5 text-sm">
        <p className="font-semibold">{status.consent ? `${status.firstName} withdrew their agreement to keep health records` : `Ask ${status.firstName} before keeping health records`}</p>
        {permissions.includes("healthAdd") ? null : <p className="text-muted-foreground">Someone who adds health results records it.</p>}
      </div>
      {permissions.includes("healthAdd") ? <Button type="button" className="min-h-11" onClick={() => { setAsking(true); setAsked(true); }}>Ask the customer</Button> : null}
      {asking ? <AskSheet customerId={customerId} preferred={status.language} standing={status.consent?.id ?? null} canSign={permissions.includes("forms")} onClose={() => setAsking(false)} /> : null}
    </section>
  );
}

/** Asks for the agreement once, above the steps, before any health answer could be thrown away. */
export default function ConsentNotice({ visit, customerId, permissions }: { visit: VisitData; customerId: Id<"customers"> | null; permissions: readonly CustomerPermission[] }) {
  const allowed = noticeAllowed(permissions);
  return allowed && customerId && aboutHealth(visit) ? <Notice key={customerId} customerId={customerId} permissions={permissions} /> : null;
}
