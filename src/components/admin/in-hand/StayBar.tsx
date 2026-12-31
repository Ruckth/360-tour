import type { Id } from "convex/_generated/dataModel";
import { ChevronLeft, ChevronRight, Minus, MoreHorizontal, Plus } from "lucide-react";
import { useState } from "react";
import { AgreedPrice } from "@/components/admin/booked-through/AgreedPrice";
import { agreedWith } from "@/components/admin/booked-through/booked-through";
import { BookedThroughField } from "@/components/admin/booked-through/BookedThroughField";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import { HeardFromChips } from "@/components/admin/HeardFromChips";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { guestName } from "@/lib/admin/in-hand/calendar";
import type { HandGuest } from "@/lib/admin/in-hand/hold";
import { agreedMissing, agreedPrice, extraFor, extrasOf, guestsOf, guestsWords, type HandStay, type StayExtra } from "@/lib/admin/in-hand/stay";
import { datesWords, dayWords, MOST_NIGHTS, nightsText, priceWords, stayPrice, type HandVilla, type StayPlace } from "@/lib/admin/in-hand/villas";
import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";
import { Choice, Lines } from "./Choice";
import { Frame, type Main } from "./Frame";
import { GuestTray } from "./GuestTray";
import { SayLine } from "./Places";
import { DaysTray, longDay, StayColours, villaLines } from "./StayChoices";
import type { Stays } from "./use-stays";

type Tray = "guest" | "nights" | "guests" | "villa" | "days" | "extras" | "price" | "more";
/** What the bar can do in place of this stay. */
const INSTEAD = "min-h-11 rounded-lg px-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The bar of a new stay on the hotel calendar's bottom edge: who, how long, which villa, and one filled button that asks
 * for whatever is still missing.
 */
