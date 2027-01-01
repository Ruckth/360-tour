import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { calculateStayRange } from "convex/shared/stayRange";
import { Switch } from "@/components/ui/switch";
import { useMutation, useQuery, useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { calculateDirectQuote } from "convex/shared/pricing";
import { capacityFor, staffCapacityLabel } from "convex/shared/guestCapacity";
import { basisPointsToPercent } from "convex/shared/money";
import { nightsBetweenIso } from "@/lib/booking/dates";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useStaffAccess } from "./staff-access";
import { DeskPhoneCountrySelect } from "./DeskPhoneCountrySelect";
import { Ban } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { VillaPicker } from "@/components/admin/VillaPicker";
import { DeskBookingRangePicker as BookingRangePicker } from "./DeskBookingRangePicker";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { GuestCountField } from "./GuestCountField";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { PhoneInput } from "@/components/reui/phone-input";
import { isPossiblePhoneNumber } from "libphonenumber-js/min";
import { maskContact, normalizeGuestPhone } from "convex/shared/phone";
import { PickedGuest, ReturningGuestList, useReturningGuest } from "./ReturningGuests";
import { HeldDates } from "./HeldForGuest";
import { useAdminBookingDates } from "./useAdminBookingDates";
import { useStayBlockedDates } from "@/lib/booking/use-blocked-dates";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { displayDate, newAttemptKey, notifyDefault, parseAmount, serverTodayIso, type AdminProperty } from "./admin-bookings-shared";
import { NotifyGuestField } from "./BookingMoneyFields";
import { amountText } from "./StayNightPrices";
import { formatMoney } from "@/shared/format";
import type { HeardFrom } from "convex/shared/heardFrom";
import { GuestLanguageField, useNewGuestLanguage } from "@/components/admin/GuestLanguageField";
import { HeardFromChips } from "./HeardFromChips";
import { CopyStayLink } from "./villa-nights/CopyStayLink";
import type { BookedThrough } from "convex/shared/bookedThrough";
import { ChevronDown } from "lucide-react";
import { ExpandableContent } from "@/components/ui/expandable";
import { useIsMobile } from "@/hooks/use-mobile";
import type { PastedBooking } from "@/lib/admin/pasted-booking";
import { useDebounced } from "./admin-bulk";
import { BookingCouponField, useBookingCoupon } from "./NewBookingCoupon";
import { AgreedPrice, agreedTotal, type Agreed } from "./booked-through/AgreedPrice";
import { agreedWith, throughArgs, throughText, type Through } from "./booked-through/booked-through";
import { BookedThroughField } from "./booked-through/BookedThroughField";
import { Guess } from "./paste-booking/Guess";
import { PasteBooking } from "./paste-booking/PasteBooking";
import { placePasted } from "./paste-booking/place-pasted";
import { useGuesses, withPasted } from "./paste-booking/use-pasted-guest";
import { extraWords, handArgs, type FromHand } from "@/lib/admin/in-hand/stay";

export type NewBookingPrefill = {
  propertyId?: string; checkIn?: string; checkOut?: string;
  /** What a chat already knows about the guest. */
  guestName?: string; guestPhone?: string; guestEmail?: string; guestLocale?: MessageLanguage; heardFrom?: HeardFrom; bookedThrough?: BookedThrough; agentName?: string;
  /** "+ Another villa, same dates": only villas free on those dates are offered, and none is chosen yet. */
  another?: boolean;
  /** A stay that was begun in the bar on the calendar. */
  held?: FromHand;
  /** The dates are only the soonest free ones: those of a pasted booking replace them. */
  proposed?: boolean;
  /** Opens at "Paste booking". */
  paste?: boolean;
};

