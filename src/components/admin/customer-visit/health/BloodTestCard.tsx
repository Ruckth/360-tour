import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CompareButton } from "../views/CompareHost";
import { useRememberedView } from "../views/remember-view";
import type { VisitCardProps } from "../types";
import { CardShell, HealthGate, healthHidden, HealthResults, RecordsComing, useRecordsOpen, useReturnFocus, type HealthResult } from "./ui/common";
import HealthEntry from "./HealthEntry";
import { LAB_VIEWS, Reports } from "./ui/LabViews";

/** Blood test: the number, the range the lab printed, and the change. Nothing about what it means. */
export default function BloodTestCard(props: VisitCardProps) {
  const { customerId, permissions, visit, view: opensAs } = props;
  const [view, setView] = useRememberedView("lab", LAB_VIEWS.map(([id]) => id), opensAs);
  const [adding, setAdding] = useState<{ replaces?: HealthResult } | null>(null);
  const add = permissions.includes("healthAdd");
  const { root: focusRoot, remember } = useReturnFocus(adding !== null);
  const open = useRecordsOpen(customerId, permissions);
  if (healthHidden(permissions)) return null;
  if (!open) return open === undefined ? <RecordsComing /> : null;
  return (
    <div ref={focusRoot} className="contents">
    <CardShell title="Blood test" actions={add && customerId && !adding ? <Button size="sm" variant="outline" data-focus="add" onClick={() => { remember("add"); setAdding({}); }}>Add blood test</Button> : null}>
      <HealthGate customerId={customerId} permissions={permissions}>
        {() => adding ? (
          <HealthEntry ask={false} kind="lab" replaces={adding.replaces} customerId={customerId} visit={visit} permissions={permissions} onDone={() => setAdding(null)} onCancel={() => setAdding(null)} />
        ) : (
          <HealthResults customerId={customerId!} permissions={permissions}>
            {(data) => <Reports data={data} view={view} setView={setView} tools={<CompareButton card="lab" />} correct={add ? (replaces) => { remember("correct"); setAdding({ replaces }); } : undefined} />}
          </HealthResults>
        )}
      </HealthGate>
    </CardShell>
    </div>
  );
}