export function StayBar({ stay, stays, villas, extras, mayPrice, holdMinutes, error, saving, asksGuest, onStay, onForm, onBlock, onSave, onClose }: {
  stay: HandStay;
  stays: Stays;
  villas: readonly HandVilla[];
  /** What can be sold with a stay; none for somebody who may not sell. */
  extras: readonly StayExtra[];
  /** Whether this person may set another price. */
  mayPrice: boolean;
  holdMinutes: number | undefined;
  error: string;
  saving: boolean;
  /** Opens with the guests, for a stay that starts here. */
  asksGuest: boolean;
  onStay: (next: Partial<HandStay>) => void;
  /** `paste`: at the field for a booking that somebody sent. */
  onForm: (paste?: boolean) => void;
  onBlock: () => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const { plan, place, chosen, problem, others, nameOf, today, waiting } = stays;
  const [tray, setTray] = useState<Tray | null>(asksGuest ? "guest" : null), [chose, setChose] = useState(false);
  // After a choice Enter means the main button; after Escape the focus goes back to where it was opened.
  const done = () => { setChose(true); setTray(null); };
  const opens = (name: Tray) => ({ open: tray === name, disabled: saving, chose, onOpenChange: (open: boolean) => { setChose(false); setTray(open ? name : null); } });

  const villa = place && villas.find((one) => one._id === place.villaId), listed = villa && stayPrice(villa, stay.nights), agreed = villa?.rangedPrice ? null : agreedPrice(stay), missing = villa?.rangedPrice ? null : agreedMissing(stay);
  const cost = listed && (agreed === null ? priceWords(listed) : formatMoney(agreed, listed.currency)), sold = extrasOf(stay, extras, place?.villaId);
  const where = place && [datesWords(place), cost, stay.held && "held until paid"].filter(Boolean).join(" · "), name = guestName(stay.guest).trim();
  const off = { run: onSave, off: true };
  const toOther = (one: StayPlace) => {
    if (stay.arrival) onStay({ arrival: one.from });
    stays.choose(one);
  };
  const main: Main = saving ? { label: "Saving…", ...off }
    : problem ? { label: "Can’t be booked", ...off }
    : !plan ? { label: "Looking for places…", ...off }
    : !place ? others === null ? { label: "Looking for the next free nights…", ...off } : others.length ? { label: `See ${datesWords(others[0])}`, detail: `${nameOf(others[0].villaId)} is free then`, run: () => toOther(others[0]) } : { label: "No free nights", ...off }
    : !stay.guest && stay.search.trim() ? { label: "Choose guest", detail: `You typed “${stay.search.trim()}”`, run: () => setTray("guest") }
    : !stay.guest ? { label: "Choose guest", detail: `${nameOf(place.villaId)}, ${where}`, run: () => setTray("guest") }
    : !name || stay.guest.kind === "new" && !stay.guest.name.trim() ? { label: "Add the guest’s name", detail: `${nameOf(place.villaId)}, ${where}`, run: () => setTray("guest") }
    : missing === "price" ? { label: "Set the agreed price", detail: `${nameOf(place.villaId)}, ${datesWords(place)}`, run: () => setTray("price") }
    : missing === "reason" ? { label: "Say why this price", detail: agreed === null ? undefined : `${formatMoney(agreed, villa!.currency)} for ${nightsText(stay.nights)}`, run: () => setTray("price") }
    // A price that is set later takes a deposit first: only the form does that.
    : villa?.rangedPrice ? { label: "Go on in the form", detail: `${villa.name}, ${where}`, run: () => onForm() }
    // Typed and nobody has that name yet: it says so, as the list may still be open.
    : { label: `${stay.held ? "Hold" : "Book"} ${nameOf(place.villaId)}`, detail: stay.search ? `New guest · ${where}` : where!, run: onSave };

  const line = place && !waiting ? [
    chosen ? `Arrives ${longDay(place.from)}, leaves ${longDay(place.to)}.` : "Soonest place.",
    agreed !== null && listed ? `The villa’s own price is ${priceWords(listed)}.` : "",
    sold.length ? `${sold.map(({ extra, qty }) => qty > 1 ? `${extra.name} × ${qty}` : extra.name).join(", ")}: ${formatMoney(sold.reduce((sum, one) => sum + one.price, 0), "THB")}, on a bill of their own.` : "",
  ].filter(Boolean).join(" ") : !place && plan && !problem ? stay.arrival ? `Nothing is free for ${nightsText(stay.nights)} from ${longDay(stay.arrival)}.` : `Nothing is free for ${nightsText(stay.nights)} here.` : "";
  const choices = !place && others && stay.arrival ? others.slice(1) : [];
  return (
    <Frame
      label="New stay" testid="stay-hand" main={main} busy={saving} closeLabel="Close without booking" onClose={onClose}
      who={(
        <div className="-ml-2">
          <Choice label="Guest" value={<StayGuest guest={stay.guest} />} {...opens("guest")} wide>
            <GuestTray guest={stay.guest} search={stay.search} day={today} today={today} walkIn={false} onSearch={(search) => onStay({ search })} onGuest={(guest) => onStay({ guest, search: "" })} onDone={done} onPaste={() => { setTray(null); onForm(true); }} />
          </Choice>
        </div>
      )}
      line={(
        <SayLine
          error={error || problem} note={stays.note} noted={Boolean(stays.note)} saving={saving} savingText="No connection. This is booked as soon as you are back online, so don’t book it again."
          warning={place?.asks ? `${place.asks}’s stay there isn’t confirmed: ask first, or just book.` : null}
          steps={place ? { canStep: stays.canStep, step: stays.step, icons: [ChevronLeft, ChevronRight], ...(stay.arrival ? { labels: ["Previous villa", "Next villa"] as [string, string] } : {}) } : null}
        >
          {line}
          {choices.map((one, i) => (
            <span key={one.from}>{i ? ", " : " Or "}<button type="button" className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2.5" onClick={() => toOther(one)}>{datesWords(one)}</button></span>
          ))}
          {choices.length ? "." : null}
        </SayLine>
      )}
      choices={<>
        <NightsChoice nights={stay.nights} disabled={saving} onNights={(nights) => onStay({ nights })} tray={{ ...opens("nights") }} onDone={done} />
        <Choice label="Guests" value={guestsWords(stay)} quiet={stay.adults === 2 && !stay.children} {...opens("guests")}>
          <div className="grid gap-1 p-1.5">
            {([["adults", "Adults", "adult", 1], ["children", "Children", "child", 0]] as const).map(([key, label, one, least]) => (
              <div key={key} className="flex items-center justify-between gap-4 px-1 text-sm">
                <span>{label}</span>
                <QuantityStepper value={stay[key]} min={least} max={30} onChange={(next) => onStay({ [key]: next })} decreaseLabel={`One ${one} less`} increaseLabel={`One ${one} more`} />
              </div>
            ))}
          </div>
        </Choice>
        <Choice label="Villa" value={stay.villaId ? nameOf(stay.villaId) : "Any villa"} quiet={!stay.villaId} {...opens("villa")}>
          <Lines label="Villa" searchable={villas.length > 8} value={stay.villaId ?? ""} lines={[{ value: "", label: "Any villa" }, ...villaLines(villas, { guests: guestsOf(stay), nights: stay.nights, arrival: stay.arrival }, stays)]} onChoose={(id) => { onStay({ villaId: id ? id as Id<"properties"> : undefined }); done(); }} />
        </Choice>
        <Choice label="Days" value={stay.arrival ? `From ${dayWords(stay.arrival)}` : "Any days"} quiet={!stay.arrival} {...opens("days")}>
          <DaysTray arrival={stay.arrival} place={place} nights={stay.nights} today={today} onDays={onStay} onDone={done} />
        </Choice>
        {extras.length ? (
          <Choice label="Extras" value={sold.length ? sold.map(({ extra }) => extra.name).join(", ") : "Extras"} quiet={!sold.length} icon={sold.length ? undefined : <Plus aria-hidden className="size-3.5" />} {...opens("extras")}>
            <ExtraTicks extras={extras} stay={stay} villaId={place?.villaId} onChange={(next) => onStay({ extras: next })} />
          </Choice>
        ) : null}
        {mayPrice && !villa?.rangedPrice ? (
          <Choice label="Agreed price" value={agreed !== null && listed ? `Agreed ${formatMoney(agreed, listed.currency)}` : "Price"} quiet={agreed === null} {...opens("price")} wide>
            <div className="grid gap-3 p-1.5">
              <AgreedPrice id="stay-agreed" value={stay.agreed} onChange={(next) => onStay({ agreed: next })} reason={stay.reason.trim() || agreedWith(stay.through) || "still to say"} nights={stay.nights} currency={villa?.currency ?? "THB"} villaRate={villa ? `${formatMoney(stayPrice(villa, 1).from, villa.currency)}/night` : undefined} />
              <div className="grid gap-1.5">
                <Label htmlFor="stay-reason">Why this price</Label>
                <Input
                  id="stay-reason" maxLength={500} value={stay.reason} placeholder={agreedWith(stay.through) || "Long stay, came back, said on the phone…"} className="h-10 max-md:text-base"
                  onChange={(event) => onStay({ reason: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); done(); } }}
                />
              </div>
              <Button type="button" variant="ghost" className="justify-self-end pointer-coarse:min-h-11" onClick={done}>Done</Button>
            </div>
          </Choice>
        ) : null}
        <Choice label="Confirmed or held, where from and note" value={[stay.held && "Held until paid", stay.notes.trim() && "Note"].filter(Boolean).join(", ")} icon={<MoreHorizontal aria-hidden className="size-4" />} quiet={!stay.held && !stay.notes && !stay.heardFrom && !stay.through.through} {...opens("more")} wide>
          <MoreTray stay={stay} mayPrice={mayPrice} holdMinutes={holdMinutes} onStay={onStay} onForm={() => { setTray(null); onForm(); }} onBlock={() => { setTray(null); onBlock(); }} />
        </Choice>
      </>}
    />
  );
}

