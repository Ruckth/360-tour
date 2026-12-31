import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { balanceText, paidForPreview } from "@/components/admin/admin-bookings-shared";
import { couponNote } from "@/components/admin/booking-edit-price";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useBookingEditQuote } from "@/components/admin/useBookingEditQuote";
import { MovingGuests, useMovingGuests } from "@/components/admin/villa-move/MovingGuests";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { changeArgs, changedPrice, keptPrice, nightsOf } from "@/lib/admin/in-hand/stay-change";
import { datesWords, dayWords, nightsText, priceWords, stayPrice, type HandVilla, type StayPlace } from "@/lib/admin/in-hand/villas";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { Choice, Lines } from "./Choice";
import { Frame, type Main } from "./Frame";
import { SayLine } from "./Places";
import type { StaySceneStore, StayStart } from "./stay-scene";
import { DaysTray, StayColours, villaLines } from "./StayChoices";
import type { StayGiven } from "./StayHand";
import { Tick, useStayNews } from "./Tell";
import { useStays } from "./use-stays";
import { useSame } from "./use-still";

export type StayMoved = { id: Id<"bookings">; key: string; from: string; villaId: Id<"properties">; message: string; /** The server can take it back. */ undo: boolean };

/** A stay that moves: its old place stays its own until it is saved, and the price is shown before and after. */
export function MoveStayHand({ start, store, given: { villas, shown, standing }, onDay, onClose, onGone, onWindow, onSaved }: {
  start: Extract<StayStart, { kind: "move" }>;
  store: StaySceneStore;
  given: StayGiven;
  onDay: (day: string) => void;
  onClose: () => void;
  /** Somebody else cancelled it meanwhile. */
  onGone: (message: string) => void;
  /** A stay at a price range has terms of its own: its window asks for them. */
  onWindow: (place: Pick<StayPlace, "villaId" | "from" | "to">) => void;
  onSaved: (moved: StayMoved) => void;
}) {
  const { approve } = useStaffAccess().capabilities, detail = useQuery(api.bookings.admin.getForAdmin, useForReach({ bookingId: start.booking._id }));
  const stay = detail ?? start.booking, ranged = Boolean(stay.rangeOffer), agreed = detail?.priceOverride ?? null;
  const name = firstName(stay.guestName) || "Guest", gone = detail === null || detail?.status === "cancelled" || detail?.stayStatus === "checked_out";
  const own = useSame({ villaId: stay.propertyId, from: stay.checkIn, to: stay.checkOut });
  const [nights, setNights] = useState(() => start.to ? nightsOf(start.to) : stay.nights), [arrival, setArrival] = useState(() => start.to && nightsOf(start.to) !== stay.nights ? start.to.from : undefined);
  const [picked, setWish] = useState<Id<"properties">>(), wish = ranged ? own.villaId : picked;
  const [keep, setKeep] = useState<boolean | null>(null), keeps = keep ?? agreed !== null, [saving, setSaving] = useState(false), [error, setError] = useState("");
  // A stay with a fixed price can't go to a villa whose last price is set later.
  const there = useSame(villas.filter((villa) => ranged || !villa.rangedPrice || villa._id === own.villaId)), others = useSame(standing.filter((one) => one.villaId !== own.villaId || one.from !== own.from || one.to !== own.to));
  // Its own villa charges the nights it has as they were booked.
  const { total: was, currency, nights: had } = stay, cost = useCallback((villa: HandVilla, many: number) => villa._id === own.villaId && many === had ? formatMoney(was, currency) : priceWords(stayPrice(villa, many)), [own.villaId, had, was, currency]);
  const [charged, setCharged] = useState<{ at: string; words: string } | null>(null);
  const [first] = useState(() => ({ from: start.to?.from ?? own.from, villaId: start.to?.villaId ?? own.villaId, keep: "villa" as const }));
  const stays = useStays({
    villas: there, nights, guests: stay.guests, wish, arrival, title: name, cost, held: charged?.words,
    moving: { bookingId: stay._id, at: own, stays: Boolean(stay.stayStatus) }, first,
    shown, onDay, standing: others, store, saving, onChoose: useCallback(() => setError(""), []),
  });
  const { place, plan, words, nameOf, problem, fixed, today, note, waiting, setChosen, setNote } = stays;
  const moved = place !== null && !(place.villaId === own.villaId && place.from === own.from && place.to === own.to), to = moved && !waiting ? place : null;

  const slug = villas.find((villa) => villa._id === to?.villaId)?.slug;
  const quote = useBookingEditQuote(detail && to && slug && !gone && !ranged ? {
    bookingId: detail._id, propertySlug: slug, checkIn: to.from, checkOut: to.to, guests: detail.guests, revision: detail.revision, ...(agreed ? { clearPriceOverride: true } : {}),
  } : null);
  const here = quote.status === "ready" ? quote.quote : null, price = changedPrice(stay, { nights, here, keep: keeps && approve, from: nameOf(own.villaId) });
  const guests = useMovingGuests(quote), news = useStayNews(detail, to?.to, today);
  // What the calendar says about the chosen place is what will be charged there.
  const at = to && price && here ? `${to.villaId} ${to.from} ${to.to}` : "", says = at && price ? formatMoney(price.total, price.currency) : "";
  if (at && (charged?.at !== at || charged.words !== says)) setCharged({ at, words: says });
  else if (!at && charged) setCharged(null);

  // Somebody else changed it while it was in the hand: said, and what was chosen here stays chosen.
  const now = `${words(own)}, ${formatMoney(was, currency)}`, [seen, setSeen] = useState(now);
  if (!saving && seen !== now) {
    setSeen(now);
    setNote(`Somebody just changed this stay. Now ${now}.`);
  }
  useEffect(() => { if (gone && !saving) onGone(`${name}’s stay was just changed by somebody else. Open it again.`); }, [gone, saving, name, onGone]);

  useUnsavedGuard(saving, { search: false });
  const save = useMutation(api.bookings.commands.editBooking.editBooking), attempt = useRef<{ what: string; key: string } | null>(null), busy = useRef(false);
  async function submit() {
    if (!detail || !to || !price || !here || guests.blocked || busy.current) return;
    const args = changeArgs(detail, to, { ...price.args, ...guests.args, notifyGuest: news.tell });
    // One key for one move, also when it is sent again after a lost answer.
    const what = JSON.stringify(args), key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const done = await save({ ...args, undoKey: key });
      onSaved({ id: detail._id, key, from: to.from, villaId: to.villaId, message: `${name} moved to ${words(to)}`, undo: done?.undo === true });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t move the stay. Try again."));
    }
  }

  const off = { run: () => {}, off: true }, locked = agreed !== null && !approve;
  const where = to && (to.villaId !== own.villaId ? nameOf(to.villaId) : to.from === own.from ? nightsText(nights) : datesWords(to));
  const total = price && formatMoney(price.total, price.currency), about = to && [to.villaId === own.villaId && to.from !== own.from ? nameOf(to.villaId) : datesWords(to), !ranged && here && total].filter(Boolean).join(" · ");
  const label = to && (to.villaId === own.villaId && to.from === own.from ? `Change to ${where}` : `Move to ${where}`);
  const main: Main = saving ? { label: "Saving…", ...off }
    : locked || problem ? { label: "Can’t be moved", ...off }
    : !plan || detail === undefined ? { label: "Looking for places…", ...off }
    : !place ? stays.others === null ? { label: "Looking for the next free nights…", ...off } : stays.others.length ? { label: `See ${datesWords(stays.others[0])}`, detail: `${nameOf(stays.others[0].villaId)} is free then`, run: () => { if (arrival) setArrival(stays.others![0].from); stays.choose(stays.others![0]); } } : { label: "No free nights", ...off }
    : !moved ? { label: "Tap an empty place", ...off }
    : !to ? { label: "Looking for places…", ...off }
    : ranged ? { label: "Go on in the window", detail: words(to), run: () => onWindow(to) }
    : quote.status === "error" ? { label: "Can’t be moved there", ...off }
    : !here ? { label: "Checking the price…", ...off }
    : { label: label!, detail: about!, ...(guests.blocked ? off : { run: () => void submit() }) };

  const [tray, setTray] = useState<"villa" | "days" | "colours" | null>(null), [chose, setChose] = useState(false);
  const opens = (which: "villa" | "days" | "colours") => ({ open: tray === which, disabled: saving, chose, onOpenChange: (open: boolean) => { setChose(false); setTray(open ? which : null); } });
  const done = () => { setChose(true); setTray(null); };
  const paid = paidForPreview(stay), balance = price && here && paid !== undefined && price.currency === currency ? balanceText(price.total, stay, currency) : null;
  const kept = keptPrice(stay, nights), coupon = here && couponNote(here, stay.promotion?.code);
  return (
    <Frame
      label="Move a stay" testid="move-stay" escapes main={main} busy={saving} closeLabel="Close without moving" onClose={onClose}
      who={<>
        <p className="text-base leading-tight font-semibold">{stay.guestName}</p>
        <p className="text-xs text-muted-foreground">{nightsText(nights)}{nights === had ? "" : `, was ${had}`} · {stay.guests} {stay.guests === 1 ? "guest" : "guests"}</p>
      </>}
      choices={<>
        {ranged ? null : (
          <Choice label="Villa" value={wish ? nameOf(wish) : "Any villa"} quiet={!wish} {...opens("villa")}>
            <Lines
              label="Villa" searchable={there.length > 8} value={wish ?? ""} lines={[{ value: "", label: "Any villa" }, ...villaLines(there, { guests: stay.guests, nights, arrival: fixed ? own.from : arrival }, stays)]}
              onChoose={(id) => {
                const villaId = id ? id as Id<"properties"> : undefined;
                setWish(villaId);
                // The days go along to that villa, or the closest it has.
                if (villaId) setChosen((before) => ({ from: before?.from ?? own.from, villaId, keep: "villa" }));
                done();
              }}
            />
          </Choice>
        )}
        {fixed ? null : (
          <Choice label="Days" value={arrival ? `From ${dayWords(arrival)}` : "Any days"} quiet={!arrival} {...opens("days")}>
            <DaysTray
              arrival={arrival} place={place} nights={nights} today={today} onDone={done}
              onDays={(next) => {
                setArrival(next.arrival);
                if (next.nights) setNights(next.nights);
                if (next.arrival) setChosen((before) => ({ from: next.arrival!, villaId: before?.villaId, keep: "days" }));
              }}
            />
          </Choice>
        )}
        {approve && moved && !ranged && kept !== null && (keeps || price?.offers) ? <Tick checked={keeps} disabled={saving} onChange={setKeep}>Keep {formatMoney(kept, currency)}</Tick> : null}
        {moved && !ranged && !locked ? news.tick(saving) : null}
        <Choice label="What the colours mean" value="" icon={<MoreHorizontal aria-hidden className="size-4" />} quiet {...opens("colours")}>
          <div className="p-1.5">
            <p className="pb-2 text-sm font-medium">What the colours mean</p>
            <StayColours held="Where this stay goes" moves />
          </div>
        </Choice>
      </>}
      line={<>
        <SayLine
          error={error || problem || (locked ? `${formatMoney(was, currency)} was agreed with ${name}, so a manager moves this stay.` : null) || (quote.status === "error" ? quote.message : null)}
          note={note} noted={Boolean(note)} saving={saving} savingText="No connection. This is moved as soon as you are back online."
          warning={place?.asks ? `${place.asks}’s stay there isn’t confirmed: ask first, or just move it.` : null}
          steps={place ? { canStep: stays.canStep, step: stays.step, icons: [ChevronLeft, ChevronRight], ...(fixed || arrival ? { labels: ["Previous villa", "Next villa"] as [string, string] } : {}) } : null}
        >
          {!moved ? `Now ${now}. ${fixed ? "The arrival stays, so only the villa can change: tap an empty place." : "Tap an empty place to move it."}`
            : here ? <>Price here is {formatMoney(here.total, here.currency)}, was {formatMoney(was, currency)}{nights === had ? "" : ` for ${nightsText(had)}`}.{coupon ? ` ${coupon}.` : ""}{balance ? ` ${balance.text} after it.` : ""}{news.line}</>
            : ranged ? `Was ${words(own)}. This stay has a price range, so its window asks for the rest.` : ""}
        </SayLine>
        {to && here ? <MovingGuests id="move-guests" moving={guests} villa={nameOf(to.villaId)} disabled={saving} /> : null}
      </>}
    />
  );
}
