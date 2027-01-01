import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import type { VisitCardProps } from "../types";
import { CardShell, day, HealthGate, healthHidden, HealthResults, RecordsComing, RULE_WORDS, useRecordsOpen, useReturnFocus, type HealthData, type HealthStatus } from "./ui/common";
import HealthEntry from "./HealthEntry";
import { RULE_LABEL } from "./ReviewForm";
import { lazyPart } from "../load/lazy-part";

const ConsentPanel = lazyPart(() => import("./ConsentPanel"));
const SharePanel = lazyPart(() => import("./SharePanel"));

/** The doctor's plan, what the customer may see of it, and their agreement. */
export default function PlanCard({ customerId, permissions, visit }: VisitCardProps) {
  const [writing, setWriting] = useState<{ correct?: boolean } | null>(null);
  const [sharing, setSharing] = useState(false);
  const add = permissions.includes("healthAdd");
  const { root: focusRoot, remember } = useReturnFocus(writing !== null);
  const open = useRecordsOpen(customerId, permissions);
  const standing = useQuery(api.visits.health.standing, customerId && !healthHidden(permissions) ? { customerId } : "skip");
  if (healthHidden(permissions)) return null;
  // A doctor's rule runs with or without the records: it stays on screen, alone.
  if (!open) {
    if (open === undefined || (customerId && !standing)) return <RecordsComing />;
    return standing?.rules.length ? <CardShell title="Doctor’s plan"><RulesNow standing={standing} /></CardShell> : null;
  }
  return (
    <div ref={focusRoot} className="contents">
    <CardShell title="Doctor’s plan" actions={add && customerId && !writing ? <Button size="sm" variant="ghost" data-focus="write" onClick={() => { remember("write"); setWriting({}); }}>Write review</Button> : null}>
      {standing && !writing ? <RulesNow standing={standing} /> : null}
      <HealthGate customerId={customerId} permissions={permissions} ask>
        {(status: HealthStatus) => writing ? (
          <HealthEntry ask={false} kind="review" correct={writing.correct} customerId={customerId} visit={visit} permissions={permissions} onDone={() => setWriting(null)} onCancel={() => setWriting(null)} />
        ) : (
          <div className="grid gap-3">
            <HealthResults customerId={customerId!} permissions={permissions}>
              {(data: HealthData) => (
                <>
                  {data.review ? (
                    <div className="grid gap-1 text-sm">
                      <p className="whitespace-pre-wrap font-medium [overflow-wrap:anywhere]">{data.review.summary}</p>
                      <p className="text-muted-foreground">
                        {data.review.by}, {day(data.review.date)}. The review said: {RULE_LABEL[data.review.massageRule].toLowerCase()}.
                        {data.review.nextCheckMonths ? ` Next check in ${data.review.nextCheckMonths} month${data.review.nextCheckMonths === 1 ? "" : "s"}.` : ""}
                      </p>
                      {add ? <Button size="sm" variant="ghost" className="justify-self-start" data-focus="correct" onClick={() => { remember("correct"); setWriting({ correct: true }); }}>Correct this review</Button> : null}
                    </div>
                  ) : <p className="text-sm text-muted-foreground">No review yet.</p>}
                  {add && (data.results.length || data.review) ? (
                    <Button size="sm" variant="ghost" className="-ml-3 justify-self-start" onClick={() => setSharing(true)}>Results link for the customer</Button>
                  ) : null}
                  {sharing ? <Suspense fallback={null}><SharePanel customerId={customerId!} data={data} onClose={() => setSharing(false)} /></Suspense> : null}
                </>
              )}
            </HealthResults>
            <Suspense fallback={null}><ConsentPanel customerId={customerId!} status={status} permissions={permissions} /></Suspense>
          </div>
        )}
      </HealthGate>
    </CardShell>
    </div>
  );
}

/** What runs now, whoever set it: a review's words are beside it, but they are not the rule. */
function RulesNow({ standing }: { standing: FunctionReturnType<typeof api.visits.health.standing> }) {
  return (
    <div role="group" aria-label="Rules now" className="grid gap-1 text-sm">
      {standing.rules.length ? standing.rules.map((rule) => (
        <p key={rule.id}>
          <b>Now: {RULE_WORDS[rule.rule]}</b>
          <span className="text-muted-foreground"> · set by {rule.by}, {day(rule.from)}{rule.until ? ` until ${day(rule.until)}` : ""}</span>
        </p>
      )) : <p className="text-muted-foreground">No treatment rule now.</p>}
    </div>
  );
}
