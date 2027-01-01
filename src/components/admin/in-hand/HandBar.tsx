import type { Doc, Id } from "convex/_generated/dataModel";
import { PAY_PLAN_TITLE, PAY_PLANS, type PayPlan } from "convex/shared/payPlan";
import { MAX_TOGETHER } from "convex/shared/places";
import { resortTime24 } from "convex/shared/time";
import { Heart, MoreHorizontal, Plus, RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { addOnLine } from "@/components/admin/AddOnChecklist";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { firstName, guestName } from "@/lib/admin/in-hand/calendar";
import { allSame, and, asksWhenBooked, canWait, asLastTime, handPrice, massageName, planFor, pressures, sessionsLeft, stayOf, stayOn, unanswered, waitsFor, withPeople, withService, type HandBooking, type HandGuest, type HandMassage, type Intakes } from "@/lib/admin/in-hand/hold";
import { TIMES } from "@/lib/admin/in-hand/places";
import { groupServices } from "@/lib/service-picker";
import { formatOptionPrice, hasDurations, priceFrom, serviceOptions } from "@/lib/service-options";
import { addOnsForService } from "convex/shared/serviceAddOns";
import { formatMoney } from "@/shared/format";
import { formatDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { Choice, focusMain, Lines } from "./Choice";
import { Frame, type Main } from "./Frame";
import { GuestTray } from "./GuestTray";
import { readLastLengths } from "./last-massage";
import { PlaceLine, therapistLines, WhenTray } from "./Places";
import type { Places } from "./use-places";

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
  places: Places;
  error: string;
  saving: boolean;
  /** Said while it is being saved without a connection. */
  savingText?: string;
  /** Whether this place is for somebody standing here: a start within the hour. */
  walkIn: boolean;
  /** Opens with the guests, for a booking that starts here. */
  asksGuest: boolean;
  mayChangeBeds: boolean;
  nameOf: (id: string) => string;
  onBooking: (next: HandBooking) => void;
  onPerson: (id: number, next: Partial<HandMassage>) => void;
  /** Changes the massage of all of them. */
  onEverybody: (next: (person: HandMassage) => HandMassage) => void;
  onForm: () => void;
  /** A break for a therapist takes the place of this booking. */
  onBreak: () => void;
  /** Keeps the guest on the waiting list instead. */
  onWait?: () => void;
  /** It was opened for the waiting list: the button puts them on it until a place is tapped. */
  lists?: boolean;
  onSave: () => void;
  onClose: () => void;
};

/**
 * The bar on the calendar's bottom edge (a sheet over the tab bar on a phone): who, which massage, where, and one
 * filled button that asks for whatever is still missing.
 */
export function HandBar(props: HandBarProps) {
  const { booking, services, serviceById, addOns, addOnById, intakes, staff, places, error, saving, walkIn, asksGuest, mayChangeBeds, nameOf, onBooking, onPerson, onEverybody, onForm, onBreak, onSave, onClose } = props;
  const { place, plan, day, today, time, problem, nextDay, goTo, setTime, setChosen, room, makes, waiting } = places;
  const [tray, setTray] = useState<Tray | null>(asksGuest ? "guest" : null);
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
  const offered = service ? addOnsForService([...addOns], service) : [], names = place?.staffIds.map(nameOf) ?? [];
  const price = handPrice(booking, serviceById, addOnById), payPlan = planFor(booking, day);
  const again = asLastTime(booking, serviceById, addOns, (id) => staff.some((person) => person._id === id && person.status === "active"));
  const asks = booking.people.some((person) => asksWhenBooked(intakes.get(person.serviceId))), missing = unanswered(booking, intakes);
  const cost = [day !== today && formatDate(day, { style: "short", weekday: true }), price && (price.from === price.to ? formatMoney(price.from, price.currency) : `${formatMoney(price.from, price.currency)}–${formatMoney(price.to, price.currency)}`), payPlan && PAY_PLANS[payPlan], makes && room && `${firstName(room.guestName) || "The other guest"} goes to ${nameOf(room.to)}`].filter(Boolean).join(" · ");
  const where = place && `${resortTime24(place.start)} with ${and(names)}`;
  const waits = canWait(booking);
  // The list needs a name: whoever has none yet is chosen first.
  const wait = props.onWait && waits !== "no" ? () => { if (waits === "yes") { setTray(null); props.onWait!(); } else setTray("guest"); } : undefined;
  const next: Main = saving ? { label: "Saving…", run: onSave, off: true }
    : props.lists && wait && !places.chosen ? { label: waits === "yes" ? "Put on the waiting list" : "Choose guest", detail: `${waits === "yes" ? "" : "For the waiting list: "}${waitsFor(day, time)}`, run: wait }
    : problem ? { label: "Can’t be booked", run: onSave, off: true }
    : !plan || (!place && waiting) ? { label: "Looking for places…", run: onSave, off: true }
    : !place ? nextDay ? { label: `See ${formatDate(nextDay, { style: "short", weekday: true })}`, detail: "The next day with a place", run: () => goTo(nextDay) }
      // Nor on another day: then the list is what is left.
      : wait ? { label: "Keep on the waiting list", detail: waitsFor(day, time), run: wait } : { label: "No place this day", run: onSave, off: true }
    // Nobody asks who a walk-in is. For a later time the guest is the first thing missing, and so is one who was typed and not chosen.
    : !booking.guest && booking.search.trim() ? { label: "Choose guest", detail: `You typed “${booking.search.trim()}”`, run: () => setTray("guest") }
    : !booking.guest && walkIn && missing < 0 ? { label: "Book walk-in", detail: [where, cost].filter(Boolean).join(" · "), run: onSave }
    : !booking.guest ? { label: "Choose guest", detail: [where, cost].filter(Boolean).join(" · "), run: () => setTray("guest") }
    : missing >= 0 ? { label: "Answer the questions", detail: `Before ${serviceById.get(booking.people[missing].serviceId)?.name ?? "this"} can be booked`, run: () => setTray("questions") }
    : { label: `Book ${where}`, detail: cost, run: onSave };

  const joins = booking.guest?.kind === "joins" ? booking.guest : null;
  return (
    <Frame
      label="New booking" testid="in-hand" main={next} busy={saving} closeLabel="Close without booking" onClose={onClose}
      who={(
        <div className="-ml-2">
          <Choice label="Guest" value={<GuestLine booking={booking} />} {...opens("guest")} wide>
            {joins
              ? <JoinsTray guest={joins} onGuest={(guest) => onBooking({ ...booking, guest })} onDone={done} />
              : <GuestTray guest={booking.guest} search={booking.search} day={day} today={today} onSearch={(search) => onBooking({ ...booking, search })} onGuest={(guest) => onBooking({ ...booking, guest, search: "" })} onDone={done} />}
          </Choice>
        </div>
      )}
      line={<PlaceLine places={places} nameOf={nameOf} onShorter={service && hasDurations(service) && allSame(booking, "serviceId", "durationMin") ? (durationMin) => onEverybody((person) => ({ ...person, durationMin })) : undefined} onWait={nextDay ? wait : undefined} error={error} saving={saving} savingText={props.savingText ?? "No connection. This is booked as soon as you are back online, so don’t book it again."} mayChangeBeds={mayChangeBeds}><Said booking={booking} places={places} nameOf={nameOf} /></PlaceLine>}
      choices={<>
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
          <Choice label="Therapist" value={first.staffId ? nameOf(first.staffId) : "Anyone"} quiet={!first.staffId} icon={first.staffId ? <Heart aria-hidden className="size-3.5 shrink-0 fill-current" /> : undefined} {...opens("therapist")}>
            <Lines label="Therapist" value={first.staffId ?? ""} lines={[{ value: "", label: "Anyone" }, ...therapistLines(staff, service, plan)]} onChoose={(id) => { onPerson(first.id, { staffId: id ? id as StaffId : undefined }); done(); }} />
          </Choice>
        )}
        <Choice label="When" value={TIMES[time].label} quiet={time === "any"} {...opens("when")}>
          <WhenTray places={places} onTime={(next) => { setTime(next); setChosen(null); }} onDone={done} />
        </Choice>
        {joins ? null : (
          <Choice label="People" value={several ? `${booking.people.length} people` : "1 person"} quiet={!several} {...opens("people")} wide>
            <PeopleTray {...props} />
          </Choice>
        )}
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
          <MoreTray booking={booking} day={day} pressures={several ? [] : pressures(intakes.get(first.serviceId))} onBooking={onBooking} onPerson={onPerson} onForm={several ? undefined : () => { setTray(null); onForm(); }} onBreak={() => { setTray(null); onBreak(); }} onWait={wait} />
        </Choice>
        {again ? (
          <Button variant="ghost" size="sm" disabled={saving} className="h-auto min-h-9 border-0 px-2 text-start font-normal whitespace-normal pointer-coarse:min-h-11" onClick={() => { onPerson(first.id, again); setTray(null); focusMain(); }}>
            <RotateCcw aria-hidden className="size-3.5" />
            {`As last time: ${massageName(serviceById.get(again.serviceId ?? ""), again.durationMin)}${again.staffId ? ` with ${nameOf(again.staffId)}` : ""}`}
          </Button>
        ) : null}
      </>}
    />
  );
}

