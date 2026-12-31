import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { addDays, nightsBetween } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { useEffect, useRef, useState } from "react";
import type { useToast } from "@/components/ui/toast";
import type { StaySnapshot } from "@/lib/admin/in-hand/stay";
import { hasArrived, nightsToAsk } from "@/lib/admin/in-hand/nights";
import { and } from "@/lib/admin/in-hand/hold";
import { guestName } from "@/lib/admin/in-hand/calendar";
import { intoSight } from "./scene";
import { wantStay } from "./stay-load";
import { createStayScene, type StayStart } from "./stay-scene";

/** A second tap in the same moment as the one that saved does nothing. */
const AFTER_SAVE_MS = 320;
type Days = { from: string; to: string };

/** A stay in the hand on the hotel calendar: what is held, what is said once it is saved or closed, and its Undo. */
export function useHotelHand({ toast, shown, showDay }: { toast: ReturnType<typeof useToast>; /** The days on screen. */ shown: Days; showDay: (day: string) => void }) {
  const convex = useConvex(), undoStay = useMutation(api.bookings.commands.undoStay.undoStay);
  const [scene] = useState(createStayScene);
  const [hand, setHand] = useState<(StayStart & { id: number }) | null>(null), holding = hand !== null;
  const [justSaved, setJustSaved] = useState(false);
  /** The days on screen when they aren't there already: the calendar never moves without need. */
  const goTo = (day: string) => { if (day < shown.from || day >= shown.to) showDay(day); };

  /** The free nights are asked for together with the bar's code, not after it. */
  const askAhead = (start: StayStart) => {
    wantStay();
    if (start.kind === "move") {
      const { booking, to } = start, today = resortTodayIso(), stays = hasArrived(booking, today), from = stays ? booking.checkIn : to?.from ?? booking.checkIn, nights = to ? nightsBetween(to.from, to.to) : booking.nights;
      const asked = nightsToAsk(shown, nights, stays ? booking.checkIn : today, { from, to: addDays(from, nights) });
      convex.prewarmQuery({ query: api.bookings.calendar.openStays.openStays, args: { from: asked.from, to: asked.to, bookingId: booking._id } });
      return;
    }
    const stay = start.back?.stay ?? start.stay, nights = stay?.nights ?? 1, at = stay?.arrival ?? (start.back?.at ?? start.at)?.from;
    const { from, to } = nightsToAsk(shown, nights, resortTodayIso(), at ? { from: at, to: addDays(at, nights) } : undefined);
    convex.prewarmQuery({ query: api.bookings.calendar.openStays.openStays, args: { from, to } });
  };
  const take = (start: StayStart) => {
    toast.dismiss();
    askAhead(start);
    setHand((before) => ({ ...start, id: (before?.id ?? 0) + 1 }));
    const day = start.kind === "new" ? (start.back?.at ?? start.at)?.from : start.to?.from ?? start.booking.checkIn;
    if (day) goTo(day);
  };
  /** What was in the hand and isn't booked can be had back. */
  const tellLeft = (left: StaySnapshot | null) => {
    if (left) toast.show(`${guestName(left.stay.guest) || "The stay"} isn’t booked.`, { label: "Undo", run: () => take({ kind: "new", back: left }) });
  };

  /** Takes one save back: all of it, or the server says why not. A massage that couldn't go back on its bill is told. */
  const takeBack = async (key: string, day?: string) => {
    const { offBill } = await undoStay({ key });
    if (day) goTo(day);
    if (offBill.length) toast.show(`Undone, but ${and(offBill)} ${offBill.length === 1 ? "isn’t" : "aren’t"} on the bill any more. Add ${offBill.length === 1 ? "it" : "them"} again in Checkout.`, undefined, "stays");
  };

  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), AFTER_SAVE_MS);
    return () => clearTimeout(timer);
  }, [justSaved]);
  // On a phone the bar covers part of the page, so the calendar takes the screen above it and goes back after.
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!holding || !window.matchMedia("(width < 48rem)").matches) return;
    const before = window.scrollY;
    // At once: a page that still glides moves what the next tap is meant for.
    card.current?.scrollIntoView({ block: "start", behavior: "instant" });
    return () => window.scrollTo({ top: before, behavior: "instant" });
  }, [holding]);
  // What was just saved is brought into sight once it is there.
  const landing = useRef<string | null>(null);
  useEffect(() => {
    if (!landing.current || holding) return;
    const there = document.querySelector<HTMLElement>(`[data-stop$=" ${CSS.escape(landing.current)}"]`);
    if (!there) return;
    landing.current = null;
    intoSight(there);
  });

  return {
    hand, holding, scene, card, justSaved, take, tellLeft,
    /** The button is touched or pointed at: what it needs is on the way. */
    ahead: () => { if (!holding) askAhead({ kind: "new" }); },
    close: () => setHand(null),
    /** Saved: it is on the calendar, and can be undone while nobody has been told. */
    saved: ({ id, from, message, undo }: { id: string; from: string; message: string; undo?: () => Promise<unknown> }) => {
      setHand(null);
      setJustSaved(true);
      landing.current = id;
      goTo(from);
      toast.show(message, undo && { label: "Undo", run: undo });
    },
    /** Something about a stay was saved outside the bar. `key`: the server can take it back; `day`: where it was. */
    told: (message: string, key?: string, day?: string) => {
      setJustSaved(true);
      toast.show(message, key ? { label: "Undo", run: () => takeBack(key, day) } : undefined);
    },
    takeBack,
  };
}
export type HotelHand = ReturnType<typeof useHotelHand>;
