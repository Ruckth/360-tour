import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import { useRef, useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useBookingEditQuote } from "@/components/admin/useBookingEditQuote";
import { Spinner } from "@/components/ui/spinner";
import type { AdminBooking } from "@/lib/admin/booking-types";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { changeArgs, changedPrice } from "@/lib/admin/in-hand/stay-change";
import { datesWords, dayWords, MOST_NIGHTS, planVillas, priceWords, stayAt, stayPrice, type HandVilla, type Standing, type StayPlace } from "@/lib/admin/in-hand/villas";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { useStayNews } from "./Tell";

export type NightAdded = { id: Id<"bookings">; key: string; day: string; message: string; undo: boolean };
const LINE = "flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:hover:bg-transparent";
const PRICE = "shrink-0 text-muted-foreground tabular-nums";
/** Other villas offered at once; the calendar shows the rest. */
const MOST_OFFERED = 3;

/**
 * "1 more night" on the card of a stay: the arrival never moves. When the night is free one press books it, at the price
 * that stands beside it. When it isn't, the whole stay can go to another villa: one stay can't be in two.
 */
export function MoreNight({ booking, villas, standing, today, onHold, onSaved }: {
  booking: AdminBooking;
  villas: readonly HandVilla[];
  standing: readonly Standing[];
  today: string;
  /** Chosen: the whole stay goes into the hand there, to be looked at before it is saved. */
  onHold: (place: Pick<StayPlace, "villaId" | "from" | "to">) => void;
  onSaved: (added: NightAdded) => void;
}) {
  const { approve } = useStaffAccess().capabilities, detail = useQuery(api.bookings.admin.getForAdmin, useForReach({ bookingId: booking._id }));
  const { checkIn, checkOut, propertyId } = booking, to = addDays(checkOut), nights = booking.nights + 1, villa = villas.find((one) => one._id === propertyId), name = firstName(booking.guestName) || "The guest";
  const whole = nights <= MOST_NIGHTS, open = useQuery(api.bookings.calendar.openStays.openStays, { from: whole ? checkIn : checkOut, to, bookingId: booking._id });
  const row = open?.find((one) => one.propertyId === propertyId), free = Boolean(row?.taken && !row.taken.includes(checkOut)), asks = row?.asks.find((one) => one.from <= checkOut && checkOut < one.to);
  const agreed = detail?.priceOverride ?? null, locked = agreed !== null && !approve;
  const quote = useBookingEditQuote(detail && villa && free && !locked ? { bookingId: detail._id, propertySlug: villa.slug, checkIn, checkOut: to, guests: detail.guests, revision: detail.revision, ...(agreed ? { clearPriceOverride: true } : {}) } : null);
  const here = quote.status === "ready" ? quote.quote : null, price = detail && changedPrice(detail, { nights, here, keep: agreed !== null, from: villa?.name ?? "" });
  const news = useStayNews(detail, to, today), more = detail && here && price ? price.total - detail.total : null;

  const save = useMutation(api.bookings.commands.editBooking.editBooking), attempt = useRef<{ what: string; key: string } | null>(null), busy = useRef(false);
  const [saving, setSaving] = useState(false), [error, setError] = useState(""), [asking, setAsking] = useState(false);
  async function add() {
    if (!detail || !price || more === null || busy.current) return;
    const args = changeArgs(detail, { villaId: propertyId, from: checkIn, to }, { ...price.args, notifyGuest: news.tell });
    // One key for one night, also when it is sent again after a lost answer.
    const what = JSON.stringify(args), key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const done = await save({ ...args, undoKey: key });
      onSaved({ id: detail._id, key, day: checkOut, message: `${name} stays until ${dayWords(to)}, ${formatMoney(more, price.currency)} more.${news.said}`, undo: done?.undo === true });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t add the night. Try again."));
    }
  }

  // Not for a villa nobody can book now; its stay is changed in its details.
  if (detail === null || !villa || (open && !row)) return null;
  if (locked) return <p className="px-2.5 text-xs text-muted-foreground">The price was agreed with {name}, so a manager adds a night.</p>;
  const problem = error || (quote.status === "error" ? quote.message : "");
  if (!open || free) return (
    <div>
      <button type="button" className={LINE} disabled={saving || more === null} aria-describedby={problem ? "more-night-problem" : undefined} onClick={() => void add()}>
        <span className="font-medium">1 more night<span className="block text-xs font-normal text-muted-foreground">until {dayWords(to)}{asks ? <span className="text-amber-800 dark:text-amber-300">, ask {asks.name.trim()} first</span> : null}</span></span>
        {saving || !problem && more === null ? <Spinner label={saving ? "Saving" : "Checking the price"} /> : more === null ? null : <span className={PRICE}>{formatMoney(more, detail?.currency ?? villa.currency)}</span>}
      </button>
      {problem ? <p id="more-night-problem" role="alert" className="px-2.5 text-xs text-destructive">{problem}</p> : null}
    </div>
  );

  const next = standing.find((one) => one.villaId === propertyId && one.from <= checkOut && checkOut < one.to);
  const plan = whole ? planVillas({ villas: villas.filter((one) => one._id !== propertyId && !one.rangedPrice), open, from: checkIn, to, since: checkIn, nights, guests: booking.guests, arrival: checkIn }) : null;
  const places = (plan?.villas ?? []).flatMap((one) => { const place = plan && stayAt(plan, one.villa._id, checkIn); return place ? [{ place, villa: one.villa, cost: stayPrice(one.villa, nights) }] : []; })
    .sort((a, b) => Number(a.place.asks !== null) - Number(b.place.asks !== null) || a.cost.from - b.cost.from).slice(0, MOST_OFFERED);
  return (
    <div>
      <button type="button" className={LINE} aria-expanded={asking} onClick={() => setAsking(!asking)}>
        <span className="font-medium">1 more night<span className="block text-xs font-normal text-muted-foreground">until {dayWords(to)}</span></span>
        <span className={PRICE}>taken</span>
      </button>
      {asking ? (
        <div className="grid gap-1 pt-1">
          <p className="px-2.5 text-xs text-muted-foreground">
            {villa.name} is {next ? next.who ? `taken by ${next.who} from ${dayWords(next.from)}` : `blocked from ${dayWords(next.from)}` : "taken that night"}.{" "}
            {places.length ? `One stay can’t be in two villas, so the whole stay moves${booking.stayStatus ? ", with the nights already slept" : ""}:` : "No other villa is free for the whole stay, and one stay can’t be in two villas."}
          </p>
          {places.map(({ place, villa: one, cost }) => (
            <button key={place.villaId} type="button" className={LINE} onClick={() => onHold(place)}>
              <span className="min-w-0 break-words">{one.name}<span className="block text-xs text-muted-foreground">{datesWords(place)}{place.asks ? `, ask ${place.asks} first` : ""}</span></span>
              <span className={PRICE}>{priceWords(cost)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
