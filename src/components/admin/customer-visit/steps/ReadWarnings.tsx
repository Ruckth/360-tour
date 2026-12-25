import { api } from "convex/_generated/api";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { warningLine } from "convex/shared/visitAnswers";
import { useMutation } from "convex/react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import type { VisitData } from "../types";
import { changeOf, useStepFrame, useVisitAction } from "./frame";

type Props = { visit: VisitData; permissions: readonly CustomerPermission[] };

/** The Yes answers of this visit nobody has read yet, each in its own words. */
export function NewWarnings({ visit, permissions }: Props) {
  // The words of a health answer are sent once the reading of them is on record.
  const openHealth = useMutation(api.visits.health.open);
  const closed = permissions.includes("healthSee") && visit.newWarnings.some((warning) => warning.detail === null) ? visit.customerId : null;
  const newest = visit.newWarnings.map((warning) => warning.answerId).join();
  useEffect(() => {
    // Refused (records off, or no consent): the warning's own line says enough.
    if (closed) void openHealth({ customerId: closed }).catch(() => {});
  }, [closed, newest, openHealth]);
  // One set of answers can hold more than one Yes, and two sets the same: only the place tells them apart.
  return visit.newWarnings.map((warning, index) => <p key={index} className="min-w-0 break-words">{warningLine(warning)}</p>);
}

/** On a running treatment: what was answered before it began and nobody read. It can't be finished before somebody who treats has. */
export default function ReadLate({ visit, permissions }: Props) {
  const confirm = useMutation(api.visits.visit.confirmRead);
  const { notify } = useStepFrame();
  const { busy, error, run } = useVisitAction();
  if (visit.status !== "in_service" || !visit.newWarnings.length) return null;
  const read = visit.newWarnings.map((warning) => warning.answerId);
  async function press() {
    if (await run(`read ${read.join()}`, (operationKey) => confirm({ ...changeOf(visit, operationKey), read }))) notify("Marked as read.");
  }
  return (
    <div role="group" aria-label="Answered before the start" className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive p-3 text-sm font-medium">
      <div className="grid min-w-0 gap-1">
        <NewWarnings visit={visit} permissions={permissions} />
        <p className="font-normal text-muted-foreground">Answered before the start, and nobody has read it yet.</p>
        <p role="alert" className="text-destructive empty:hidden">{error}</p>
      </div>
      {permissions.includes("treat") ? <Button type="button" className="min-h-11" disabled={busy} onClick={() => void press()}>I’ve read it</Button> : null}
    </div>
  );
}