function GuestLine({ booking: { guest, people: [first] } }: { booking: HandBooking }) {
  if (!guest) return "Choose guest";
  const left = sessionsLeft(guest, first);
  const detail = [
    guest.kind === "stay" ? `${guest.villaName}, ${formatDate(guest.checkIn, { style: "short" })} to ${formatDate(guest.checkOut, { style: "short" })}`
    : guest.kind === "before" ? contactLabel(guest.contact)
    : guest.kind === "new" ? guest.phone.trim() || "New guest"
    : guest.kind === "joins" ? `Added to ${guest.lead || "this guest"}’s booking`
    : guest.kind === "again" ? guest.stay?.villaName ?? guest.contact.phone : "",
    left ? `${left} ${left === 1 ? "session" : "sessions"} left` : "",
  ].filter(Boolean).join(" · ");
  return <><span className="block text-base leading-tight font-semibold text-foreground">{guestName(guest)}</span>{detail ? <span className="block text-xs font-normal text-muted-foreground">{detail}</span> : null}</>;
}

/** Why this place, and what the guest should know about it. */
function Said({ booking: { guest }, places: { place, plan, chosen, day, today }, nameOf }: { booking: HandBooking; places: Places; nameOf: (id: string) => string }) {
  const said: string[] = [], stay = stayOf(guest);
  if (place && plan) {
    const massages = plan.day.therapists.find((one) => one.id === place.staffIds[0])?.massages ?? 0, names = place.staffIds.map(nameOf);
    if (!chosen) said.push(place.start === plan.starts[0] ? "Soonest place." : plan.choosing.rule === "fair_turns" ? "The fewest massages so far." : "Leaves no gap.");
    if (guest?.kind === "joins" && guest.start !== place.start) said.push(`${firstName(guest.lead) || "The other guest"} comes at ${resortTime24(guest.start)}, so this is a booking of its own.`);
    else said.push(names.length > 1 ? `${and(names)} are free together.` : `${names[0]} has ${massages === 1 ? "1 massage" : `${massages || "no"} massages`} ${day === today ? "today" : "that day"}.`);
  }
  if (stay && !stayOn(guest, day)) said.push(`${firstName(guestName(guest))} isn’t staying here that day, so this isn’t linked to ${stay.villaName}.`);
  return said.join(" ");
}

