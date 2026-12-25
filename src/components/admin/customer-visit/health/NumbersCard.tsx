import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CompareButton } from "../views/CompareHost";
import { useRememberedView } from "../views/remember-view";
import type { VisitCardProps } from "../types";
import { CardShell, HealthGate, healthHidden, HealthResults, RecordsComing, useRecordsOpen, useReturnFocus, type HealthResult } from "./ui/common";
import HealthEntry from "./HealthEntry";
import { NUMBER_VIEWS, Numbers } from "./ui/NumbersViews";

/** Numbers over time. */
export default function NumbersCard(props: VisitCardProps) {
  const { customerId, permissions, visit, view: opensAs } = props;
  const [view, setView] = useRememberedView("nums", NUMBER_VIEWS.map(([id]) => id), opensAs);
  const [adding, setAdding] = useState<{ kind: "vitals" | "scan"; replaces?: HealthResult } | null>(null);
  const add = permissions.includes("healthAdd");
  const { root: focusRoot, remember } = useReturnFocus(adding !== null);
  const open = useRecordsOpen(customerId, permissions);
  if (healthHidden(permissions)) return null;
  if (!open) return open === undefined ? <RecordsComing /> : null;
  return (
    <div ref={focusRoot} className="contents">
    <CardShell title="Numbers over time" actions={add && customerId && !adding ? (
      <>
        <Button size="sm" variant="outline" data-focus="vitals" onClick={() => { remember("vitals"); setAdding({ kind: "vitals" }); }}>Add vital signs</Button>
        <Button size="sm" variant="outline" data-focus="scan" onClick={() => { remember("scan"); setAdding({ kind: "scan" }); }}>Add body scan</Button>
      </>
    ) : null}>
      <HealthGate customerId={customerId} permissions={permissions}>
        {() => adding ? (
          <HealthEntry ask={false} kind={adding.kind} replaces={adding.replaces} customerId={customerId} visit={visit} permissions={permissions} onDone={() => setAdding(null)} onCancel={() => setAdding(null)} />
        ) : (
          <HealthResults customerId={customerId!} permissions={permissions}>
            {(data) => <Numbers data={data} view={view} setView={setView} customerId={customerId!} add={add} tools={<CompareButton card="nums" />}
              correct={(result) => { remember(result.id); setAdding({ kind: result.kind as "vitals" | "scan", replaces: result }); }} />}
          </HealthResults>
        )}
      </HealthGate>
    </CardShell>
    </div>
  );
}
