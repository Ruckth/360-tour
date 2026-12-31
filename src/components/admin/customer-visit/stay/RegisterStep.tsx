import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { StayingGuests } from "@/components/admin/intake/StayingGuests";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import type { StepBodyProps } from "../types";
import { useFocusNextStep } from "./use-focus-next";

const note = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;

/**
 * The villa's own guest register, on this page: its permission, villa grants, retention and notice, and no
 * picture of a document is kept. The step is done when the register says every guest is registered.
 */
const RegisterStep: ComponentType<StepBodyProps> = ({ visit, onDone }) => {
  const state = useQuery(api.visits.stay.registrationState, { visit: visit.key });
  const stay = useQuery(api.visits.stay.details, { visit: visit.key });
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  useFocusNextStep();
  // Only the change to complete moves on: opening an already finished step stays on it.
  const wasComplete = useRef<boolean | null>(null);
  const complete = state?.complete;
  useEffect(() => {
    if (complete === undefined) return;
    if (complete && wasComplete.current === false) onDone();
    wasComplete.current = complete;
  }, [complete, onDone]);

  if (state === undefined || !stay) return <SkeletonRows label="Loading guest register" rows={2} />;
  if (!state || !state.needed) return note("This villa keeps no guest register.");
  return (
    <div className="grid min-w-0 gap-2">
      {state.canOpen ? (
        <InlineErrorBoundary resetKey={visit.key} message="Couldn’t load staying guests.">
          <StayingGuests
            key={state.propertyId}
            target={{ bookingId: state.bookingId, propertyId: state.propertyId }}
            villa={stay.place}
            reference={stay.reference}
            className="border-0 p-0 sm:p-0"
            onDirtyChange={setDirty}
          />
        </InlineErrorBoundary>
      ) : <>
        {note(state.complete ? `All guests are registered (${state.registered}).` : `${state.registered} of ${state.expected} guests registered.`)}
        {note("The owner or this villa’s manager registers the guests.")}
      </>}
    </div>
  );
};

export default RegisterStep;
