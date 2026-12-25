import { Suspense, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import type { StepBodyProps } from "../types";
import HandOverButton from "./hand-over/HandOverButton";
import NotDone from "./NotDone";
import StepActions from "./StepActions";
import useStart from "./use-start";
import { lazyPart } from "../load/lazy-part";

const FormFill = lazyPart(() => import("../forms/FormFill"));

/**
 * Before the start, and the safety stop (D1): what is missing, "Answer now" first and "Start anyway" second.
 * A doctor's hold and a "Must answer" form have no way past. The server decides again on the tap.
 */
export default function StartStep(props: StepBodyProps) {
  const { visit, customerId, permissions, step } = props;
  const [answering, setAnswering] = useState<string | null>(null);
  const { questions, go, busy, error, unanswered, short, reading } = useStart(props, step.label);
  // What is asked on the step needs no notice and no panel of its own.
  const others = visit.missing.filter((form) => form.key !== visit.ask);
  const count = visit.missingCount - (visit.ask ? 1 : 0);
  const next = others[0];
  const blocks = visit.ask ? others.some((form) => form.mustAnswer) : visit.missingBlocks;
  const askBlocks = visit.missing.some((form) => form.key === visit.ask && form.mustAnswer);
  const stopped = visit.held || blocks;

  return (
    <div className="grid min-w-0 gap-3">
      {visit.unlinked ? <p className="rounded-lg border p-3 text-sm">No customer is linked, so warnings couldn’t be checked.</p> : null}
      {visit.held ? <p role="status" className="rounded-lg border border-destructive p-3 text-sm font-medium">Ask the doctor before treatment.</p> : null}
      {count ? (
        <div role="group" aria-label="Missing forms" className="grid gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300">
          <p className="font-medium"><NotDone forms={others} count={count} onOpen={customerId && permissions.includes("forms") ? setAnswering : undefined} /></p>
          {blocks ? <p>One of them must be filled in before starting.</p> : null}
        </div>
      ) : null}
      <div hidden={!!answering} className="grid min-w-0 gap-3 empty:hidden">{questions}</div>
      {answering && customerId ? (
        <Suspense fallback={<SkeletonRows label="Loading the form" rows={4} />}>
          <HandOverButton visit={visit.key} formKey={answering} customerId={customerId} />
          <FormFill visitKey={visit.key} booking={visit.booking} visitRevision={visit.revision} formKey={answering} permissions={permissions}
            onDone={() => setAnswering(null)} onCancel={() => setAnswering(null)} />
        </Suspense>
      ) : null}
      {answering ? null : (
        <StepActions error={error}>
          {!stopped && (count || short && !askBlocks && !reading) ? (
            <Button type="button" variant="outline" disabled={busy || unanswered > 0} onClick={() => void go({ anyway: true })}>{reading ? "Start with this warning" : "Start anyway"}</Button>
          ) : null}
          {count ? (
            next && customerId && permissions.includes("forms") ? <Button type="button" onClick={() => setAnswering(next.key)}>Answer now</Button> : null
          ) : (
            <Button type="button" disabled={busy || stopped || unanswered > 0} onClick={() => void go()}>{reading ? "Start with this warning" : step.button}</Button>
          )}
        </StepActions>
      )}
    </div>
  );
}
