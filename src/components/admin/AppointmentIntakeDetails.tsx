import { ConvexError } from "convex/values";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { typedOver, type IntakeAnswers, type IntakeField } from "convex/shared/intakeRules";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { errorText } from "@/shared/format/errors";

/** `onDirtyChange` reports typed, unsaved answers, so the sheet asks before closing or leaving loses them. */
export function AppointmentIntakeDetails({
  appointmentId, editable, onDirtyChange,
}: { appointmentId: Id<"appointments">; editable: boolean; onDirtyChange?: (dirty: boolean) => void }) {
  const record = useQuery(api.services.intake.appointmentDetails, useForReach({ appointmentId }));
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
        answers={record.beforeServiceAnswers ?? {}} revision={record.revision} appointmentRevision={record.appointmentRevision} editable={editable} onDirtyChange={onDirtyChange} /> : null}
      {editable ? <ButtonLink href={`/service-fulfillment/${appointmentId}`} variant="outline">Assigned staff view</ButtonLink> : null}
    </Card>
  );
}

/** What was typed, over what the page showed when the typing began. */
type Draft = { revision: number; appointmentRevision: number | undefined; from: IntakeAnswers; answers: IntakeAnswers };

function BeforeServiceAnswers({ appointmentId, fields, answers, revision, appointmentRevision, editable, onDirtyChange }: {
  appointmentId: Id<"appointments">; fields: IntakeField[]; answers: IntakeAnswers; revision: number; editable: boolean;
  /** While the visit page is on: a save says which booking the page showed, and one that changed since is refused once. */
  appointmentRevision: number | undefined;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const save = useMutation(api.services.intake.saveBeforeServiceAnswers);
  const [draft, setDraft] = useState<Draft>();
  const now: Draft = { revision, appointmentRevision, from: answers, answers };
  const latest = useRef(now);
  useEffect(() => { latest.current = now; });
  // Changed from what is saved: an answer typed and then put back loses nothing.
  const dirty = draft !== undefined && fields.some(({ key }) => draft.answers[key] !== answers[key]);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Another day, guest or service: the server says what changed. Answers someone else saved meanwhile are looked at first.
  const changed = draft !== undefined && draft.appointmentRevision !== appointmentRevision;
  const stale = draft !== undefined && !changed && draft.revision !== revision;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving || stale) return;
    setSaving(true);
    setError("");
    try {
      await save({ appointmentId, expectedRevision: draft.revision, ...(draft.appointmentRevision === undefined ? {} : { expectedAppointmentRevision: draft.appointmentRevision }), answers: draft.answers });
      setDraft(undefined);
    } catch (err) {
      const code = err instanceof ConvexError ? (err.data as { code?: string } | null)?.code : undefined;
      if (code === "appointment_changed") {
        // Only what was typed is kept; the rest is of the booking as it is now.
        setDraft({ ...latest.current, answers: typedOver(draft.from, draft.answers, latest.current.answers) });
      } else if (draft.appointmentRevision !== latest.current.appointmentRevision) {
        // The booking changed in a way that holds nothing up, and something else did: the answers saved meanwhile are looked at.
        setDraft({ ...draft, appointmentRevision: latest.current.appointmentRevision });
      }
      setError(errorText(err, "Could not save service details."));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-2">
      <fieldset disabled={!editable || saving || stale}>
        <AppointmentIntakeFields prefix="ap-later" stage="beforeService" fields={fields} answers={draft?.answers ?? answers}
          onChange={next => setDraft({ ...draft ?? now, answers: next })} />
      </fieldset>
      {editable && !stale ? <Button type="submit" variant="outline" disabled={!dirty || saving}>Save service details</Button> : null}
      {stale ? <Button type="button" variant="outline" onClick={() => { setDraft(undefined); setError(""); }}>Review current answers</Button> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
  );
}