function StayGuest({ guest }: { guest: HandGuest | null }) {
  if (!guest) return "Choose guest";
  const detail = guest.kind === "stay" ? `Staying in ${guest.villaName}` : guest.kind === "before" ? contactLabel(guest.contact) : guest.kind === "new" ? guest.phone.trim() || guest.email.trim() || "New guest" : "";
  return <><span className="block text-base leading-tight font-semibold text-foreground">{guestName(guest)}</span>{detail ? <span className="block text-xs font-normal text-muted-foreground">{detail}</span> : null}</>;
}

const NIGHTS = [...Array.from({ length: 14 }, (_, i) => i + 1), 21, 28, 30, 45, 60, MOST_NIGHTS];

/** "− 3 nights +": one more or less is one press, any other number is in the list. */
function NightsChoice({ nights, disabled, onNights, tray, onDone }: { nights: number; disabled: boolean; onNights: (nights: number) => void; tray: { open: boolean; chose: boolean; onOpenChange: (open: boolean) => void }; onDone: () => void }) {
  const step = "grid size-9 shrink-0 place-items-center rounded-lg outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 pointer-coarse:size-11";
  return (
    <span className="flex items-center">
      <button type="button" aria-label="One night less" disabled={disabled || nights <= 1} className={step} onClick={() => onNights(nights - 1)}><Minus aria-hidden className="size-4" /></button>
      <Choice label="Nights" value={nightsText(nights)} disabled={disabled} {...tray}>
        <Lines label="Nights" value={String(nights)} lines={[...new Set([...NIGHTS, nights])].sort((a, b) => a - b).map((one) => ({ value: String(one), label: nightsText(one) }))} onChoose={(one) => { onNights(Number(one)); onDone(); }} />
      </Choice>
      <button type="button" aria-label="One night more" disabled={disabled || nights >= MOST_NIGHTS} className={step} onClick={() => onNights(nights + 1)}><Plus aria-hidden className="size-4" /></button>
    </span>
  );
}

