import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { visitClosed } from "convex/shared/visitSteps";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { CardShell } from "../health/ui/common";
import type { VisitCardProps } from "../types";
import PressureScent from "./pieces/PressureScent";
import RuleLine from "./pieces/RuleLine";
import { useAskedChoices } from "./pieces/use-asked";
import { useEarlier } from "./pieces/use-last";
import { useVisitWrite } from "./pieces/use-visit-write";

/** Pressure and scent of this visit; each tap saves. Left out while the body step is on screen: it asks the same. */
function Card({ visit, customerId, permissions, shownStepId = visit.currentStepId }: VisitCardProps) {
  const current = useQuery(api.visits.care.current, { visit: visit.key });
  const earlier = useEarlier(visit, customerId, permissions);
  const save = useMutation(api.visits.care.savePreferences);
  const { write, busy, error } = useVisitWrite(visit, customerId);
  const shownKind = visit.steps.find((step) => step.id === shownStepId)?.kind;
  const asked = useAskedChoices(visit, shownKind === "run");
  if (shownKind === "body" || asked.size > 1) return null;
  const shell = (body: React.ReactNode) => <CardShell title="Pressure and scent">{body}</CardShell>;
  if (!customerId) return shell(<p className="text-sm text-muted-foreground">Link a customer first.</p>);
  if (!current || !earlier) return shell(<SkeletonRows label="Loading pressure and scent" rows={2} />);
  if (!current.map) return shell(<p className="text-sm text-muted-foreground">You can’t see this.</p>);
  return shell(
    <div className="grid min-w-0 gap-3">
      <RuleLine customerId={customerId} permissions={permissions} />
      <PressureScent choices={current.map} earlier={earlier.visits} busy={busy || visitClosed(visit.status)} hide={asked}
        onPick={(next, tapped) => {
          // A finished visit records what was done: only the tapped choice changes.
          const sent = visit.status === "completed" ? tapped : next;
          void write(sent, (head) => save({ ...head, ...sent }));
        }} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>,
  );
}

export default function PreferencesCard(props: VisitCardProps) {
  // Without the switch nothing is shown or asked for.
  return props.permissions.includes("treat") ? <Card key={`${props.visit.key}:${props.customerId ?? ""}`} {...props} /> : null;
}
