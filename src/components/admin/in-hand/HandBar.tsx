import type { Doc, Id } from "convex/_generated/dataModel";
import { bedsShortText, type BedRule } from "convex/shared/beds";
import { PAY_PLAN_TITLE, PAY_PLANS, type PayPlan } from "convex/shared/payPlan";
import { MAX_TOGETHER } from "convex/shared/places";
import { resortTime24 } from "convex/shared/time";
import { ChevronDown, ChevronUp, MoreHorizontal, Plus, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { addOnLine } from "@/components/admin/AddOnChecklist";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { adminSettingsTabPath } from "@/components/admin/admin-routes";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { allSame, and, asksWhenBooked, asLastTime, firstName, guestName, handPrice, planFor, pressures, sessionsLeft, stayOn, unanswered, withPeople, withService, type HandBooking, type HandMassage, type Intakes } from "@/lib/admin/in-hand/hold";
import { placesLeft, TIMES, type HandDayPlan, type Place, type TimeWish } from "@/lib/admin/in-hand/places";
import { groupServices } from "@/lib/service-picker";
import { formatOptionPrice, hasDurations, priceFrom, serviceOptions } from "@/lib/service-options";
import { addOnsForService } from "convex/shared/serviceAddOns";
import Link from "@/platform/link";
import { useConnected } from "@/shared/convex/use-connected";
import { formatMoney } from "@/shared/format";
import { dateToIso, formatDate, isoToDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { Choice, focusMain, HAND_MAIN, Lines } from "./Choice";
import { GuestTray } from "./GuestTray";
import { readLastLengths } from "./last-massage";

type StaffId = Id<"staff">;
type Service = Doc<"services">;
type AddOn = Doc<"serviceAddOns">;
type Tray = "guest" | "service" | "length" | "addons" | "therapist" | "when" | "people" | "questions" | "more";
const SEARCH_FROM = 9;

export type HandBarProps = {
  booking: HandBooking;
  services: readonly Service[];
  serviceById: ReadonlyMap<string, Service>;
  addOns: readonly AddOn[];
  addOnById: ReadonlyMap<string, AddOn>;
  /** What each massage asks. */
  intakes: Intakes;
  staff: readonly Doc<"staff">[];
  place: Place<StaffId> | null;
  plan: HandDayPlan<StaffId> | undefined;
  day: string;
  today: string;
  time: TimeWish;
  beds: BedRule | null;
  problem: string | null;
  note: string;
  error: string;
  saving: boolean;
  /** Whether this place is for somebody standing here: a start within the hour. */
  walkIn: boolean;
  /** Opens with the guests, for a booking that starts here. */
  asksGuest: boolean;
  /** Somebody chose the place; else it is the one offered first. */
  chosen: boolean;
  mayChangeBeds: boolean;
  /** The next day of this week with a place left. */
  nextDay: string | undefined;
  nameOf: (id: string) => string;
  onBooking: (next: HandBooking) => void;
  onPerson: (id: number, next: Partial<HandMassage>) => void;
  /** Changes the massage of all of them. */
  onEverybody: (next: (person: HandMassage) => HandMassage) => void;
  onTime: (time: TimeWish) => void;
  onDay: (day: string) => void;
  onStep: (by: 1 | -1) => void;
  canStep: (by: 1 | -1) => boolean;
  onForm: () => void;
  onSave: () => void;
  onClose: () => void;
};

/**
 * The bar on the calendar's bottom edge (a sheet over the tab bar on a phone): who, which massage, where, and one
 * filled button that asks for whatever is still missing.
 */
export function HandBar(props: HandBarProps) {
  const { booking, services, serviceById, addOns, addOnById, intakes, staff, place, plan, day, today, time, problem, note, error, saving, chosen, walkIn, asksGuest, nextDay, nameOf, onBooking, onPerson, onEverybody, onTime, onDay, onStep, canStep, onForm, onSave, onClose } = props;
  const [tray, setTray] = useState<Tray | null>(asksGuest ? "guest" : null), connected = useConnected();
  const [first] = booking.people, several = booking.people.length > 1, service = serviceById.get(first.serviceId);
  // After a choice Enter means the main button; after Escape the focus goes back to where it was opened.
  const [chose, setChose] = useState(false);
  const done = () => {
    setChose(true);
    setTray(null);
  };
  const opens = (name: Tray) => ({
    open: tray === name, disabled: saving, chose,
    onOpenChange: (open: boolean) => { setChose(false); setTray(open ? name : null); },
  });
  const box = useRef<HTMLElement>(null);
  // What the bar takes, for the calendar on a phone and for the message above it.
  useEffect(() => {
    const node = box.current, page = document.documentElement.style;
    if (!node) return;
    const measure = () => page.setProperty("--in-hand-bar", `${node.offsetHeight}px`);
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    measure();
    return () => {
      watch.disconnect();
      page.removeProperty("--in-hand-bar");
    };
  }, []);

  const offered = service ? addOnsForService([...addOns], service) : [], names = place?.staffIds.map(nameOf) ?? [];
  const price = handPrice(booking, serviceById, addOnById), payPlan = planFor(booking, day);
  const again = asLastTime(booking, serviceById, addOns, (id) => staff.some((person) => person._id === id && person.status === "active"));
  const asks = booking.people.some((person) => asksWhenBooked(intakes.get(person.serviceId))), missing = unanswered(booking, intakes);
  const cost = price && [price.from === price.to ? formatMoney(price.from, price.currency) : `${formatMoney(price.from, price.currency)}–${formatMoney(price.to, price.currency)}`, payPlan && PAY_PLANS[payPlan]].filter(Boolean).join(" · ");
  const where = place && `${resortTime24(place.start)} with ${and(names)}`;
  const next = saving ? { label: "Saving…", run: onSave, off: true }
    : problem ? { label: "Can’t be booked", run: onSave, off: true }
    : !plan ? { label: "Looking for places…", run: onSave, off: true }
    : !place ? nextDay ? { label: `See ${formatDate(nextDay, { style: "short", weekday: true })}`, detail: "The next day with a place", run: () => onDay(nextDay) } : { label: "No place this day", run: onSave, off: true }
    // Nobody asks who a walk-in is. For a later time the guest is the first thing missing.
    : !booking.guest && walkIn && missing < 0 ? { label: "Book walk-in", detail: [where, cost].filter(Boolean).join(" · "), run: onSave }
    : !booking.guest ? { label: "Choose guest", detail: [where, cost].filter(Boolean).join(" · "), run: () => setTray("guest") }
    : missing >= 0 ? { label: "Answer the questions", detail: `Before ${serviceById.get(booking.people[missing].serviceId)?.name ?? "this"} can be booked`, run: () => setTray("questions") }
    : { label: `Book ${where}`, detail: cost, run: onSave };

  const who = <GuestLine booking={booking} />;
  return (
    <section
      ref={box}
      aria-label="New booking"
      data-testid="in-hand"
      data-in-hand=""
      className={cn(
        "@container shrink-0 bg-card md:border-t md:border-border",
        "max-md:fixed max-md:inset-x-0 max-md:bottom-[var(--admin-tab-bar,0px)] max-md:z-30 max-md:max-h-[70dvh] max-md:overflow-y-auto max-md:rounded-t-2xl max-md:shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.35)]",
      )}
    >
      {/* It follows its own width: a phone, an iPad beside the menu, a computer. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3 pt-2 pb-3 [grid-template-areas:'guest_close''choices_choices''line_line''main_main'] @min-[38rem]:grid-cols-[minmax(0,1fr)_auto_auto] @min-[38rem]:gap-x-4 @min-[38rem]:px-5 @min-[38rem]:[grid-template-areas:'guest_guest_close''choices_choices_choices''line_main_main'] @min-[62rem]:grid-cols-[minmax(9rem,15rem)_minmax(0,1fr)_auto_auto] @min-[62rem]:py-3 @min-[62rem]:[grid-template-areas:'guest_choices_main_close''guest_line_main_close']">
      <div className="-ml-2 min-w-0 [grid-area:guest]">
        <Choice label="Guest" value={who} {...opens("guest")} wide>
          <GuestTray guest={booking.guest} search={booking.search} day={day} today={today} onSearch={(search) => onBooking({ ...booking, search })} onGuest={(guest) => onBooking({ ...booking, guest, search: "" })} onDone={done} />
        </Choice>
      </div>
      <div className="-mx-2 flex min-w-0 flex-wrap items-center [grid-area:choices]">
        {/* With several people a choice here is for all of them; where they differ, each has their own. */}
        {allSame(booking, "serviceId") ? (
          <Choice label="Massage" value={service?.name ?? "Massage"} {...opens("service")}>
            <Lines
              label="Massage" searchable={services.length >= SEARCH_FROM} value={first.serviceId}
              lines={groupServices(services).flatMap(([group, items]) => items.map((one) => ({ value: one._id, label: one.name, group: services.length >= SEARCH_FROM ? group : undefined, note: priceFrom(one, (amount) => formatMoney(amount, one.currency)) })))}
              onChoose={(id) => { const next = serviceById.get(id); if (next) onEverybody((person) => withService(person, next, addOns, readLastLengths()[id])); done(); }}
            />
          </Choice>
        ) : (
          <Choice label="Massages" value={and(booking.people.map((person) => serviceById.get(person.serviceId)?.name ?? "Massage"))} {...opens("service")} wide>
            <PeopleTray {...props} />
          </Choice>
        )}
        {service && hasDurations(service) && allSame(booking, "serviceId", "durationMin") ? (
          <Choice label="Length" value={`${first.durationMin} min`} {...opens("length")}>
            <Lines
              label="Length" value={String(first.durationMin)}
              lines={serviceOptions(service).map((option) => ({ value: String(option.durationMin), label: `${option.durationMin} min`, note: formatOptionPrice(option, (amount) => formatMoney(amount, service.currency)) }))}
              onChoose={(minutes) => { onEverybody((person) => ({ ...person, durationMin: Number(minutes) })); done(); }}
            />
          </Choice>
        ) : null}
        {offered.length && allSame(booking, "serviceId", "addOnIds") ? (
          <Choice label="Add-ons" value={first.addOnIds.length ? first.addOnIds.map((id) => addOnById.get(id)?.name).filter(Boolean).join(", ") : "Add-ons"} quiet={!first.addOnIds.length} icon={first.addOnIds.length ? undefined : <Plus aria-hidden className="size-3.5" />} {...opens("addons")}>
            <AddOnTicks addOns={offered} chosen={first.addOnIds} currency={service?.currency ?? "THB"} onChange={(addOnIds) => onEverybody((person) => ({ ...person, addOnIds }))} />
          </Choice>
        ) : null}
        {several ? null : (
          <Choice label="Therapist" value={first.staffId ? nameOf(first.staffId) : "Anyone"} quiet={!first.staffId} {...opens("therapist")}>
            <Lines label="Therapist" value={first.staffId ?? ""} lines={[{ value: "", label: "Anyone" }, ...therapistLines(staff, service, plan)]} onChoose={(id) => { onPerson(first.id, { staffId: id ? id as StaffId : undefined }); done(); }} />
          </Choice>
        )}
        <Choice label="When" value={TIMES[time].label} quiet={time === "any"} {...opens("when")}>
          <Lines label="Time of day" value={time} lines={(Object.keys(TIMES) as TimeWish[]).map((key) => ({ value: key, label: TIMES[key].label }))} onChoose={(key) => { onTime(key as TimeWish); done(); }} />
          <div className="mt-2 border-t border-border px-2 pt-3 pb-1">
            <Calendar mode="single" selected={isoToDate(day)} defaultMonth={isoToDate(day)} disabled={{ before: isoToDate(today)! }} onSelect={(date) => { if (date) onDay(dateToIso(date)); done(); }} />
          </div>
        </Choice>
        <Choice label="People" value={several ? `${booking.people.length} people` : "1 person"} quiet={!several} {...opens("people")} wide>
          <PeopleTray {...props} />
        </Choice>
        {asks ? (
          <Choice label="Questions" value="Questions" quiet={missing < 0} {...opens("questions")} wide>
            <div className="grid gap-4 p-1.5">
              {booking.people.map((person, i) => {
                const intake = intakes.get(person.serviceId);
                return intake && asksWhenBooked(intake) ? (
                  <div key={person.id} className="grid gap-2">
                    {several ? <p className="text-sm font-semibold">{personName(booking, i)}</p> : null}
                    <AppointmentIntakeFields prefix={`hand-${person.id}`} fields={intake.fields} stage="booking" answers={person.answers ?? {}} onChange={(answers) => onPerson(person.id, { answers })} />
                  </div>
                ) : null;
              })}
            </div>
          </Choice>
        ) : null}
        <Choice label="How it’s paid, pressure and note" value={[several ? undefined : first.pressure, booking.notes.trim() && "Note"].filter(Boolean).join(", ")} icon={<MoreHorizontal aria-hidden className="size-4" />} quiet={!booking.payPlan && !booking.notes && !first.pressure} {...opens("more")} wide>
          <MoreTray booking={booking} day={day} pressures={several ? [] : pressures(intakes.get(first.serviceId))} onBooking={onBooking} onPerson={onPerson} onForm={several ? undefined : () => { setTray(null); onForm(); }} />
        </Choice>
        {again ? (
          <Button variant="ghost" size="sm" disabled={saving} className="h-auto min-h-9 border-0 px-2 text-start font-normal whitespace-normal pointer-coarse:min-h-11" onClick={() => { onPerson(first.id, again); setTray(null); focusMain(); }}>
            <RotateCcw aria-hidden className="size-3.5" />
            {`As last time: ${massageName(serviceById.get(again.serviceId ?? ""), again.durationMin)}${again.staffId ? ` with ${nameOf(again.staffId)}` : ""}`}
          </Button>
        ) : null}
      </div>
      <div className="flex min-h-9 min-w-0 items-center gap-1 [grid-area:line] @max-[38rem]:py-1">
        <Said booking={booking} place={place} plan={plan} names={names} chosen={chosen} time={time} note={note} error={error} problem={problem} offline={saving && !connected} mayChangeBeds={props.mayChangeBeds} day={day} today={today} />
        {place ? (
          <span className="flex shrink-0 items-center @max-[38rem]:-me-1">
            <Button variant="ghost" size="icon" className="size-9 border-0" aria-label="Earlier" disabled={saving || !canStep(-1)} onClick={() => onStep(-1)}><ChevronUp aria-hidden className="size-4" /></Button>
            <Button variant="ghost" size="icon" className="size-9 border-0" aria-label="Later" disabled={saving || !canStep(1)} onClick={() => onStep(1)}><ChevronDown aria-hidden className="size-4" /></Button>
          </span>
        ) : null}
      </div>
      <Button
        id={HAND_MAIN}
        type="button"
        size="lg"
        data-testid="in-hand-main"
        aria-disabled={next.off}
        onClick={() => { if (!next.off) next.run(); }}
        // Enter kept down on a choice goes no further than that choice.
        onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
        className={cn("h-auto min-h-12 w-full flex-col gap-0 px-5 py-2 whitespace-normal [grid-area:main] @min-[38rem]:w-auto @min-[38rem]:min-w-44 @min-[38rem]:max-w-72", next.off && "opacity-60")}
      >
        <span className="flex items-center gap-2 text-sm">{saving ? <Spinner className="text-current" /> : null}{next.label}</span>
        {"detail" in next && next.detail ? <span className="text-xs font-normal opacity-85">{next.detail}</span> : null}
      </Button>
      <Button variant="ghost" size="icon" className="border-0 [grid-area:close]" aria-label="Close without booking" disabled={saving} onClick={onClose}><X aria-hidden className="size-4" /></Button>
      </div>
    </section>
  );
}

function GuestLine({ booking: { guest, people: [first] } }: { booking: HandBooking }) {
  if (!guest) return "Choose guest";
  const left = sessionsLeft(guest, first);
  const detail = [
    guest.kind === "stay" ? `${guest.villaName}, ${formatDate(guest.checkIn, { style: "short" })} to ${formatDate(guest.checkOut, { style: "short" })}`
    : guest.kind === "before" ? contactLabel(guest.contact)
    : guest.kind === "new" ? guest.phone.trim() || "New guest" : "",
    left ? `${left} ${left === 1 ? "session" : "sessions"} left` : "",
  ].filter(Boolean).join(" · ");
  return <><span className="block text-base leading-tight font-semibold text-foreground">{guestName(guest)}</span>{detail ? <span className="block text-xs font-normal text-muted-foreground">{detail}</span> : null}</>;
}

/** One line about the place in the hand: what others say about it comes first. */
function Said({ booking, place, plan, names, chosen, time, note, error, problem, offline, mayChangeBeds, day, today }: {
  booking: HandBooking; place: Place<StaffId> | null; plan: HandDayPlan<StaffId> | undefined; names: string[]; chosen: boolean; time: TimeWish; note: string; error: string; problem: string | null; offline: boolean; mayChangeBeds: boolean; day: string; today: string;
}) {
  const line = "min-w-0 flex-1 text-sm";
  if (error || problem) return <p role="alert" className={cn(line, "text-destructive")}>{error || problem}</p>;
  if (offline) return <p role="status" className={cn(line, "font-medium")}>No connection. This is booked as soon as you are back online, so don’t book it again.</p>;
  let said: ReactNode = note;
  if (!note && plan && !place) said = plan.day.rostered ? `No place ${time === "any" ? "left" : TIMES[time].label.toLowerCase()} on ${formatDate(day, { style: "short", weekday: true })}.` : `Nobody who does this works on ${formatDate(day, { style: "short", weekday: true })}.`;
  if (!note && place && plan) {
    const massages = plan.day.therapists.find((one) => one.id === place.staffIds[0])?.massages ?? 0, soonest = place.start === plan.starts[0];
    const why = chosen ? "" : soonest ? "Soonest place. " : plan.choosing.rule === "fair_turns" ? "The fewest massages so far. " : "Leaves no gap. ";
    said = names.length > 1 ? `${why}${and(names)} are free together.` : `${why}${names[0]} has ${massages === 1 ? "1 massage" : `${massages || "no"} massages`} ${day === today ? "today" : "that day"}.`;
  }
  const { guest } = booking;
  return (
    <p role="status" className={cn(line, note ? "font-medium" : "text-muted-foreground")}>
      {said}
      {guest?.kind === "stay" && !stayOn(guest, day) ? `${said ? " " : ""}${firstName(guest.name)} isn’t staying here that day, so this isn’t linked to ${guest.villaName}.` : null}
      {place?.short ? (
        <span className="text-amber-800 dark:text-amber-300">
          {said ? " " : ""}{bedsShortText(place.short)} Got a spare? Just book.
          {mayChangeBeds ? <> <Link href={adminSettingsTabPath("bookingRules")} target="_blank" className="underline underline-offset-2">Change beds</Link></> : null}
        </span>
      ) : null}
    </p>
  );
}

/** Everybody in the team: how many of this massage they have room for, or that they don't do it. */
function therapistLines(staff: readonly Doc<"staff">[], service: Service | undefined, plan: HandDayPlan<StaffId> | undefined) {
  return staff.filter((person) => person.status === "active").map((person) => {
    const does = service?.staffIds.includes(person._id) ?? false, massages = plan?.day.therapists.find((one) => one.id === person._id)?.massages ?? 0;
    const open = plan && plan.people.length === 1 ? placesLeft({ ...plan, open: new Map([[person._id, plan.open.get(person._id) ?? []]]) }) : 0;
    return {
      value: person._id, label: person.name, icon: <StaffAvatar staff={person} className="size-7 text-xs" />, disabled: !does,
      detail: does && plan ? massages === 1 ? "1 massage" : `${massages || "No"} massages` : undefined,
      // With a wish set, only that therapist's places are known here.
      note: !does ? "doesn’t do it" : open ? `${open} free` : undefined, good: open > 0,
    };
  });
}

function AddOnTicks({ addOns, chosen, currency, onChange }: { addOns: readonly AddOn[]; chosen: readonly Id<"serviceAddOns">[]; currency: string; onChange: (ids: Id<"serviceAddOns">[]) => void }) {
  return (
    <fieldset className="grid min-w-0 gap-0.5">
      <legend className="sr-only">Add-ons</legend>
      {addOns.map((addOn) => (
        <label key={addOn._id} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={chosen.includes(addOn._id)} onChange={(event) => onChange(event.target.checked ? [...chosen, addOn._id] : chosen.filter((id) => id !== addOn._id))} />
          <span className="min-w-0 break-words">{addOnLine({ name: addOn.name, minutes: addOn.durationMin, price: addOn.price }, currency)}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** "Thai massage 90 min"; a massage with one length has it in its name. */
const massageName = (service: Service | undefined, minutes: number | undefined) => service ? hasDurations(service) ? `${service.name} ${minutes} min` : service.name : "";

/** "Maya Lin", or "Person 2" until somebody says a name. */
const personName = (booking: HandBooking, i: number) => (i ? booking.people[i].name.trim() : guestName(booking.guest)) || `Person ${i + 1}`;

/** One to four people, each with their own massage and therapist. */
function PeopleTray({ booking, services, serviceById, addOns, intakes, staff, onBooking, onPerson }: HandBarProps) {
  const [first, ...others] = booking.people, options = groupServices(services).flatMap(([, items]) => items.map((one) => ({ value: one._id as string, label: one.name })));
  const therapists = (person: HandMassage) => [{ value: "", label: "Anyone" }, ...staff.filter((one) => one.status === "active" && serviceById.get(person.serviceId)?.staffIds.includes(one._id)).map((one) => ({ value: one._id as string, label: one.name }))];
  const row = (person: HandMassage, name: ReactNode) => {
    const service = serviceById.get(person.serviceId), offered = service ? addOnsForService([...addOns], service) : [], strengths = pressures(intakes.get(person.serviceId));
    return (
      <div key={person.id} className="grid gap-1.5 border-t border-border pt-2.5">
        {name}
        <SelectField aria-label="Massage" value={person.serviceId} options={options} onValueChange={(id) => { const next = serviceById.get(id); if (next) onPerson(person.id, withService(person, next, addOns, readLastLengths()[id])); }} />
        <div className="grid grid-cols-2 gap-1.5">
          {service && hasDurations(service) ? <SelectField aria-label="Length" value={String(person.durationMin)} options={serviceOptions(service).map((option) => ({ value: String(option.durationMin), label: `${option.durationMin} min` }))} onValueChange={(minutes) => onPerson(person.id, { durationMin: Number(minutes) })} /> : null}
          <SelectField aria-label="Therapist" value={person.staffId ?? ""} options={therapists(person)} onValueChange={(id) => onPerson(person.id, { staffId: id ? id as StaffId : undefined })} />
        </div>
        {strengths.length ? <SelectField aria-label="Pressure" value={person.pressure ?? ""} options={[{ value: "", label: "Pressure: not said" }, ...strengths.map((one) => ({ value: one, label: `Pressure: ${one}` }))]} onValueChange={(pressure) => onPerson(person.id, { pressure: pressure || undefined })} /> : null}
        {offered.length ? (
          <details open={person.addOnIds.length > 0 || undefined} className="text-sm">
            <summary className="min-h-9 cursor-pointer content-center px-1 text-muted-foreground pointer-coarse:min-h-11">Add-ons</summary>
            <AddOnTicks addOns={offered} chosen={person.addOnIds} currency={service?.currency ?? "THB"} onChange={(addOnIds) => onPerson(person.id, { addOnIds })} />
          </details>
        ) : null}
      </div>
    );
  };
  return (
    <div className="grid gap-2.5 p-1.5">
      <ToggleGroup variant="segmented" tone="subtle" aria-label="How many people" value={String(booking.people.length)} onValueChange={(count) => onBooking(withPeople(booking, Number(count)))}>
        {Array.from({ length: MAX_TOGETHER }, (_, i) => <ToggleGroupItem key={i} value={String(i + 1)} aria-label={i ? `${i + 1} people` : "1 person"}>{i + 1}</ToggleGroupItem>)}
      </ToggleGroup>
      {others.length ? row(first, <p className="text-sm font-semibold">{personName(booking, 0)}</p>) : null}
      {others.map((person, i) => row(person, <Input aria-label={`Name of person ${i + 2}`} placeholder={`Person ${i + 2} (name if you know it)`} value={person.name} maxLength={200} onChange={(event) => onPerson(person.id, { name: event.target.value })} className="h-10 max-md:text-base" />))}
    </div>
  );
}

const COLOURS: { swatch: string; words: string }[] = [
  { swatch: "bg-primary dark:bg-[#f1ede4]", words: "What you are booking now" },
  { swatch: "border-[1.5px] border-dashed border-emerald-700 bg-card dark:border-emerald-500", words: "Free, as long as this massage. Tap one to choose it" },
  { swatch: "border-[1.5px] border-dashed border-amber-700 bg-card dark:border-amber-400", words: "Free, but more beds are needed than you have" },
  { swatch: "bg-muted", words: "Taken, or too short for this massage" },
];

function MoreTray({ booking, day, pressures, onBooking, onPerson, onForm }: { booking: HandBooking; day: string; pressures: string[]; onBooking: (next: HandBooking) => void; onPerson: HandBarProps["onPerson"]; onForm?: () => void }) {
  const [first] = booking.people, left = sessionsLeft(booking.guest, first);
  const plans = (Object.keys(PAY_PLANS) as PayPlan[]).filter((plan) => planFor({ ...booking, payPlan: plan }, day));
  return (
    <div className="grid gap-3 p-1.5">
      <div>
        <p className="px-2.5 pb-1 text-xs text-muted-foreground">{PAY_PLAN_TITLE}</p>
        <Lines
          label={PAY_PLAN_TITLE} value={planFor(booking, day) ?? ""}
          lines={[{ value: "", label: "Not said yet" }, ...plans.map((plan) => ({ value: plan, label: PAY_PLANS[plan], note: plan === "package" ? `${left} left` : undefined }))]}
          onChoose={(plan) => onBooking({ ...booking, payPlan: plan ? plan as PayPlan : undefined })}
        />
      </div>
      {pressures.length ? (
        <div className="grid gap-1.5 px-2.5">
          <p id="hand-pressure" className="text-xs text-muted-foreground">Pressure</p>
          {/* Pressed again, it is not said any more. */}
          <ToggleGroup variant="segmented" tone="subtle" aria-labelledby="hand-pressure" value={first.pressure ?? ""} onValueChange={(pressure) => onPerson(first.id, { pressure: pressure || undefined })}>
            {pressures.map((one) => <ToggleGroupItem key={one} value={one}>{one}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
      ) : null}
      <div className="grid gap-1.5 px-2.5">
        <Label htmlFor="hand-note">Note for the therapist</Label>
        <Textarea id="hand-note" rows={2} maxLength={2000} value={booking.notes} onChange={(event) => onBooking({ ...booking, notes: event.target.value })} className="max-md:text-base" />
      </div>
      {onForm ? <button type="button" onClick={onForm} className="min-h-11 rounded-lg px-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">Another start time, or work already done…</button> : null}
      <details className="px-2.5 text-sm">
        <summary className="min-h-9 cursor-pointer content-center text-muted-foreground pointer-coarse:min-h-11">What the colours mean</summary>
        <ul className="grid gap-2 pb-2">
          {COLOURS.map(({ swatch, words }) => <li key={words} className="flex items-start gap-2.5"><span aria-hidden className={cn("mt-0.5 h-4 w-6 shrink-0 rounded-sm", swatch)} />{words}</li>)}
        </ul>
      </details>
    </div>
  );
}