function ExtraTicks({ extras, stay, villaId, onChange }: { extras: readonly StayExtra[]; stay: HandStay; villaId?: string; onChange: (next: StayExtra["_id"][]) => void }) {
  return (
    <fieldset className="grid min-w-0 gap-0.5">
      <legend className="sr-only">Extras</legend>
      {extras.map((extra) => {
        const needed = extraFor(extra, { guests: guestsOf(stay), nights: stay.nights }, villaId);
        return (
          <label key={extra._id} className={cn("flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted", !needed && "opacity-60")}>
            <input type="checkbox" className="size-4 shrink-0 accent-primary" disabled={!needed} checked={needed !== null && stay.extras.includes(extra._id)} onChange={(event) => onChange(event.target.checked ? [...stay.extras, extra._id] : stay.extras.filter((id) => id !== extra._id))} />
            <span className="min-w-0 flex-1 break-words">{extra.name}{needed?.count ? <span className="block text-xs text-muted-foreground">{needed.count}</span> : null}</span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{needed ? formatMoney(needed.price, extra.currency) : "not in this villa"}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

function MoreTray({ stay, mayPrice, holdMinutes, onStay, onForm, onBlock }: { stay: HandStay; mayPrice: boolean; holdMinutes: number | undefined; onStay: (next: Partial<HandStay>) => void; onForm: () => void; onBlock: () => void }) {
  return (
    <div className="grid gap-4 p-1.5">
      <div className="grid gap-1.5">
        <ToggleGroup variant="segmented" tone="subtle" aria-label="Confirmed or held" value={stay.held ? "held" : "confirmed"} onValueChange={(next) => onStay({ held: next === "held" })}>
          <ToggleGroupItem value="confirmed">Confirmed</ToggleGroupItem>
          <ToggleGroupItem value="held">Held until paid</ToggleGroupItem>
        </ToggleGroup>
        {stay.held ? <p className="text-xs text-muted-foreground">Kept for {holdMinutes ? minutesText(holdMinutes) : "a while"}. Not paid by then, the nights are free again. Send the pay link from the stay.</p> : null}
      </div>
      <div className="[&>div]:sm:grid-cols-1"><BookedThroughField id="stay-through" value={stay.through} onChange={(through) => onStay({ through })} /></div>
      <div className="grid gap-1.5">
        <p id="stay-heard" className="text-sm font-medium">Heard from <span className="font-normal text-muted-foreground">(optional)</span></p>
        <HeardFromChips labelledBy="stay-heard" value={stay.heardFrom} onChange={(heardFrom) => onStay({ heardFrom })} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="stay-note">Note for the team</Label>
        <Textarea id="stay-note" rows={2} maxLength={2000} value={stay.notes} onChange={(event) => onStay({ notes: event.target.value })} className="max-md:text-base" />
      </div>
      {stay.held ? null : (
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm pointer-coarse:min-h-11">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={stay.tell} onChange={(event) => onStay({ tell: event.target.checked })} />
          Send the guest a confirmation
        </label>
      )}
      {mayPrice ? null : <p className="text-xs text-muted-foreground">Another price than the villa’s own is set by a manager.</p>}
      <div className="grid">
        <button type="button" onClick={onForm} className={INSTEAD}>All fields: paste a booking, coupon, past stay…</button>
        <button type="button" onClick={onBlock} className={INSTEAD}>Block nights instead</button>
      </div>
      {/* It opens at the end of the tray: what it says comes into sight. */}
      <details className="px-2.5 text-sm" onToggle={(event) => { if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" }); }}>
        <summary className="min-h-9 cursor-pointer content-center text-muted-foreground pointer-coarse:min-h-11">What the colours mean</summary>
        <StayColours held="What you are booking now" />
      </details>
    </div>
  );
}

const minutesText = (minutes: number) => minutes % 60 === 0 ? minutes === 60 ? "1 hour" : `${minutes / 60} hours` : `${minutes} minutes`;
