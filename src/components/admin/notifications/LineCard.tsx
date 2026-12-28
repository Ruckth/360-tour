import { api } from "convex/_generated/api";
import { LINE_PUSH_QUOTA_LOW_THRESHOLD } from "convex/shared/lineQuota";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import type { NotificationState } from "./StateCard";

type Setup = FunctionReturnType<typeof api.notifications.lineGuest.state>;
type Quota = FunctionReturnType<typeof api.notifications.lineGuest.quota>;

/** LINE for booking messages: what is set up, what is left this month, and what a guest does. The owner sets it up. */
export function LineCard({ state }: { state: NotificationState }) {
  const owner = useStaffAccess().capabilities.manageTeam;
  const ready = state.apps.find((app) => app.id === "line")?.ready ?? false;
  return (
    <Card role="region" aria-labelledby="line-card" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-4 sm:p-5 lg:p-6">
      <h3 id="line-card" className="-mb-3 text-lg font-semibold">LINE</h3>
      {owner
        ? <InlineErrorBoundary resetKey={String(ready)} message="Couldn't load how LINE is set up."><Owner state={state} /></InlineErrorBoundary>
        : <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">{ready ? "Set up." : "Not set up yet."}</span> Only the owner can set it up.</p>}
    </Card>
  );
}

function words(setup: Setup, state: NotificationState): [string, string] {
  if (setup.missing === "account") return ["Not set up yet.", "Our LINE account is not connected."];
  if (setup.missing === "line_id") return ["Not set up yet.", "Add the resort’s LINE ID under Settings › Business profile."];
  if (!state.config.allowed.line) return ["Set up, turned off.", "Switch LINE on under General rules."];
  if (!state.on) return ["Ready.", "Guests can ask for it once sending starts."];
  if (state.paused) return ["Paused.", "Nothing goes out until you resume."];
  if (!setup.allowed) return ["Ready.", "No guest message uses LINE yet."];
  return ["On.", "Guests can get booking messages on LINE."];
}

function Owner({ state }: { state: NotificationState }) {
  const setup = useQuery(api.notifications.lineGuest.state, {});
  if (!setup) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading how LINE is set up…</p>;
  const [title, next] = words(setup, state);
  return (
    <>
      <p className="text-sm text-muted-foreground" data-testid="line-state"><span className="font-medium text-foreground">{title}</span> {next}</p>
      {setup.ready ? (
        <>
          <Left />
          <p className="text-sm">Guests tap “Get updates on LINE” after booking and send the code. Those who booked in our LINE chat need do nothing.</p>
        </>
      ) : null}
    </>
  );
}

/** Asked of LINE once, when the card opens. */
function Left() {
  const ask = useAction(api.notifications.lineGuest.quota);
  const [quota, setQuota] = useState<Quota | null>(null);
  useEffect(() => {
    let gone = false;
    const show = (found: Quota) => { if (!gone) setQuota(found); };
    ask({}).then(show, () => show({ state: "unknown", left: null, limit: null }));
    return () => { gone = true; };
  }, [ask]);
  if (!quota) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Counting this month’s free messages…</p>;
  const { left, limit } = quota;
  if (quota.state !== "limited" || left === null || limit === null) {
    return <p className="text-sm" data-testid="line-quota">{quota.state === "unlimited" ? "No monthly limit on messages." : "LINE did not say how many free messages are left."}</p>;
  }
  if (left === 0) return <Alert variant="warning"><AlertDescription data-testid="line-quota">No free messages left this month. Messages go by the next app.</AlertDescription></Alert>;
  const words = `${left} of ${limit} free messages left this month.`;
  return left < limit * LINE_PUSH_QUOTA_LOW_THRESHOLD
    ? <Alert variant="warning"><AlertDescription data-testid="line-quota">Only {words}</AlertDescription></Alert>
    : <p className="text-sm" data-testid="line-quota">{words}</p>;
}
