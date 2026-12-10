import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { IntakeAnswers, IntakeField } from "convex/shared/intakeRules";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { errorText } from "@/shared/format/errors";

/** `onDirtyChange` reports typed, unsaved answers, so the sheet asks before closing or leaving loses them. */
export function AppointmentIntakeDetails({
  appointmentId, editable, onDirtyChange,
}: { appointmentId: Id<"appointments">; editable: boolean; onDirtyChange?: (dirty: boolean) => void }) {
  const record = useQuery(api.services.intake.appointmentDetails, { appointmentId });
  if (!record) return null;
  const later = record.snapshot.fields.filter(field => field.stage === "beforeService" && field.audience.includes("desk"));
  return (
    <Card className="grid gap-3 p-4 shadow-none">
      <h3 className="font-semibold">Service details</h3>
      <dl className="grid gap-2">
        {record.snapshot.fields.flatMap(field => {
          const value = record.bookingAnswers[field.key];
          return value === undefined ? [] : [
            <div key={field.key} className="grid grid-cols-2 gap-3 text-sm">
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd>{typeof value === "boolean" ? (value ? "Yes" : "No") : value}</dd>
            </div>,
          ];
        })}
      </dl>
      {later.length ? <BeforeServiceAnswers key={appointmentId} appointmentId={appointmentId} fields={later}
        answers={record.beforeServiceAnswers ?? {}} revision={record.revision} editable={editable} onDirtyChange={onDirtyChange} /> : null}
      {editable ? <ButtonLink href={`/service-fulfillment/${appointmentId}`} variant="outline">Assigned staff view</ButtonLink> : null}
    </Card>
  );
}

function BeforeServiceAnswers({ appointmentId, fields, answers, revision, editable, onDirtyChange }: {
  appointmentId: Id<"appointments">; fields: IntakeField[]; answers: IntakeAnswers; revision: number; editable: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const save = useMutation(api.services.intake.saveBeforeServiceAnswers);
  const [draft, setDraft] = useState<{ revision: number; answers: IntakeAnswers }>();
  // Changed from what is saved: an answer typed and then put back loses nothing.
  const dirty = draft !== undefined && fields.some(({ key }) => draft.answers[key] !== answers[key]);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving || draft.revision !== revision) return;
    setSaving(true);
    setError("");
    try {
      await save({ appointmentId, expectedRevision: draft.revision, answers: draft.answers });
      setDraft(undefined);
    } catch (err) {
      setError(errorText(err, "Could not save service details."));
    } finally {
      setSaving(false);
    }
  }
  const stale = draft !== undefined && draft.revision !== revision;
  return (
    <form onSubmit={submit} className="grid gap-2">
      <fieldset disabled={!editable || saving || stale}>
        <AppointmentIntakeFields prefix="ap-later" stage="beforeService" fields={fields} answers={draft?.answers ?? answers}
          onChange={next => setDraft({ revision, answers: next })} />
      </fieldset>
      {editable && !stale ? <Button type="submit" variant="outline" disabled={!dirty || saving}>Save service details</Button> : null}
      {stale ? <Button type="button" variant="outline" onClick={() => { setDraft(undefined); setError(""); }}>Review current answers</Button> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
  );
}
