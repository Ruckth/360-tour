import type { api } from "convex/_generated/api";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { VISIT_CARDS } from "convex/shared/visitActivities";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { staffTime } from "@/shared/format/dates";
import Stepper, { stateWord } from "./Stepper";
import { day } from "./VisitHeader";
import { visitTabsFor } from "./visit-url";
import { visitBadge } from "./visit-status";

type Props = {
  /** visits/visit:open as the server answers it FOR THAT PERSON. Nothing here reads as the one looking. */
  data: FunctionReturnType<typeof api.visits.visit.open>;
  /** That person's switches. */
  permissions: readonly CustomerPermission[];
};

/**
 * The visit page as someone else gets it, for looking only ("See the page as"): their tabs, header, steps
 * and cards. No card loads its content, because a card reads as the person signed in.
 */
export default function VisitPreview({ data, permissions }: Props) {
  const { visit, customer, warnings } = data;
  const [picked, setPicked] = useState<string | null>(null);
  if (!visit) return <p className="text-sm text-muted-foreground">No visit to show.</p>;
  const shown = visit.steps.find((step) => step.id === (picked ?? visit.currentStepId));
  const when = visit.start === null ? day(visit.date) : `${day(visit.date)}, ${staffTime(visit.start)}`;
  const tabs = visitTabsFor(permissions);
  return (
    <div className="grid min-w-0 content-start gap-3">
      <ul aria-label="Their tabs" className="flex flex-wrap gap-4 border-b border-border pb-2 text-sm">
        {tabs.map((tab) => <li key={tab.id}>{tab.label}</li>)}
      </ul>
      <div className="grid gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 text-lg font-semibold break-words">{customer?.name ?? "No customer linked"}</h2>
          <StatusBadge {...visitBadge(visit)} />
        </div>
        <p className="text-sm text-muted-foreground">{[visit.what, when, visit.withName && `with ${visit.withName}`, visit.place].filter(Boolean).join(" · ")}</p>
        {warnings ? <p className="text-sm font-medium">{warnings === 1 ? "1 warning" : `${warnings} warnings`}</p> : null}
      </div>
      <Stepper steps={visit.steps} currentId={visit.currentStepId} shownId={shown?.id ?? null} onPick={setPicked} />
      {shown ? (
        <p className="rounded-lg border border-border p-3 text-sm">
          {`${shown.label}: ${stateWord(shown, visit.currentStepId) || "To do"}. ${shown.mine ? "They can do it." : "Someone else does it."}`}
        </p>
      ) : null}
      {visit.cards.length ? (
        <ul aria-label="Their cards" className="min-w-0 divide-y divide-border border-y border-border text-sm">
          {visit.cards.map((card) => <li key={card.id} className="py-2">{VISIT_CARDS[card.id].label}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
