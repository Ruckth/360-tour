import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import type { BodySpot } from "convex/shared/bodyMap";
import { visitClosed } from "convex/shared/visitSteps";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { formatDate } from "@/shared/format/dates";
import { CardShell } from "../health/ui/common";
import type { VisitCardProps } from "../types";
import BodyFigure from "./pieces/BodyFigure";
import BodyMap from "./pieces/BodyMap";
import MapWords from "./pieces/MapWords";
import { lastOf, useEarlier } from "./pieces/use-last";
import { useVisitWrite } from "./pieces/use-visit-write";
import { lockedWhile } from "../locked";

/** This visit's body map, or the last one until it is confirmed. Left out while the body step is on screen: it shows the same. */
function Card({ visit, customerId, permissions, shownStepId = visit.currentStepId }: VisitCardProps) {
  const current = useQuery(api.visits.care.current, { visit: visit.key });
  const earlier = useEarlier(visit, customerId, permissions);
  const save = useMutation(api.visits.care.saveMap);
  const { write, busy, error } = useVisitWrite(visit, customerId);
  const [draft, setDraft] = useState<{ from: string; spots: BodySpot[] } | null>(null);

  const saved = current?.map, last = earlier ? lastOf(earlier.visits).map : null;
  const from = JSON.stringify(saved?.mapped ? saved.spots : null);
  const base = saved?.mapped ? saved.spots : last?.map?.spots ?? [];
  const spots = draft?.from === from ? draft.spots : base;
  const changed = !!saved && draft?.from === from && JSON.stringify(draft.spots) !== JSON.stringify(base);
  const closed = visitClosed(visit.status);
  useUnsavedGuard(changed && !closed);

  const stepOpen = visit.steps.find((step) => step.id === shownStepId)?.kind === "body";
  if (stepOpen) return null;
  const shell = (body: React.ReactNode) => <CardShell title="Body map">{body}</CardShell>;
  if (!customerId) return shell(<p className="text-sm text-muted-foreground">Link a customer to mark the body map.</p>);
  if (!current || !earlier) return shell(<SkeletonRows label="Loading body map" rows={3} />);
  if (!saved) return shell(<p className="text-sm text-muted-foreground">You can’t see this.</p>);

  const source = saved.mapped ? "" : last ? `From ${formatDate(last.date)}${last.withName ? `, ${last.withName}` : ""}. Not confirmed today.` : "";

  if (closed) {
    return shell(
      <div className="grid min-w-0 gap-2">
        {source ? <p className="text-sm text-muted-foreground">{source}</p> : null}
        <MapWords spots={base} />
        <div className="grid max-w-md grid-cols-[repeat(2,minmax(0,1fr))] gap-2"><BodyFigure side="back" spots={base} /><BodyFigure side="front" spots={base} /></div>
      </div>,
    );
  }
  return shell(
    <div {...lockedWhile(busy)} className="grid min-w-0 gap-3">
      {source ? <p className="text-sm text-muted-foreground">{source}</p> : null}
      <BodyMap spots={spots} onChange={(next) => setDraft({ from, spots: next })} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {changed ? (
        <Button type="button" variant="secondary" className="min-h-11 justify-self-start" disabled={busy}
          onClick={() => void write({ spots }, (head) => save({ ...head, spots })).then((done) => { if (done) setDraft(null); })}>
          {busy ? "Saving…" : "Save body map"}
        </Button>
      ) : null}
    </div>,
  );
}

export default function BodyMapCard(props: VisitCardProps) {
  // Without the switch nothing is shown or asked for.
  return props.permissions.includes("treat") ? <Card key={`${props.visit.key}:${props.customerId ?? ""}`} {...props} /> : null;
}
