import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { IntakeAnswers } from "convex/shared/intakeRules";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { CustomerVisitNews } from "@/components/admin/guest-news";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Input } from "@/components/ui/input";
import { errorText } from "@/shared/format/errors";
import { formatMoney, formatMoneyRange } from "@/shared/format/money";
import { staffDate, staffTime, useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { AHEAD, addMonths, aheadDate } from "./dates";
import { PICK } from "../../look";

type Options = FunctionReturnType<typeof api.visits.day.bookOptions>;
type Coming = Options["coming"][number];
type Done = { text: string; undo?: { appointmentId: Id<"appointments">; revision: number } };

const when = (start: number) => `${staffDate(start, { weekday: true })}, ${staffTime(start)}`;

/**
 * Book next in two taps: open, then a time. The service, the length and the person of the last visit are
 * chosen already, and so is the date (the doctor's plan, else one month). Without `visit` there is none to
 * follow: staff choose the service, from today on.
 */
export default function BookNextBody({ customerId, visit }: { customerId: Id<"customers">; visit?: string }) {
  const today = useResortBusinessDate();
  const [serviceId, setServiceId] = useState<Id<"services"> | null>(null);
  const [length, setLength] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [answers, setAnswers] = useState<IntakeAnswers>({});
  const [moving, setMoving] = useState<Coming | null>(null);
  const [cancelling, setCancelling] = useState<Coming | null>(null);
  // Whether the move or cancellation being made is said to the guest.
  const [tell, setTell] = useState(true);
  const untold = tell ? {} : { tellGuest: false };
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const options = useQuery(api.visits.day.bookOptions, useForToday({ customerId, ...(visit ? { visit } : {}), ...(serviceId ? { serviceId } : {}) }));
  const [shown, setShown] = useState<Options | null>(null);
  // Changing the service must not blank the panel while its questions load.
  if (options && options !== shown) setShown(options);
  const book = useMutation(api.visits.day.bookNext);
  const move = useMutation(api.visits.day.moveNext);
  const cancel = useMutation(api.visits.day.cancelNext);

  const known = shown ?? options ?? null;
  // Never a service they didn't have: with none to repeat, staff choose.
  const service = known?.services.find((row) => row.id === (moving?.serviceId ?? serviceId ?? known.again?.serviceId));
  const lengths = service?.durations ?? [];
  const wanted = moving?.durationMin ?? length ?? known?.again?.durationMin ?? null;
  const chosen = lengths.find((option) => option.minutes === wanted) ?? lengths[0];
  const durationMin = chosen?.minutes;
  const offered = !moving && service && known?.again?.serviceId === service.id ? known.extras : [];
  const extras = offered.filter((extra) => !unticked.has(extra.id));
  const extraMin = moving ? moving.extraMin : extras.reduce((sum, extra) => sum + extra.minutes, 0);
  const extraPrice = extras.reduce((sum, extra) => sum + (extra.price ?? 0), 0);
  // Prices come only to someone with `money`.
  const priceText = (option: { price?: number; maxPrice?: number }, add = 0) =>
    option.price === undefined ? "" : option.maxPrice === undefined ? formatMoney(option.price + add) : formatMoneyRange(option.price + add, option.maxPrice + add);
  const gone = !moving && known?.again?.staffId === null && service?.id === known.again.serviceId;
  const preferStaffId = moving?.staffId ?? known?.again?.staffId ?? undefined;
  // The visit the panel was opened from is not a coming one.
  const coming = known?.coming.filter((item) => `a_${item.appointmentId}` !== visit) ?? [];
  const planned = known?.planMonths ? addMonths(today, known.planMonths) : null;
  const date = picked && picked >= today ? picked : planned ?? (visit ? aheadDate(today, AHEAD[2]) : today);
  const times = useQuery(api.visits.day.freeTimes, service && durationMin !== undefined
    ? { serviceId: service.id, durationMin, date, ...(extraMin ? { extraMin } : {}), ...(preferStaffId ? { preferStaffId } : {}) } : "skip");

  if (!known) return <SkeletonRows label="Loading booking" rows={5} />;

  async function run(action: () => Promise<Done>) {
    setBusy(true);
    setError("");
    try {
      setDone(await action());
      setMoving(null);
      setCancelling(null);
    } catch (failure) {
      setDone(null);
      setError(errorText(failure, "Couldn't do that. Check your connection and try again."));
    } finally {
      setBusy(false);
    }
  }
  const paidNote = " Money already paid stays on the bill: handle it in the Money tab.";
  const take = (start: number, person: { id: Id<"staff">; name: string }) => run(async () => {
    if (moving) {
      await move({ customerId, appointmentId: moving.appointmentId, expectedAppointmentRevision: moving.revision, start, staffId: person.id, ...untold });
      return { text: `Moved to ${when(start)} with ${person.name}.${moving.paid ? paidNote : ""}` };
    }
    const intake = known.intake && known.intake.fields.length ? { intakeRevision: known.intake.revision, intakeAnswers: answers } : {};
    const result = await book({ customerId, serviceId: service!.id, ...(durationMin ? { durationMin } : {}), ...(extras.length ? { addOnIds: extras.map((extra) => extra.id) } : {}), staffId: person.id, start, ...intake });
    return { text: `Booked ${when(start)} with ${person.name}.`, undo: { appointmentId: result.appointmentId, revision: result.revision } };
  });
  const drop = (appointment: { appointmentId: Id<"appointments">; revision: number }, reason: string, text: string) => run(async () => {
    await cancel({ customerId, appointmentId: appointment.appointmentId, expectedAppointmentRevision: appointment.revision, reason, ...untold });
    return { text };
  });

  return (
    <div className="grid min-w-0 gap-4">
      {done ? (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-primary p-3 text-sm font-medium">
          <p className="min-w-0 flex-1">{done.text}</p>
          {done.undo ? <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => void drop(done.undo!, "Booked by mistake", "Booking undone.")}>Undo</Button> : null}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

      {coming.length ? (
        <section aria-label="Coming bookings" className="grid gap-2">
          <h3 className="text-sm font-semibold">Coming bookings</h3>
          <ul className="grid divide-y divide-border">
            {coming.map((item) => (
              <li key={item.appointmentId} className="grid gap-1 py-2 text-sm">
                <p className="[overflow-wrap:anywhere]">{when(item.start)} · {item.what} · {item.withName}{item.paid ? " · paid" : ""}</p>
                {cancelling?.appointmentId === item.appointmentId ? (
                  <div className="grid gap-2">
                    <p>Cancel this booking?{item.paid ? paidNote : ""}</p>
                    <CustomerVisitNews customerId={customerId} appointmentId={item.appointmentId} start={null} tell={tell} onTell={setTell} />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="destructive" className="min-h-11" disabled={busy} onClick={() => void drop(item, "Cancelled at the customer’s request", `Cancelled.${item.paid ? paidNote : ""}`)}>Yes, cancel it</Button>
                      <Button variant="ghost" className="min-h-11" onClick={() => setCancelling(null)}>Keep it</Button>
                    </div>
                  </div>
                ) : (
                  <div className="-ml-4 flex flex-wrap gap-2">
                    <Button variant="ghost" className="min-h-11" aria-pressed={moving?.appointmentId === item.appointmentId}
                      onClick={() => { setDone(null); setError(""); setTell(true); setMoving(moving?.appointmentId === item.appointmentId ? null : item); }}>
                      {moving?.appointmentId === item.appointmentId ? "Keep the time" : "Move"}
                    </Button>
                    <Button variant="ghost" className="min-h-11" onClick={() => { setDone(null); setTell(true); setMoving(null); setCancelling(item); }}>Cancel booking</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!known.services.length ? <p className="text-sm">No service can be booked.</p> : (
        <section aria-label={moving ? "Choose a new time" : "New booking"} className="grid min-w-0 gap-3">
          <h3 className="text-sm font-semibold">{moving ? `Choose a new time for ${moving.what}` : "New booking"}</h3>
          {moving ? <CustomerVisitNews customerId={customerId} appointmentId={moving.appointmentId} start={moving.start + 3_600_000} tell={tell} onTell={setTell} /> : null}
          {moving ? null : (
            <div className="grid gap-2">
              <div className="grid gap-1 text-sm">Service
                <SelectField aria-label="Service" className="min-h-11" placeholder="Choose a service" value={service?.id ?? ""} options={known.services.map((row) => ({ value: row.id, label: row.name }))}
                  onValueChange={(value) => { setServiceId(value as Id<"services">); setLength(null); setAnswers({}); setUnticked(new Set()); }} />
              </div>
              {lengths.length > 1 ? (
                <div className="grid gap-1 text-sm">Length
                  <SelectField aria-label="Length" className="min-h-11" value={String(durationMin)} options={lengths.map((option) => ({ value: String(option.minutes), label: [`${option.minutes} minutes`, priceText(option)].filter(Boolean).join(", ") }))}
                    onValueChange={(value) => setLength(Number(value))} />
                </div>
              ) : null}
              {offered.length ? (
                <fieldset className="grid text-sm">
                  <legend className="mb-1 font-medium">Extras from last time</legend>
                  {offered.map((extra) => (
                    <label key={extra.id} className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" checked={!unticked.has(extra.id)} onChange={(event) => setUnticked((now) => {
                        const next = new Set(now);
                        if (event.target.checked) next.delete(extra.id);
                        else next.add(extra.id);
                        return next;
                      })} />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{[extra.name, `${extra.minutes} minutes`, extra.price === undefined ? "" : formatMoney(extra.price)].filter(Boolean).join(", ")}</span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {chosen ? <p className="text-sm font-medium">{[`${chosen.minutes + extraMin} minutes`, priceText(chosen, extraPrice)].filter(Boolean).join(" · ")}</p> : null}
              {known.intake?.fields.length ? <AppointmentIntakeFields prefix="book-next" fields={known.intake.fields} stage="booking" answers={answers} onChange={setAnswers} /> : null}
            </div>
          )}
          {gone ? <p className="text-sm">The therapist from last time no longer does this. Each time shows who does.</p> : null}
          {!service ? <p className="text-sm">Choose a service to see free times.</p> : <>
          <div role="group" aria-label="When" className="flex flex-wrap gap-2">
            {AHEAD.map((choice) => {
              const value = aheadDate(today, choice);
              return <Button key={choice.id} variant="ghost" aria-pressed={date === value} className={cn(PICK, "min-h-11")} onClick={() => setPicked(value)}>{choice.label}</Button>;
            })}
          </div>
          {known.planMonths ? <p className="text-sm text-muted-foreground">The doctor’s plan: back in {known.planMonths === 1 ? "1 month" : `${known.planMonths} months`}.</p> : null}
          <label className="grid gap-1 text-sm">Date<Input type="date" value={date} min={today} onChange={(event) => { if (event.target.value) setPicked(event.target.value); }} className="h-11" /></label>
          {!times ? <SkeletonRows label="Loading free times" rows={3} /> : times.length ? (
            <ul aria-label="Free times" className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
              {times.map((slot) => {
                const person = slot.staff[0];
                return (
                  <li key={slot.start} className="min-w-0">
                    <Button variant="ghost" disabled={busy} className="h-auto min-h-12 w-full flex-col bg-muted hover:bg-muted/70 gap-0 whitespace-normal py-1" onClick={() => void take(slot.start, person)}>
                      <span className="font-semibold tabular-nums">{staffTime(slot.start)}</span>
                      <span className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">{person.name}</span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm">No free time that day. Choose another date.</p>}
          </>}
        </section>
      )}
    </div>
  );
}
