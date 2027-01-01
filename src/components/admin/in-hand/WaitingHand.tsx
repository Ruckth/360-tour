import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { UserPlus, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { staffLabel } from "@/components/admin/admin-bookings-shared";
import { useForReach } from "@/components/admin/customers/use-for-today";
import type { Fit } from "@/components/admin/waiting/freed";
import { useWaitingList, waitingWords } from "@/components/admin/waiting/use-waiting-list";
import { Button } from "@/components/ui/button";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { fromWaiting, massageName, type WaitingRow } from "@/lib/admin/in-hand/hold";
import { TIMES } from "@/lib/admin/in-hand/places";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { Frame } from "./Frame";
import type { HandStart } from "./scene";

/**
 * Who waits for a place: a line for each, by the day they wished for. A line goes on in the bar with what they said, and
 * they stay on the list until that booking is saved.
 */
export function WaitingHand({ fits = [], next, staff, serviceById, onBook, onAdd, onSaid, onClose }: {
  /** Who fits in time that just came free, and where. */
  fits?: readonly Fit[];
  /** Goes on with this one at once. */
  next?: Id<"spaWaiting">;
  staff: readonly Doc<"staff">[];
  serviceById: ReadonlyMap<string, Doc<"services">>;
  onBook: (start: HandStart) => void;
  onAdd: () => void;
  onSaid: (saved: { key: string; message: string }) => void;
  onClose: () => void;
}) {
  const rows = useWaitingList(true), convex = useConvex(), reach = useForReach({});
  const takeOff = useMutation(api.services.waiting.takeOffList), attempts = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const nameOf = (id: string) => staff.find((person) => person._id === id)?.name ?? "somebody who left";

  async function open(row: WaitingRow) {
    const service = serviceById.get(row.serviceId);
    if (busy || !service) return;
    setBusy(true);
    setError("");
    try {
      const guest = await convex.query(api.services.guests.waitingGuest, { waitingId: row._id, ...reach });
      if (!guest) throw new Error(`${row.guestName} isn’t on the list any more.`);
      const fit = fits.find((one) => one.waitingId === row._id);
      onBook({ date: fit ? resortTodayIso(fit.start) : row.date, booking: fromWaiting(row, guest, service), time: row.time, ...(fit ? { wanted: { start: fit.start, staffId: fit.staffId } } : {}) });
    } catch (failure) {
      setBusy(false);
      setError(errorText(failure, "Couldn’t open this. Try again."));
    }
  }
  const first = next && rows?.find((row) => row._id === next && canBook(row)), went = useRef(false);
  const goOn = useEffectEvent((row: WaitingRow) => { void open(row); });
  useEffect(() => {
    if (!first || went.current) return;
    went.current = true;
    goOn(first);
  }, [first]);

  async function remove(row: WaitingRow) {
    if (busy) return;
    const key = attempts.current.get(row._id) ?? crypto.randomUUID();
    attempts.current.set(row._id, key);
    setBusy(true);
    setError("");
    try {
      await takeOff({ key, waitingId: row._id });
      attempts.current.delete(row._id);
      onSaid({ key, message: `${row.guestName} is off the waiting list` });
    } catch (failure) {
      setError(errorText(failure, "Couldn’t take them off the list. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const days = [...new Set((rows ?? []).map((row) => row.date))];
  return (
    <Frame
      label="Waiting list" testid="waiting-hand" list escapes main={null} busy={busy} closeLabel="Close the waiting list" onClose={onClose}
      who={<>
        <p className="text-base leading-tight font-semibold">Waiting list</p>
        <p role="status" className="text-xs text-muted-foreground">{busy ? "One moment…" : rows ? waitingWords(rows.length) : "Looking who is waiting…"}</p>
      </>}
      choices={<Button variant="ghost" size="sm" disabled={busy} className="h-9 border-0 px-2 font-normal pointer-coarse:h-11" onClick={onAdd}><UserPlus aria-hidden className="size-4" />Add somebody</Button>}
      line={<>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {rows && !rows.length ? <p className="text-sm text-muted-foreground">When a day is full, a new booking can go on this list instead.</p> : null}
        <div className="grid gap-2" data-testid="waiting-list">
          {days.map((day) => (
            <div key={day}>
              <p className="pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{formatDate(day, { style: "short", weekday: true })}</p>
              <ul className="divide-y divide-border">
                {rows!.filter((row) => row.date === day).map((row) => {
                  const fit = fits.find((one) => one.waitingId === row._id), name = firstName(row.guestName) || row.guestName;
                  return (
                    <li key={row._id} className="flex items-start gap-x-1">
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
                      <button type="button" disabled={busy || !canBook(row)} onClick={() => void open(row)} className="flex min-h-11 min-w-0 flex-1 basis-56 flex-wrap items-center justify-between gap-x-3 rounded-md px-2 py-1.5 text-start text-sm outline-none enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="min-w-0 flex-1 basis-40">
                          <span className="block font-medium break-words">{row.guestName}</span>
                          <span className="block text-xs text-muted-foreground">{[massageName(serviceById.get(row.serviceId), row.minutes) || row.service, row.people > 1 && `${row.people} people`, row.time && TIMES[row.time].label.toLowerCase(), row.staffId && `asked for ${nameOf(row.staffId)}`].filter(Boolean).join(" · ")}</span>
                          {row.notes ? <span className="block text-xs whitespace-pre-wrap wrap-anywhere">{row.notes}</span> : null}
                          <span className="block text-xs text-muted-foreground">Added {formatDate(resortTodayIso(row.createdAt), { style: "short" })} by {staffLabel(row.createdBy)}</span>
                        </span>
                        {!row.offered ? <span className="text-xs text-muted-foreground">Not offered any more</span>
                          : !row.mayBook ? <span className="text-xs text-muted-foreground">Ask somebody who can open this guest</span>
                          : fit ? <span className="font-medium">{resortTime24(fit.start)} with {nameOf(fit.staffId)} is free</span> : null}
                      </button>
                      {row.phone ? <a href={`tel:${row.phone}`} className="inline-flex min-h-9 items-center rounded-sm px-2 text-sm tabular-nums underline decoration-muted-foreground/40 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{row.phone}</a> : null}
                      </span>
                      <Button variant="ghost" size="icon" className="mt-1 size-9 border-0 pointer-coarse:mt-0 pointer-coarse:size-11" aria-label={`Take ${name} off the list`} disabled={busy} onClick={() => void remove(row)}><X aria-hidden className="size-4" /></Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </>}
    />
  );
}

const canBook = (row: WaitingRow) => row.offered && row.mayBook;