export function NewBookingDialog({
  properties,
  prefill,
  chatSessionId,
  onClose,
  onCreated,
  onBlockInstead,
}: {
  properties: AdminProperty[];
  prefill?: NewBookingPrefill;
  /** The chat this is booked from; the stay is linked to it. */
  chatSessionId?: Id<"conversations">;
  onClose: () => void;
  onCreated: (id: Id<"bookings">) => void;
  onBlockInstead: (target: { propertyId: string; start: string; end: string }) => void;
}) {
  const createBooking = useMutation(api.bookings.commands.createBooking.createBooking);
  const [creationKey] = useState(() => newAttemptKey("booking"));
  const pending = useRef(false);
  // A prefilled archived villa is kept only for a past stay (the calendar filtered to that villa).
  const prefillCheckIn = prefill?.checkIn ?? "";
  const prefillPast = prefillCheckIn !== "" && prefillCheckIn < serverTodayIso();
  const initial = prefill?.another ? undefined :
    properties.find((p) => p._id === prefill?.propertyId && (p.status === "active" || (p.status === "archived" && prefillPast))) ??
    properties.find((p) => p.status === "active");
  const [propertySlug, setPropertySlug] = useState(initial?.slug ?? "");
  const [dates, setDates] = useState({ checkIn: prefill?.checkIn ?? "", checkOut: prefill?.checkOut ?? "" });
  /** "Record past stay": only then can days before today be chosen. */
  const [past, setPast] = useState(prefillPast);
  const [prefilled] = useState(() => {
    const phone = prefill?.guestPhone ?? "";
    const e164 = phone ? normalizeGuestPhone(phone) : null;
    return { guest: { name: prefill?.guestName ?? "", phone: e164 ?? "", email: prefill?.guestEmail ?? "" }, phoneToCheck: e164 ? "" : phone, heardFrom: prefill?.heardFrom ?? null };
  });
  const [guest, setGuest] = useState(prefilled.guest);
  const held = prefill?.held, firstGuests = String(held?.guests ?? 2);
  const [guests, setGuests] = useState(firstGuests);
  const [pickedGuest, setPickedGuest] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [phoneToCheck, setPhoneToCheck] = useState(prefilled.phoneToCheck);
  // "held": not confirmed, and let go when it isn't paid in time. Only the calendar's bar starts one.
  const [status, setStatus] = useState<"confirmed" | "held" | "pending">(held?.untilPaid ? "held" : "confirmed"), confirmed = status === "confirmed";
  // null = follow the default for the dates (no email for a past stay); set once staff choose.
  const [notifyChoice, setNotifyChoice] = useState<boolean | null>(held?.tell === false ? false : null);
  const { approve } = useStaffAccess().capabilities;
  // The price agreed in the bar: an agent's has its own box here, any other is the custom price.
  const [firstPrice] = useState(() => {
    const byAgent = prefill?.bookedThrough === "agent" && approve, nights = prefill?.checkIn && prefill.checkOut ? nightsBetweenIso(prefill.checkIn, prefill.checkOut) : 0;
    const total = held && approve && held.agreed.text.trim() ? agreedTotal(held.agreed, nights) : null;
    return { agreed: held && byAgent ? held.agreed : { text: "", per: "night" as const }, total: total === null || byAgent ? "" : amountText(total), reason: byAgent ? "" : held?.reason ?? "" };
  });
  const [customOn, setCustom] = useState(Boolean(firstPrice.total));
  const [customTotal, setCustomTotal] = useState(firstPrice.total);
  const [typedReason, setCustomReason] = useState(firstPrice.reason);
  const [villaReason, setVillaReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  /** How the guest heard of us: optional, one tap. */
  const [heardFrom, setHeardFrom] = useState<HeardFrom | null>(prefilled.heardFrom);
  /** Where the booking was made (optional), and which agent made it. */
  const [firstThrough] = useState<Through>({ through: prefill?.bookedThrough ?? null, agent: prefill?.agentName ?? "" });
  const [through, setThrough] = useState(firstThrough);
  /** The one price box while an agent booked, instead of the switch, the total and the reason. */
  const [agreed, setAgreed] = useState<Agreed>(firstPrice.agreed);
  const agentPrice = through.through === "agent" && approve;
  /** What a pasted text filled in by a guess, until somebody looks at it. */
  const { guess, looked, mark, any: guessing } = useGuesses();
  const phoneLayout = useIsMobile(640);
  /** On a phone the rest of the form is one tap away. An email there decides whether the guest is written to, so it opens itself. */
  const [more, setMore] = useState(Boolean(prefilled.guest.email || held && (firstPrice.total || firstPrice.agreed.text || held.untilPaid)));
  const moreButton = useRef<HTMLButtonElement>(null);
  /** "More" opened for a picked guest's email: the guest stays in view, so a wrong pick is seen. */
  const openedByPick = useRef(false);
  /** What a picked guest puts into the form. A saved phone the field can't read is shown beside it, to be typed again. */
  const fill = ({ name, phone, email }: Partial<typeof guest>, gone = false) => {
    // Half a number typed here comes back as the field had it.
    const read = phone ? normalizeGuestPhone(phone) ?? (/^\+\d+$/.test(phone) ? phone : undefined) : "";
    if (phone !== undefined) {
      setPhoneToCheck(read === undefined ? phone : "");
      setPhoneError("");
    }
    setGuest((current) => ({ name: name ?? current.name, phone: phone === undefined ? current.phone : read ?? "", email: email ?? current.email }));
    looked([...(name === undefined ? [] : ["name" as const]), ...(phone === undefined ? [] : ["phone" as const]), ...(email === undefined ? [] : ["email" as const])]);
    if (email && !more) {
      openedByPick.current = true;
      setMore(true);
    }
    if (gone) document.getElementById("nb-name")?.focus();
  };
  // A guest who comes back, found by what is typed into these fields. A phone still to be typed again counts as typed.
  const returning = useReturningGuest({ fields: { ...guest, phone: guest.phone || phoneToCheck }, write: fill, date: dates.checkIn || serverTodayIso(), first: held?.found });
  const [language, setLanguage] = useNewGuestLanguage(guest, returning.language ?? prefill?.guestLocale);

  // A stay that started before today is a record of the past: archived villas may be used for it.
  const historical = Boolean(dates.checkIn) && dates.checkIn < serverTodayIso();
  const client = useConvex();
  const listed = properties.filter((p) => p.status === "active" || (p.status === "archived" && (historical || p.slug === propertySlug)));
  const taken = useStayBlockedDates(client, prefill?.another ? listed.map((p) => p._id) : [], dates.checkIn, dates.checkOut);
  // Another villa for the same party: the ones already taken on those nights are left out.
  const villas = prefill?.another ? listed.filter((p) => p.slug === propertySlug || (taken !== null && !taken[p._id]?.length)) : listed;
  const property = properties.find((p) => p.slug === propertySlug);
  const rangePrice = property?.rangedPrice;
  const archivedVilla = property?.status === "archived";
  const availability = useAdminBookingDates(property?._id, dates);
  const { conflicts } = availability;
  const notify = notifyChoice ?? notifyDefault({ checkIn: dates.checkIn || serverTodayIso() });
  const nights = dates.checkIn && dates.checkOut > dates.checkIn ? nightsBetweenIso(dates.checkIn, dates.checkOut) : 0;
  const custom = agentPrice ? Boolean(agreed.text.trim()) : customOn;
  const customAmount = agentPrice ? agreedTotal(agreed, nights) : parseAmount(customTotal);
  const customReason = agentPrice ? agreedWith(through) : typedReason;
  const problem =
    archivedVilla && !historical
      ? "This villa is archived. It can only be used to record a stay that started in the past."
      : archivedVilla && !villaReason.trim()
        ? "Give the reason for recording this stay in an archived villa."
        : custom && customAmount === null && !(agentPrice && !nights && parseAmount(agreed.text) !== null)
          ? agentPrice ? "Enter the agreed price, at most 2 decimals." : "Enter the stay total, at most 2 decimals."
          : custom && !customReason.trim()
            ? "Add the reason for the custom price."
            : "";

  const coupon = useBookingCoupon({ property, dates, custom });

  const [opening] = useState(() => ({ slug: initial?.slug ?? "", checkIn: prefill?.checkIn ?? "", checkOut: prefill?.checkOut ?? "" }));
  const dirty = propertySlug !== opening.slug || dates.checkIn !== opening.checkIn || dates.checkOut !== opening.checkOut || guest.name !== prefilled.guest.name || guest.phone !== prefilled.guest.phone && !returning.asSaved("phone") || guest.email !== prefilled.guest.email && !returning.asSaved("email") || guests !== firstGuests || past !== prefillPast || status !== (held?.untilPaid ? "held" : "confirmed") || notifyChoice !== (held?.tell === false ? false : null) || customOn !== Boolean(firstPrice.total) || customTotal !== firstPrice.total || typedReason !== firstPrice.reason || Boolean(villaReason || coupon.input) || heardFrom !== prefilled.heardFrom || through.through !== firstThrough.through || through.agent !== firstThrough.agent || agreed.text !== firstPrice.agreed.text;
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const close = async () => { if (!saving && await confirmDiscard()) onClose(); };

  // What the guest pays, as shown before Create: the custom price, the code's quote, or the villa rate.
  const range = rangePrice && property && { ...calculateStayRange(rangePrice, property, nights), currency: property.currency, conditions: rangePrice.conditions };
  const total =
    range ? range.dueNow
    : custom ? customAmount
    : coupon.live ? coupon.total
    : property && nights > 0 ? calculateDirectQuote(property, nights).directTotal
    : null;

  // Returning guests: suggest previous bookings matching the phone or email typed so far.
  const phone = useDebounced(guest.phone.trim());
  const email = useDebounced(guest.email.trim());
  const searchable = phone.replace(/\D/g, "").length >= 4 || email.length >= 3;
  const suggestions =
    useQuery(api.bookings.admin.findGuests, searchable ? { phone, email } : "skip")?.filter(
      (s) => `${s.guestPhone}|${s.guestEmail ?? ""}` !== pickedGuest
        // Listed once, when the saved profile of the same name and contact is already there.
        && !returning.found?.before.some((one) => one.name === s.guestName && JSON.stringify(one.contact) === JSON.stringify(maskContact(s.guestPhone, s.guestEmail))),
    ) ?? [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!availability.canSubmit || pending.current || problem || coupon.problem || coupon.waiting || returning.loading) return;
    if (guest.phone.trim() && !isPossiblePhoneNumber(guest.phone)) {
      setPhoneError("Enter a complete phone number for the selected country.");
      document.getElementById("nb-phone")?.focus();
      return;
    }
    setPhoneError("");
    pending.current = true;
    setSaving(true);
    setError("");
    coupon.clearError();
    try {
      const id = await createBooking({
        idempotencyKey: creationKey,
        propertySlug,
        guestName: guest.name.trim(),
        guestPhone: guest.phone.trim(),
        guestEmail: guest.email.trim() || undefined,
        checkIn: dates.checkIn,
        checkOut: dates.checkOut,
        guests: Number(guests),
        confirmed: range ? false : confirmed,
        ...(status === "held" && !range ? { holdUntilPaid: true } : {}),
        ...(held ? handArgs(held, { guests: Number(guests), nights, villaId: property?._id }) : {}),
        // Always explicit, so the server never picks a different email choice than the one shown.
        notifyGuest: notify,
        ...(!range && custom && customAmount !== null ? { priceOverride: { total: customAmount, reason: customReason.trim() } } : {}),
        ...(archivedVilla ? { archivedVillaReason: villaReason.trim() } : {}),
        ...(coupon.toSend ? { couponCode: coupon.toSend } : {}),
        ...(heardFrom ? { heardFrom } : {}),
        ...throughArgs(through),
        guestLocale: language,
        ...(chatSessionId ? { chatSessionId } : {}),
        ...(returning.customerId ? { customerId: returning.customerId } : {}),
      });
      onCreated(id);
    } catch (err) {
      // Everything entered stays, so Create booking can simply be pressed again.
      if (!coupon.refused(err)) setError(errorText(err, "Could not create the booking."));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  // A phone is optional, but one we have and could not read must not be lost by accident.
  const phoneMissing = Boolean(phoneToCheck) && !guest.phone.trim();
  const blockingReason = error || coupon.error || availability.dateError || problem || coupon.problem || (
    coupon.waiting ? "Checking the coupon…"
      : !property ? "Choose a villa."
      : !nights ? "Choose check-in and check-out dates."
      : conflicts ? "These dates overlap an existing booking or block."
      : availability.failed ? "Could not load availability. Unchecked dates cannot be booked."
      : !availability.canSubmit ? "Checking availability…"
      : !guest.name.trim() ? "Enter the guest’s name."
      : returning.loading ? "Getting the guest’s phone and email…"
      : phoneMissing ? "Enter the guest’s saved phone number again." : ""
  );

  const footerError = Boolean(error || coupon.error || availability.failed || availability.dateError || conflicts || problem || coupon.problem);

  const field = (name: keyof typeof guest) => ({
    value: guest[name],
    onChange: (event: { target: { value: string } }) => {
      setGuest((current) => ({ ...current, [name]: event.target.value }));
      returning.type(name, event.target.value);
    },
  });

  function chooseThrough(next: Through) {
    // A total typed before "agent" was chosen goes into the one box.
    if (next.through === "agent" && through.through !== "agent" && approve && customOn && customTotal && !agreed.text) setAgreed({ text: customTotal, per: "stay" });
    setThrough(next);
  }

  function chooseDates(next: { checkIn: string; checkOut: string }) {
    if (next.checkIn < serverTodayIso()) setPast(true);
    setDates(next);
  }

  function fillFrom(found: PastedBooking) {
    const kept = prefill?.proposed && dates.checkIn === prefill.checkIn && dates.checkOut === prefill.checkOut ? { checkIn: "", checkOut: "" } : dates;
    const placed = placePasted(found, {
      ...guest, guests, guestsTouched: guests !== firstGuests, dates: kept, through: through.through,
      priced: customOn || Boolean(customTotal || agreed.text || coupon.input), mayPrice: approve && !rangePrice, currency: property?.currency ?? "THB",
      maxGuests: property ? capacityFor(property, { staff: true }) : undefined,
    });
    const { set } = placed;
    setGuest(withPasted(set));
    if (set.phone) setPhoneError("");
    // Somebody pasted may have been here before: looked for by the surest part of what was read.
    const by = (["phone", "email", "name"] as const).find((name) => set[name]);
    if (by) returning.type(by, set[by]!);
    if (set.guests) setGuests(String(set.guests));
    if (set.dates) chooseDates(set.dates);
    if (set.through) setThrough((now) => ({ ...now, through: set.through! }));
    if (set.total !== undefined) {
      const text = amountText(set.total);
      if (through.through === "agent") setAgreed({ text, per: "stay" });
      else {
        setCustom(true);
        setCustomTotal(text);
        setCustomReason(set.through ? `Price on ${throughText(set.through)}` : "Price in the guest’s message");
      }
    }
    // The price, the email and where it was booked are under "More" on a phone: what was filled in there is in view.
    if (set.email || set.total !== undefined || set.through) {
      openedByPick.current = false;
      setMore(true);
    }
    mark(placed.guesses);
    return placed;
  }

  const statusSwitch = (
    <ToggleGroup variant="segmented" tone="subtle" className="w-fit p-0.5" value={rangePrice ? "pending" : status} onValueChange={value => setStatus(value as typeof status)} aria-label="Booking status" disabled={saving || Boolean(rangePrice)}>
      <ToggleGroupItem className="h-9! pointer-coarse:h-11! data-[state=on]:bg-background! data-[state=on]:text-foreground!" value="confirmed">Confirmed</ToggleGroupItem>{held ? <ToggleGroupItem className="h-9! pointer-coarse:h-11! data-[state=on]:bg-background! data-[state=on]:text-foreground!" value="held" disabled={Boolean(rangePrice)}>Until paid</ToggleGroupItem> : null}<ToggleGroupItem className="h-9! pointer-coarse:h-11! data-[state=on]:bg-background! data-[state=on]:text-foreground!" value="pending">Pending</ToggleGroupItem>
    </ToggleGroup>
  );
  const pendingNote = !confirmed ? <p className="text-xs text-muted-foreground">{status === "held" ? "Holds the dates until the time to pay is over, without emailing the guest." : "Pending is only written down: it is on the calendar, its nights stay free for others, and the guest gets no message."}</p> : null;
  const along = held ? [extraWords(held.extras, { guests: Number(guests), nights, villaId: property?._id }), held.notes && `Note: ${held.notes}`].filter(Boolean).join(" · ") : "";
  const alongNote = along ? <p className="text-xs text-muted-foreground">Added to this booking: {along}</p> : null;
  const villaFields = <>
    <div className="grid content-start gap-1.5">
      <Label id="nb-villa-label" htmlFor="nb-villa">Villa</Label>
      <VillaPicker
        id="nb-villa"
        className="[&>button]:font-normal"
        labelId="nb-villa-label"
        properties={villas}
        value={property?._id}
        onChange={(id) => {
          const next = properties.find((p) => p._id === id);
          if (next) setPropertySlug(next.slug);
        }}
        disabled={saving}
      />
      {prefill?.another && !property ? (
        <p role="status" className="text-xs text-muted-foreground">
          {taken === null ? "Finding villas free on these dates…" : villas.length ? "Only villas free on these dates are listed." : "No villa is free on these dates. Change the dates."}
        </p>
      ) : null}
      {historical && properties.some((p) => p.status === "archived") ? (
        <p className="text-xs text-muted-foreground">Past stay: archived villas are listed too, to record where the guest stayed.</p>
      ) : null}
    </div>
    {archivedVilla ? (
      <div className="grid content-start gap-1.5">
        <Label htmlFor="nb-villa-reason">This villa is archived. Why record this past stay in it? (required)</Label>
        <Input
          id="nb-villa-reason"
          maxLength={500}
          value={villaReason}
          onChange={(event) => setVillaReason(event.target.value)}
          disabled={saving}
        />
      </div>
    ) : null}
  </>;
  const datesField = (
    <Guess {...guess("dates")}>
      <BookingRangePicker
        checkIn={dates.checkIn}
        checkOut={dates.checkOut}
        onChange={setDates}
        isDateDisabled={availability.isDateDisabled}
        unavailableDates={availability.blockedDates}
        onMonthChange={availability.onMonthChange}
        past={past}
      />
    </Guess>
  );
  const pastSwitch = (
    <Label htmlFor="nb-past" className="flex min-h-11 w-fit cursor-pointer items-center gap-3 font-normal">
      <Switch
        id="nb-past"
        checked={past}
        disabled={saving}
        onCheckedChange={(on) => {
          setPast(on);
          if (!on && historical) setDates({ checkIn: "", checkOut: "" });
        }}
      />
      Record past stay
    </Label>
  );
  const otherWays = property && dates.checkIn && dates.checkOut ? <div className="flex flex-wrap items-center gap-x-6">
    <Button type="button" variant="ghost" className="-ms-2 w-fit justify-start px-2 text-sm text-muted-foreground" disabled={saving}
      onClick={async () => { if (await confirmDiscard()) onBlockInstead({ propertyId: property._id, start: dates.checkIn, end: dates.checkOut }); }}>
      <Ban aria-hidden className="size-4" />
      Block these dates instead
    </Button>
    {property.status === "active" && !historical && nights && !conflicts && availability.canSubmit ? <CopyStayLink slug={property.slug} checkIn={dates.checkIn} checkOut={dates.checkOut} disabled={saving} /> : null}
  </div> : null;
  const nameField = (
    <Guess {...guess("name")}>
      <Label htmlFor="nb-name">Guest name</Label>
      <Input id="nb-name" required {...field("name")} />
    </Guess>
  );
  const guestsField = (
    <Guess {...guess("guests")}>
      <Label htmlFor="nb-guests">Guests{property ? ` (max ${staffCapacityLabel(property)})` : ""}</Label>
      <GuestCountField id="nb-guests" value={guests} max={property ? capacityFor(property, { staff: true }) : undefined} onChange={setGuests} describedBy="nb-guests-hint" />
      {property ? <p id="nb-guests-hint" className="sr-only">Max {staffCapacityLabel(property)}</p> : null}
    </Guess>
  );
  const languageField = <GuestLanguageField id="nb-language" value={language} onChange={setLanguage} emails disabled={saving} />;
  const phoneField = (
    <Guess {...guess("phone")}>
      <Label htmlFor="nb-phone">Phone (optional)</Label>
      <PhoneInput
        id="nb-phone"
        defaultCountry="TH"
        disabled={saving}
        countrySelectComponent={DeskPhoneCountrySelect}
        autoComplete="off"
        value={guest.phone}
        onChange={(phone) => { setGuest((current) => ({ ...current, phone: phone ?? "" })); setPhoneError(""); returning.type("phone", phone ?? ""); }}
        aria-invalid={Boolean(phoneError)}
        aria-describedby={phoneError ? "nb-phone-error" : undefined}
        className="[&_input]:placeholder:text-muted-foreground"
      />
      {phoneError ? <p id="nb-phone-error" role="alert" className="text-sm text-destructive">{phoneError}</p> : null}
      {phoneToCheck ? (
        <p className="text-sm text-muted-foreground">
          Saved phone: {phoneToCheck}. Select the country and re-enter this number before booking.
        </p>
      ) : null}
    </Guess>
  );
  const emailField = (
    <Guess {...guess("email")}>
      <Label htmlFor="nb-email">Email (optional)</Label>
      <Input id="nb-email" type="email" autoComplete="off" {...field("email")} />
    </Guess>
  );
  const returningGuests = <>
    <PickedGuest guest={returning} />
    <ReturningGuestList
      guest={returning}
      staying={dates.checkIn || serverTodayIso()}
      also={suggestions.map((s) => ({
        key: `${s.guestPhone}|${s.guestEmail ?? ""}`,
        name: s.guestName,
        detail: `${[s.guestPhone, s.guestEmail].filter(Boolean).join(" · ")} · ${s.stays} ${s.stays === 1 ? "booking found" : "bookings found"}, last ${displayDate(s.lastCheckIn)}`,
        onPick: () => {
          fill({ name: s.guestName, phone: s.guestPhone, email: s.guestEmail ?? "" });
          setPickedGuest(`${s.guestPhone}|${s.guestEmail ?? ""}`);
          returning.forget();
        },
      }))}
    />
  </>;
  const notifyFields = <>
    {/* The email choice only matters once there is an email to send to. */}
    {confirmed && guest.email.trim() ? (
      <NotifyGuestField
        id="nb-notify"
        guestEmail={guest.email.trim()}
        checked={notify}
        onChange={setNotifyChoice}
        action="this booking"
      />
    ) : null}
    {historical && guest.email.trim() && notifyChoice === null ? (
      <p className="-mt-2 text-xs text-muted-foreground">Past stay · Email off by default</p>
    ) : null}
  </>;
  const villaRate = property ? `${formatMoney(property.pricePerNight, property.currency)}/night${property.directDiscountPercent ? ` · direct −${basisPointsToPercent(property.directDiscountPercent)}%` : ""}` : undefined;
  const priceSection = (
    <section aria-labelledby="nb-price-title" className="grid gap-4 sm:grid-cols-2 sm:items-start">
      <h3 id="nb-price-title" className="text-base font-semibold sm:col-span-2">Price</h3>
      {range ? <StayRangeSummary offer={range} className="text-sm" /> : agentPrice ? (
        <Guess {...guess("total")}>
          <AgreedPrice id="nb-agreed" value={agreed} onChange={setAgreed} reason={customReason} nights={nights} currency={property?.currency ?? "THB"} villaRate={villaRate} disabled={saving} />
        </Guess>
      ) : <Guess {...guess("total")}>
        <Label htmlFor="nb-custom" className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
          <span className="grid min-w-0 gap-1">
            <span id="nb-custom-label">{approve ? "Custom price" : "Villa price"}</span>
            {!custom && dates.checkIn && dates.checkOut && !conflicts ? <span className="font-sans text-xs font-normal tabular-nums text-muted-foreground">{villaRate}</span> : null}
          </span>
          {approve ? <Switch id="nb-custom" checked={custom} disabled={saving} onCheckedChange={setCustom} aria-labelledby="nb-custom-label" /> : null}
        </Label>
        {custom ? (
          <>
            <div className="grid gap-1.5 pb-3">
              <Label htmlFor="nb-custom-total">Stay total ({property?.currency ?? "THB"})</Label>
              <Input
                id="nb-custom-total"
                inputMode="decimal"
                value={customTotal}
                onChange={(event) => setCustomTotal(event.target.value)}
                aria-invalid={customAmount === null}
                disabled={saving}
              />
            </div>
            <div className="grid gap-1.5 pb-3">
              <Label htmlFor="nb-custom-reason">Reason (required)</Label>
              <Input
                id="nb-custom-reason"
                maxLength={500}
                value={typedReason}
                onChange={(event) => setCustomReason(event.target.value)}
                placeholder="Negotiated rate, long-stay discount…"
                disabled={saving}
              />
            </div>
          </>
        ) : null}
      </Guess>}
      <BookingCouponField coupon={coupon} property={property} dates={dates} custom={custom} ranged={Boolean(range)} disabled={saving} />
    </section>
  );
  const throughField = <Guess {...guess("through")}><BookedThroughField id="nb-through" value={through} onChange={chooseThrough} disabled={saving} /></Guess>;
  const heardField = (
    <div className="grid content-start gap-1.5">
      <p id="nb-heard-label" className="text-xs font-medium text-muted-foreground">
        Heard from <span className="font-normal">(optional)</span>
      </p>
      <HeardFromChips labelledBy="nb-heard-label" value={heardFrom} onChange={setHeardFrom} disabled={saving} />
    </div>
  );
  /** Something under "More" stops the booking, so it can't stay folded. */
  const moreOpen = more || Boolean(coupon.error || coupon.problem) || custom && Boolean(problem);

  return (
    <Dialog open onOpenChange={(next) => (next || saving ? undefined : void close())}>
      <DialogContent className="h-auto max-h-[calc(100dvh-1rem)] max-sm:h-dvh max-sm:max-h-dvh grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden p-5 pb-0 max-md:pb-0 max-sm:pt-[calc(1.25rem+var(--strip))] sm:max-w-2xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl font-semibold">{historical ? "Record past stay" : "New booking"}</DialogTitle>
          <DialogDescription className="sr-only">Villa, dates and guest</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex h-full min-h-0 min-w-0 flex-col gap-0 overflow-hidden">
          <fieldset disabled={saving} className={cn("relative -mx-5 grid min-h-0 flex-1 content-start overflow-y-auto px-5 pb-5 [&_label:not(:has(input))]:text-xs [&_label:not(:has(input))]:text-muted-foreground [&_input]:placeholder:text-muted-foreground", phoneLayout ? "gap-4" : "gap-6")}>
            <PasteBooking onRead={fillFrom} onDates={chooseDates} disabled={saving} starts={prefill?.paste} />
            {phoneLayout ? <>
              {/* On a phone what every booking needs comes first, in the order it is said on the phone; the rest is one tap away. */}
              {nameField}
              {phoneField}
              {returningGuests}
              {datesField}
              {villaFields}
              {guestsField}
              <div className="grid">
                <Button ref={moreButton} type="button" variant="ghost" className="-mx-2 min-h-11 justify-between px-2 text-sm" aria-expanded={moreOpen} aria-controls="nb-more" onClick={() => { openedByPick.current = false; setMore(!moreOpen); }}>
                  <span>More <span className="font-normal text-muted-foreground">· price, email, where from</span></span>
                  <ChevronDown aria-hidden className={cn("size-4 text-muted-foreground transition-transform motion-reduce:transition-none", moreOpen && "rotate-180")} />
                </Button>
                <ExpandableContent open={moreOpen} id="nb-more" onOpened={() => { if (!guessing && !openedByPick.current) moreButton.current?.scrollIntoView({ block: "start", behavior: "instant" }); }}>
                  <div className="grid gap-6 pt-3">
                    {throughField}
                    {priceSection}
                    {emailField}
                    {languageField}
                    {notifyFields}
                    {heardField}
                    <div className="grid justify-items-start gap-2">{statusSwitch}{pendingNote}{alongNote}{pastSwitch}{otherWays}</div>
                  </div>
                </ExpandableContent>
              </div>
            </> : <>
              <section aria-labelledby="nb-stay-title" className="grid gap-4">
                <div className="flex items-center justify-between gap-3"><h3 id="nb-stay-title" className="text-base font-semibold">Stay</h3>{statusSwitch}</div>
                {villaFields}
                {datesField}
                <div className="flex flex-wrap items-center justify-between gap-x-6">{pastSwitch}{otherWays}</div>
                {pendingNote}
                {alongNote}
              </section>
              <section aria-labelledby="nb-guest-title" className="grid gap-4">
                <h3 id="nb-guest-title" className="text-base font-semibold">Guest</h3>
                <div className="grid grid-cols-[minmax(0,1fr)_auto_9rem] items-start gap-4">
                  {nameField}
                  {guestsField}
                  {languageField}
                </div>
                <div className="grid grid-cols-2 gap-4">
                  {phoneField}
                  {emailField}
                </div>
                {returningGuests}
                {notifyFields}
              </section>
              {throughField}
              {heardField}
              {priceSection}
            </>}
          </fieldset>
          {/* Separate from the scroller: the footer never covers a field. */}
          <DialogFooter className="-mx-5 shrink-0 flex-col gap-2 border-t border-border bg-card px-5 pt-3 shadow-[0_-8px_12px_-10px_rgb(0_0_0/0.15)] pb-[max(env(safe-area-inset-bottom),1rem)] sm:flex-col sm:items-stretch">
            <div className="flex w-full flex-wrap items-center justify-between gap-3">
              <p className="min-w-[min(6rem,100%)] flex-1 text-xs" aria-live="polite" data-sentence-budget="ignore">
                <span className="block font-sans text-lg font-semibold tabular-nums">Total {total !== null ? formatMoney(total, property?.currency ?? "THB") : "—"}</span>{" "}
                {nights > 0 ? <span className="text-muted-foreground">{nights} {nights === 1 ? "night" : "nights"}</span> : null}
              </p>
              <Button type="submit" className="shrink-0 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100" disabled={saving || !availability.canSubmit || Boolean(problem) || Boolean(coupon.problem) || coupon.waiting || !guest.name.trim() || returning.loading || phoneMissing}>
                {saving ? <Spinner className="text-current" /> : null}
                Create booking
              </Button>
            </div>
            {blockingReason ? <p className={`text-pretty text-xs ${footerError ? "text-destructive" : "text-muted-foreground"}`} role={footerError ? "alert" : (availability.loading && !availability.canSubmit) || coupon.waiting || returning.loading ? "status" : undefined} aria-live="polite">{blockingReason}</p> : null}
            {conflicts && property ? <HeldDates propertyId={property._id} checkIn={dates.checkIn} checkOut={dates.checkOut} /> : null}
            {availability.failed ? <Button type="button" variant="ghost" size="sm" className="-ms-3 self-start" disabled={saving} onClick={availability.retry}>Retry availability</Button> : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
