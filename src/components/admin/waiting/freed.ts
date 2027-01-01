import { useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { CalendarPlus } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { ToastAction, useToast } from "@/components/ui/toast";
import { shortName } from "@/lib/short-name";
import { formatDate } from "@/shared/format/dates";

/** A therapist's time that somebody had, and that is free again. */
export type Freed = FunctionArgs<typeof api.services.waiting.fitsNow>["freed"][number];
/** Somebody on the waiting list and where they fit now. */
export type Fit = FunctionReturnType<typeof api.services.waiting.fitsNow>[number];

/** What a window over the calendar calls once it cancelled or moved a booking, or took time off away. Elsewhere it does nothing. */
export const FreedTime = createContext<(freed: readonly Freed[]) => void>(() => {});
export const useFreedTime = () => useContext(FreedTime);

/** "Anna wanted this: 14:00", with the day when it isn't today. */
export function fitWords(fits: readonly Fit[], today: string): string {
  const [{ guestName, start }] = fits, name = shortName(guestName) || guestName, day = resortTodayIso(start);
  return fits.length > 1 ? `${name} and ${fits.length - 1} more wanted this` : `${name} wanted this: ${day === today ? "" : `${formatDate(day, { style: "short", weekday: true })}, `}${resortTime24(start)}`;
}

/**
 * After time came free: who on the waiting list wanted it, on the same message as what was just done, and never in place of
 * a newer one. Nobody on the list hears of it by themselves. When it can't be read, nothing is said: what was done stands.
 */
export function useWhoFits(toast: ReturnType<typeof useToast>, today: string, onFits: (fits: Fit[]) => void) {
  const convex = useConvex(), seen = useRef({ toast, today, onFits });
  useLayoutEffect(() => { seen.current = { toast, today, onFits }; });
  return async (freed: readonly Freed[], said?: { message: string; undo: ToastAction }) => {
    if (!freed.length) return;
    const fits = await convex.query(api.services.waiting.fitsNow, { freed: freed.slice(0, 20) }).catch(() => []);
    const { toast, today, onFits } = seen.current, now = toast.current;
    if (!fits.length || toast.busy || (said ? now?.message !== said.message : now)) return;
    const wanted = { label: fitWords(fits, today), run: () => onFits(fits) };
    toast.show(said?.message ?? "That time is free now", said ? { ...said.undo, also: wanted } : { ...wanted, icon: CalendarPlus }, "stays");
  };
}
