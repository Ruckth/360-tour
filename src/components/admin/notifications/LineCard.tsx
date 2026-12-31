import { api } from "convex/_generated/api";
import { LINE_PUSH_QUOTA_LOW_THRESHOLD } from "convex/shared/lineQuota";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { SetupRow } from "./SetupRow";
import type { NotificationState } from "./StateCard";

type Setup = FunctionReturnType<typeof api.notifications.lineGuest.state>;
type Quota = FunctionReturnType<typeof api.notifications.lineGuest.quota>;

/** LINE for booking messages: what is set up, what is left this month, and what a guest does. The owner sets it up. */
export function LineCard({ state }: { state: NotificationState }) {
  const owner = useStaffAccess().capabilities.manageTeam;
  const ready = state.apps.find((app) => app.id === "line")?.ready ?? false;
  return (
    <div role="region" aria-label="LINE" className="min-w-0 bg-card px-4 py-1 has-[[data-need]]:order-first sm:px-5">
      {owner
        ? <InlineErrorBoundary resetKey={String(ready)} message="Couldn't load how LINE is set up."><Owner state={state} /></InlineErrorBoundary>
        : <SetupRow title="LINE" state={ready ? "Set up" : "Not set up yet"}><p className="text-sm text-muted-foreground"><span className="sr-only">{ready ? "Set up." : "Not set up yet."} </span>Only the owner can set it up.</p></SetupRow>}
    </div>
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
  // Few or no free messages left, or LINE did not answer: the row opens so it is not missed.
  const [short, setShort] = useState(false);
  const found = setup ? words(setup, state) : null;
  return (
    <SetupRow title="LINE" need={setup?.missing === "line_id" || short} state={found ? found[0].replace(/\.$/, "") : "Loading…"}>
      {!setup || !found ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading how LINE is set up…</p> : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="line-state"><span className="sr-only">{found[0]} </span>{found[1]}</p>
          {setup.ready ? (
            <>
              <Left onShort={setShort} />
              <p className="text-sm">Guests tap “Get updates on LINE” after booking and send the code. Those who booked in our LINE chat need do nothing.</p>
            </>
          ) : null}
        </>
      )}
    </SetupRow>
  );
}

/** Asked of LINE once, when the card opens. */
function Left({ onShort }: { onShort: (short: boolean) => void }) {
  const ask = useAction(api.notifications.lineGuest.quota);
  const [quota, setQuota] = useState<Quota | null>(null);
  useEffect(() => {
    let gone = false;
    const show = (found: Quota) => {
      if (gone) return;
      setQuota(found);
      onShort(found.state === "unknown" || (found.state === "limited" && found.left !== null && found.limit !== null && found.left < found.limit * LINE_PUSH_QUOTA_LOW_THRESHOLD));
    };
    ask({}).then(show, () => show({ state: "unknown", left: null, limit: null }));
    return () => { gone = true; };
  }, [ask, onShort]);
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
