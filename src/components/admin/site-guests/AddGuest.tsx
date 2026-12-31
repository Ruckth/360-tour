import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState, type FormEvent } from "react";
import { isPossiblePhoneNumber } from "libphonenumber-js/min";
import { PhoneInput } from "@/components/reui/phone-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { dateToIso, nightsBetweenIso } from "@/lib/booking/dates";
import { newAttemptKey, serverTodayIso, stayRange } from "../admin-bookings-shared";
import { DeskBookingRangePicker } from "../DeskBookingRangePicker";
import { DeskPhoneCountrySelect } from "../DeskPhoneCountrySelect";
import { GuestCountField } from "../GuestCountField";
import type { PastedBooking } from "@/lib/admin/pasted-booking";
import { Guess } from "../paste-booking/Guess";
import { PasteBooking } from "../paste-booking/PasteBooking";
import { placePasted, type PastedField } from "../paste-booking/place-pasted";
import type { GuestAdded } from "./use-guest-added";

type Range = { start: string; end: string };

/**
 * A guest for a stay another site sold: only the name is needed. The nights are that stay's; a site that joins two guests
 * in a row into one range lets staff take the part this guest has. One save makes the booking, and nothing is sent.
 */
export function AddGuest({ stayId, site, name = "", free, joins, maxGuests, onAdded }: {
  stayId: Id<"icalStays">; site: string; name?: string; free: Range; joins: boolean; maxGuests: number; onAdded: (added: GuestAdded) => void;
}) {
  const addGuest = useMutation(api.bookings.calendar.siteGuests.addGuest);
  const [attempt] = useState(() => newAttemptKey("site-guest"));
  const [guest, setGuest] = useState({ name, phone: "", email: "" });
  const [guests, setGuests] = useState(String(Math.min(2, maxGuests)));
  const [dates, setDates] = useState({ checkIn: free.start, checkOut: free.end });
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const [guessed, setGuessed] = useState<ReadonlySet<PastedField>>(new Set());
  const guess = (name: PastedField) => ({ on: guessed.has(name), onLook: () => setGuessed((now) => new Set([...now].filter((other) => other !== name))) });
  const phoneWrong = Boolean(guest.phone.trim()) && !isPossiblePhoneNumber(guest.phone);
  /** More than one night of a site that doesn’t say where one guest ends. */
  const mayBeTwo = joins && nightsBetweenIso(free.start, free.end) > 1;

  /** Who the guest is. The nights, the site and the money are the stay's own already. */
  function fillFrom({ name, phone, email, guests: count }: PastedBooking) {
    const placed = placePasted({ name, phone, email, guests: count }, {
      ...guest, guests, guestsTouched: guests !== String(Math.min(2, maxGuests)), dates, through: null, priced: true, mayPrice: false, currency: "THB", maxGuests,
    });
    const { set } = placed;
    setGuest((current) => ({ name: set.name ?? current.name, phone: set.phone ?? current.phone, email: set.email ?? current.email }));
    if (set.guests) setGuests(String(set.guests));
    setGuessed(new Set(placed.guesses));
    return placed;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !guest.name.trim() || !dates.checkOut) return;
    if (phoneWrong) {
      setError("Enter a complete phone number for the selected country.");
      document.getElementById("site-guest-phone")?.focus();
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await addGuest({
        stayId, idempotencyKey: attempt, checkIn: dates.checkIn, checkOut: dates.checkOut, guestName: guest.name.trim(), guests: Number(guests),
        ...(guest.phone.trim() ? { guestPhone: guest.phone.trim() } : {}), ...(guest.email.trim() ? { guestEmail: guest.email.trim() } : {}),
      });
      onAdded({ ...saved, name: guest.name.trim() });
    } catch (err) {
      setError(errorText(err, "Could not add the guest."));
      setBusy(false);
      pending.current = false;
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <PasteBooking onRead={fillFrom} disabled={busy} />
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
          <Guess {...guess("name")}>
            <Label htmlFor="site-guest-name">Guest name</Label>
            <Input id="site-guest-name" required autoFocus autoComplete="off" value={guest.name} onChange={(event) => setGuest({ ...guest, name: event.target.value })} />
          </Guess>
          <Guess {...guess("guests")}>
            <Label htmlFor="site-guest-count">Guests</Label>
            <GuestCountField id="site-guest-count" value={guests} max={maxGuests} onChange={setGuests} />
          </Guess>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Guess {...guess("phone")}>
            <Label htmlFor="site-guest-phone">Phone (optional)</Label>
            <PhoneInput id="site-guest-phone" defaultCountry="TH" disabled={busy} countrySelectComponent={DeskPhoneCountrySelect} autoComplete="off" value={guest.phone}
              onChange={(phone) => setGuest((current) => ({ ...current, phone: phone ?? "" }))} aria-invalid={Boolean(error) && phoneWrong} />
          </Guess>
          <Guess {...guess("email")}>
            <Label htmlFor="site-guest-email">Email (optional)</Label>
            <Input id="site-guest-email" type="email" autoComplete="off" value={guest.email} onChange={(event) => setGuest({ ...guest, email: event.target.value })} />
          </Guess>
        </div>
        {mayBeTwo && !changing ? (
          <p className="flex flex-wrap items-center gap-x-3 text-sm">
            <span>{stayRange({ start: dates.checkIn, end: dates.checkOut })}</span>
            <Button type="button" variant="ghost" size="sm" className="min-h-11 px-2" onClick={() => setChanging(true)}>Two guests in a row? Change dates</Button>
          </p>
        ) : null}
        {changing ? (
          <DeskBookingRangePicker checkIn={dates.checkIn} checkOut={dates.checkOut} onChange={setDates} past={free.start < serverTodayIso()}
            isDateDisabled={(date) => dateToIso(date) < free.start || dateToIso(date) > free.end} unavailableDates={[]} onMonthChange={() => undefined} />
        ) : null}
        <p className="text-sm text-muted-foreground">The villa is paid on {site}. Nothing is sent to the guest.</p>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" className="justify-self-end max-sm:w-full" disabled={busy || !guest.name.trim() || !dates.checkOut}>
          {busy ? <Spinner className="text-current" /> : null}Add guest
        </Button>
      </fieldset>
    </form>
  );
}