/** Who comes along: only a name, and that can wait. */
function JoinsTray({ guest, onGuest, onDone }: { guest: Extract<HandGuest, { kind: "joins" }>; onGuest: (guest: HandGuest) => void; onDone: () => void }) {
  return (
    <form className="grid gap-1.5 p-1.5" onSubmit={(event) => { event.preventDefault(); onDone(); }}>
      <Label htmlFor="hand-joins">Name, if you know it</Label>
      <Input id="hand-joins" value={guest.name} maxLength={200} placeholder={guestName({ ...guest, name: "" })} onChange={(event) => onGuest({ ...guest, name: event.target.value })} className="h-10 max-md:text-base" />
      {guest.contact.phone || guest.contact.email ? <p className="text-xs text-muted-foreground">Messages about this massage go to {guest.lead || "the guest"}.</p> : null}
    </form>
  );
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

/** What the bar can do in place of this booking. */
const INSTEAD = "min-h-11 rounded-lg px-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";

function MoreTray({ booking, day, pressures, onBooking, onPerson, onForm, onBreak, onWait }: { booking: HandBooking; day: string; pressures: string[]; onBooking: (next: HandBooking) => void; onPerson: HandBarProps["onPerson"]; onForm?: () => void; onBreak: () => void; onWait?: () => void }) {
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
      <div className="grid">
        {onForm ? <button type="button" onClick={onForm} className={INSTEAD}>Another start time, or work already done…</button> : null}
        {onWait ? <button type="button" onClick={onWait} className={INSTEAD}>Keep on the waiting list instead</button> : null}
        <button type="button" onClick={onBreak} className={INSTEAD}>Add a break instead</button>
      </div>
      <details className="px-2.5 text-sm">
        <summary className="min-h-9 cursor-pointer content-center text-muted-foreground pointer-coarse:min-h-11">What the colours mean</summary>
        <ul className="grid gap-2 pb-2">
          {COLOURS.map(({ swatch, words }) => <li key={words} className="flex items-start gap-2.5"><span aria-hidden className={cn("mt-0.5 h-4 w-6 shrink-0 rounded-sm", swatch)} />{words}</li>)}
        </ul>
      </details>
    </div>
  );
}
