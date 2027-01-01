import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { DAY_MS, resortMidnight } from "convex/shared/time";
import { useRef, useState } from "react";
import type { Freed } from "@/components/admin/waiting/freed";
import { useConnected } from "@/shared/convex/use-connected";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { TrayLine } from "./TrayLine";

/** What was just saved of a therapist's time off: said on the calendar, with its way back. `needCover`: how many bookings need somebody else now. `freed`: when they work again. */
export type OffSaved = { key: string; message: string; needCover: number; freed: Freed[] };

/** What can be done with one therapist's day, from the head of their column. */
export function TherapistLines({ person, day, today, off, onBreak, onOther, onEdit, onSaved }: {
  person: Pick<Doc<"staff">, "_id" | "name">;
  day: string;
  today: string;
  /** Their time off on that day. */
  off: readonly Doc<"staffTimeOff">[];
  onBreak: () => void;
  /** Other days, some hours, or several people. */
  onOther: () => void;
  onEdit: (off: Doc<"staffTimeOff">) => void;
  onSaved: (saved: OffSaved) => void;
}) {
  const add = useMutation(api.services.commands.addTimeOff.addTimeOff), remove = useMutation(api.services.commands.removeTimeOff.removeTimeOff), connected = useConnected();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), key = useRef("");
  const [start, end] = [resortMidnight(day), resortMidnight(day) + DAY_MS], when = day === today ? "today" : `on ${formatDate(day, { style: "short", weekday: true })}`;
  async function save(run: (key: string) => Promise<Omit<OffSaved, "key">>) {
    if (busy) return;
    key.current ||= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      onSaved({ key: key.current, ...await run(key.current) });
    } catch (failure) {
      setBusy(false);
      setError(errorText(failure, "Couldn’t save this. Try again."));
    }
  }
  const whole = off.find((one) => one.start <= start && one.end >= end);
  return (
    <div className="grid gap-0.5">
      <p className="px-2.5 pt-1.5 pb-0.5 text-sm font-semibold">{person.name}{whole ? `, off ${when}` : ""}</p>
      {busy ? <p role="status" className="px-2.5 pb-1 text-sm text-muted-foreground">{connected ? "Saving…" : "No connection. This is saved as soon as you are back online."}</p> : null}
      {error ? <p role="alert" className="px-2.5 pb-1 text-sm text-destructive">{error}</p> : null}
      {whole || day < today ? null : <TrayLine disabled={busy} onClick={onBreak}>Add a break</TrayLine>}
      {whole ? null : (
        <TrayLine disabled={busy} onClick={() => void save(async (key) => {
          const [saved] = await add({ key, staffIds: [person._id], start, end, label: "Time off" });
          return { message: `${person.name} is off ${when}`, needCover: saved.conflicts.length, freed: [] };
        })}>{day === today ? "Off today" : "Off this day"}</TrayLine>
      )}
      {off.map((one) => one.start >= start && one.end <= end ? (
        <TrayLine key={one._id} disabled={busy} onClick={() => void save(async (key) => {
          await remove({ key, timeOffId: one._id, expected: { start: one.start, end: one.end, label: one.label } });
          return { message: `${person.name} is back ${when}`, needCover: 0, freed: [{ staffId: person._id, from: one.start, to: one.end }] };
        })}>Back at work{whole ? "" : `, no more “${one.label}”`}</TrayLine>
      ) : <TrayLine key={one._id} disabled={busy} onClick={() => onEdit(one)}>Change “{one.label}”, until {formatDate(one.end - 1, { style: "short", weekday: true })}</TrayLine>)}
      <TrayLine disabled={busy} onClick={onOther}>Off on other days or hours…</TrayLine>
    </div>
  );
}
