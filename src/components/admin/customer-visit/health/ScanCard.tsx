import { CompareButton } from "../views/CompareHost";
import { useRememberedView } from "../views/remember-view";
import type { VisitCardProps } from "../types";
import { CardShell, HealthGate, healthHidden, HealthResults, RecordsComing, useRecordsOpen } from "./ui/common";
import { Muscle, SCAN_VIEWS } from "./ui/ScanViews";

/** Muscle by body part, from body scans. */
export default function ScanCard(props: VisitCardProps) {
  const { customerId, permissions, view: opensAs } = props;
  const [view, setView] = useRememberedView("scan", SCAN_VIEWS.map(([id]) => id), opensAs);
  const open = useRecordsOpen(customerId, permissions);
  if (healthHidden(permissions)) return null;
  if (!open) return open === undefined ? <RecordsComing /> : null;
  return (
    <CardShell title="Muscle by body part">
      <HealthGate customerId={customerId} permissions={permissions}>
        {() => <HealthResults customerId={customerId!} permissions={permissions}>{(data) => <Muscle data={data} view={view} setView={setView} tools={<CompareButton card="scan" />} />}</HealthResults>}
      </HealthGate>
    </CardShell>
  );
}
