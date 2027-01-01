import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import { capacityFor } from "convex/shared/guestCapacity";
import { resortTodayIso } from "convex/shared/time";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { datesWords, dayWords, firstStay, furtherToAsk, nearestDays, nearestStay, nightsText, nightsToAsk, planVillas, priceWords, stayAt, stayPrice, stayTiles, stepStay, whyNotStay, type HandVilla, type Standing, type StayPlace, type WantedStay } from "@/lib/admin/in-hand/villas";
import { formatMoney } from "@/shared/format";
import { focusMain } from "./Choice";
import type { HeldStay, StaySceneStore, VillaLook } from "./stay-scene";
import { useQuarterHour, useStill } from "./use-still";

type VillaId = Id<"properties">;
/** What somebody pointed at, and what matters more if it is taken. */
export type ChosenStay = WantedStay & { keep: "villa" | "days" };

const same = (a: Pick<StayPlace, "villaId" | "from" | "to"> | null | undefined, b: Pick<StayPlace, "villaId" | "from" | "to"> | null | undefined) =>
  a?.villaId === b?.villaId && a?.from === b?.from && a?.to === b?.to;

const listCost = (villa: HandVilla, nights: number) => priceWords(stayPrice(villa, nights));

/**
 * Where the stay in the hand fits, and which place is chosen: for a new stay and for one that moves. It asks the server,
 * follows what others book meanwhile, and gives the calendar what to draw (stay-scene.ts).
 */
