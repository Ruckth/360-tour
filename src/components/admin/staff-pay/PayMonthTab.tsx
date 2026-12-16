import { PayRequests } from "./PayRequests";

/** Keep pending requests above the monthly summary. */
export function PayMonthTab() {
  return (
    <div className="grid gap-4">
      <PayRequests />
      <p className="text-sm text-muted-foreground">Coming soon.</p>
    </div>
  );
}
