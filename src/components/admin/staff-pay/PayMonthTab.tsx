import { PayRequests } from "./PayRequests";

/** Stub: staff pay PR8 replaces it, keeping the requests (PR7) above the month. */
export function PayMonthTab() {
  return (
    <div className="grid gap-4">
      <PayRequests />
      <p className="text-sm text-muted-foreground">Coming soon.</p>
    </div>
  );
}
