import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { FocusFirst, HealthGate, useHealthData, type HealthData, type HealthResult } from "./ui/common";
import LabForm from "./LabForm";
import MeasureForm from "./MeasureForm";
import ReviewForm from "./ReviewForm";
import type { VisitData } from "../types";

/** The visit an entry is made on. */
export type EntryVisit = Pick<VisitData, "key" | "booking">;
export type HealthEntryProps = {
  kind: "vitals" | "scan" | "lab" | "review";
  customerId: Id<"customers"> | null;
  visit: EntryVisit;
  permissions: readonly CustomerPermission[];
  /** Results only: the one being corrected. */
  replaces?: HealthResult;
  /** Review only: put the latest one right. */
  correct?: boolean;
  /** False inside a card: the agreement is asked for in one place, the doctor's plan. */
  ask?: boolean;
  onDone: () => void;
  onCancel: () => void;
};

/**
 * Entry of vital signs, a body scan, a blood test or the doctor's review, in the page. Cards open it, and
 * so can a visit step for the forms `vitals`, `bodyscan` and `review`. It asks for the customer's
 * agreement first. Someone who may only add never gets an older number.
 */
export default function HealthEntry(props: HealthEntryProps) {
  return (
    <HealthGate customerId={props.customerId} permissions={props.permissions} ask={props.ask ?? true}>
      {(status) => !props.permissions.includes("healthAdd") ? <p className="text-sm text-muted-foreground">You can’t add health results.</p>
        : <Loaded {...props} customerId={props.customerId!} firstName={status.firstName} />}
    </HealthGate>
  );
}

function Loaded(props: HealthEntryProps & { customerId: Id<"customers">; firstName: string }) {
  const see = props.permissions.includes("healthSee");
  const { data, failed } = useHealthData(props.customerId, see);
  // With `healthSee`, wait for the last numbers so no box is filled before "last" can be shown.
  if (see && !data && !failed) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  return <Form {...props} data={data} />;
}

function Form({ kind, data, firstName, ...props }: HealthEntryProps & { customerId: Id<"customers">; firstName: string; data?: HealthData }) {
  const shared = { customerId: props.customerId, visit: props.visit, data, onDone: props.onDone, onCancel: props.onCancel };
  if (kind === "review") return <ReviewForm {...shared} correct={props.correct} />;
  if (kind === "lab") return <FocusFirst><LabForm {...shared} replaces={props.replaces} /></FocusFirst>;
  return <FocusFirst><MeasureForm {...shared} kind={kind} firstName={firstName} replaces={props.replaces} /></FocusFirst>;
}
