import { api } from "convex/_generated/api";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useMutation } from "convex/react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import type { VisitData } from "../types";
import { statusChangeOf, useStepFrame, useVisitAction } from "./frame";

/** An activity with no treatment step has nothing that finishes it: offered once the last step is behind. */
export default function FinishVisit({ visit, permissions }: { visit: VisitData; permissions: readonly CustomerPermission[] }) {
  const finish = useMutation(api.visits.visit.finish);
  const { bar, notify } = useStepFrame();
  const { busy, error, run } = useVisitAction();
  if (visit.status !== "in_service" || !permissions.includes("treat") || !bar
    || visit.steps.some((step) => step.kind === "run" || step.kind !== "pay" && step.state === "open")) return null;
  async function press() {
    if (await run("finish", (operationKey) => finish(statusChangeOf(visit, operationKey)))) notify(`${visit.activityName} finished.`);
  }
  return createPortal(
    <>
      <p role="alert" className="min-w-0 text-sm text-destructive empty:hidden">{error}</p>
      <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void press()}>{`Finish ${visit.activityName.toLowerCase()}`}</Button>
    </>,
    bar,
  );
}