export function useStays({ villas, nights, guests, wish, arrival, moving, first, title, cost = listCost, held: charged, shown, onDay, standing, store, saving, onChoose }: {
  /** Every villa that can be booked, in the calendar's order. */
  villas: readonly HandVilla[];
  nights: number; guests: number; wish?: VillaId;
  /** The one day they asked for. */
  arrival?: string;
  /** A stay that moves: where it is now. `stays`: the guest is in the villa, so only the villa can change. */
  moving?: { bookingId: Id<"bookings">; at: { villaId: VillaId; from: string; to: string }; stays: boolean };
  first: ChosenStay | null;
  title: string;
  /** What the nights cost in a villa, when that isn't its own price; and what the chosen place will cost, once that is known. */
  cost?: (villa: HandVilla, nights: number) => string; held?: string;
  /** The days on screen. */
  shown: { from: string; to: string };
  onDay: (day: string) => void;
  standing: readonly Standing[];
  store: StaySceneStore;
  saving: boolean;
  onChoose: () => void;
}) {
  const now = useStill(useQuarterHour()), today = resortTodayIso(now), own = moving?.at;
  // An arrival that is over stays what it is: such a stay can only change villa.
  const kept = own && (moving.stays || own.from < today) ? own.from : undefined, since = kept ?? today, onlyDay = kept ?? arrival;
  const [chosen, setChosen] = useState(first), [note, setNote] = useState("");

  const { from: shownFrom, to: shownTo } = shown, at = onlyDay ?? chosen?.from;
  const asked = useMemo(() => nightsToAsk({ from: shownFrom, to: shownTo }, nights, since, at ? { from: at, to: addDays(at, nights) } : undefined), [shownFrom, shownTo, nights, since, at]);
  const { from, to } = asked, bookingId = moving?.bookingId;
  const question = `${from} ${to}`, open = useQuery(api.bookings.calendar.openStays.openStays, { from, to, bookingId });
  const live = useMemo(() => ({ question, open, standing }), [question, open, standing]);
  // An answer about other nights than those on screen says nothing about them.
  const seen = useStill(live), answer = seen.question === question ? seen.open : undefined;
  const plan = useMemo(() => answer && planVillas({ villas, open: answer, from, to, since, nights, guests, wish, arrival: onlyDay }), [answer, villas, from, to, since, nights, guests, wish, onlyDay]);
  const nameOf = useCallback((id: string) => villas.find((villa) => villa._id === id)?.name ?? "Villa", [villas]);
  const words = useCallback((one: Pick<StayPlace, "villaId" | "from" | "to">) => `${nameOf(one.villaId)}, ${datesWords(one)}`, [nameOf]);

  // Months away from what was chosen it is let go: the first place on screen is offered again.
  const wanted = asked.reaches ? chosen : null;
  const stays = own !== undefined && wish === undefined && addDays(own.from, nights) === own.to && (wanted === null || wanted.villaId === own.villaId && wanted.from === own.from);
  const place = useMemo((): StayPlace | null => {
    if (!plan) return null;
    // Where it is now is no question, also when it couldn't be booked there today.
    if (stays) return { ...own, asks: null };
    if (wanted) return nearestStay(plan, wanted, wanted.keep);
    const soonest = firstStay(plan, shownFrom);
    return soonest && (onlyDay !== undefined || soonest.from < shownTo) ? soonest : null;
  }, [plan, stays, own, wanted, shownFrom, shownTo, onlyDay]);

  // Says so when the place changed without this person's doing, or when it no longer suits what they chose.
  const ask = [nights, guests, wish, onlyDay].join(), page = wanted ? "" : shownFrom;
  const [last, setLast] = useState<{ ask: string; page: string; chosen: ChosenStay | null; place: StayPlace | null } | null>(null);
  if (plan && (!last || last.ask !== ask || last.page !== page || last.chosen !== chosen || !same(last.place, place))) {
    const byOthers = last?.ask === ask && last.page === page && last.chosen === chosen ? last.place : null;
    let next = chosen;
    if (byOthers) {
      setNote(`${words(byOthers)} ${byOthers.from < since ? "has passed" : "was just taken"}.${place ? ` Now ${words(place)}.` : ""}`);
      // It stays where it is now, also when the first place opens up again.
      if (chosen && place) setChosen(next = { from: place.from, villaId: place.villaId, keep: "villa" });
      // A tap that chose something has said its own word already.
    } else if (last?.ask !== ask || last.chosen === chosen) setNote(wanted && place && place.from !== wanted.from ? `${dayWords(wanted.from)} doesn’t fit. Nearest: ${words(place)}.` : "");
    setLast({ ask, page, chosen: next, place });
  }

  /** No villa has the beds, whatever the days. */
  const most = Math.max(0, ...villas.filter((villa) => !wish || villa._id === wish).map((villa) => capacityFor(villa, { staff: true })));
  const problem = villas.length === 0 ? "No villa can be booked." : most < guests ? `${wish ? nameOf(wish) : "No villa"} sleeps ${wish ? `${most}, and this is for ${guests}` : guests}.` : null;
  const further = useMemo(() => furtherToAsk({ from, to }, nights, since, onlyDay), [from, to, nights, since, onlyDay]);
  const looks = plan && !place && !problem && kept === undefined, more = useQuery(api.bookings.calendar.openStays.openStays, looks ? { ...further, bookingId } : "skip");
  /** When nothing is free there: the closest days to a fixed one, else the next place there is. */
  const others = useMemo((): StayPlace[] => {
    if (!looks) return [];
    // Free nights just past the screen are known already.
    const soon = onlyDay === undefined ? firstStay(plan, shownFrom) : null;
    if (soon) return [soon];
    if (!more) return [];
    const beyond = planVillas({ villas, open: more, ...further, since, nights, guests, wish }), next = onlyDay === undefined ? firstStay(beyond, further.from) : null;
    return onlyDay === undefined ? next ? [next] : [] : nearestDays(beyond, onlyDay);
  }, [looks, more, plan, villas, further, since, nights, guests, wish, onlyDay, shownFrom]);

  const waiting = !plan || saving;
  const choose = useCallback((next: Pick<StayPlace, "villaId" | "from">) => {
    setChosen({ from: next.from, villaId: next.villaId, keep: "villa" });
    onChoose();
    if (next.from < shownFrom || next.from >= shownTo) onDay(next.from);
  }, [onChoose, onDay, shownFrom, shownTo]);
  const take = useCallback((next: StayPlace, keyboard: boolean) => {
    if (waiting) return;
    setNote("");
    choose(next);
    // The place is gone from the calendar once it is held, so Enter goes on with the button.
    if (keyboard) requestAnimationFrame(focusMain);
  }, [choose, waiting]);
  const tap = useCallback((villaId: string | null, day: string) => {
    if (waiting || !plan) return;
    const near = nearestStay(plan, { from: day, ...(villaId ? { villaId: villaId as VillaId } : {}) }, villaId ? "villa" : "days");
    const there = near && (!villaId || near.villaId === villaId) ? near : null;
    // A night at the end of a gap: the place that ends there has it.
    if (there && (villaId ? there.from <= day && day < there.to : there.from === day)) setNote("");
    else {
      const why = villaId ? whyNotStay(plan, villaId, day, seen.standing) : day < since ? "That day has passed." : onlyDay !== undefined ? `This is for ${dayWords(onlyDay)}.` : `No villa is free for ${nightsText(nights)} from ${dayWords(day)}.`;
      setNote(there ? `${why} Nearest: ${villaId ? datesWords(there) : words(there)}.` : why);
    }
    if (there) choose(there);
  }, [choose, nights, onlyDay, plan, seen.standing, since, waiting, words]);

  // What the calendar draws. While a new answer is on its way the old places stay, but can't be pressed.
  const looksOf = useMemo(() => new Map(villas.map((villa): [string, VillaLook] => {
    const sleeps = capacityFor(villa, { staff: true });
    return [villa._id, { name: villa.name, about: `sleeps ${sleeps} · ${formatMoney(stayPrice(villa, 1).from, villa.currency)}`, total: cost(villa, nights), can: sleeps >= guests && (!wish || wish === villa._id) }];
  })), [villas, nights, guests, wish, cost]);
  const what = place ? charged ?? looksOf.get(place.villaId)?.total ?? "" : "";
  const drawn = useMemo(() => {
    if (!plan) return null;
    const held: HeldStay | null = place && { ...place, title, what, stays: same(place, own) };
    return { ...stayTiles(plan, { held: place, own, shownFrom }), held, own: own && !same(place, own) ? { ...own, title } : null };
  }, [plan, place, own, shownFrom, title, what]);
  const lastDrawn = useRef<typeof drawn>(null);
  useLayoutEffect(() => {
    if (drawn) lastDrawn.current = drawn;
    const { tiles, short, held, own: old } = lastDrawn.current ?? { tiles: [], short: [], held: null, own: null };
    store.set({ nights, waiting, tiles, short, held, own: old, villas: looksOf, take, tap });
  }, [drawn, looksOf, nights, store, take, tap, waiting]);
  useLayoutEffect(() => () => store.set(null), [store]);
  // Days that are over have no empty places: the calendar goes to the first that has.
  useEffect(() => { if (shownTo <= since) onDay(since); }, [shownTo, since, onDay]);

  const next = (by: 1 | -1) => plan && place ? stepStay(plan, place, by) : null;
  return {
    today, plan, place, waiting, chosen, setChosen, note, setNote, words, nameOf, problem,
    /** Only the villa can change. */
    fixed: kept !== undefined,
    /** Free places somewhere else, when there is none here; `null` while they are being looked for. */
    others: looks && !others.length && !more ? null : others,
    choose: (one: StayPlace) => { setNote(""); choose(one); },
    canStep: (by: 1 | -1) => next(by) !== null,
    step: (by: 1 | -1) => { const one = next(by); if (one) { setNote(""); choose(one); } },
    /** Whether it can be had from that day; for the days to choose from. */
    has: (day: string) => plan ? plan.villas.some(({ villa }) => stayAt({ ...plan, arrival: undefined }, villa._id, day)) : undefined,
  };
}
export type Stays = ReturnType<typeof useStays>;
