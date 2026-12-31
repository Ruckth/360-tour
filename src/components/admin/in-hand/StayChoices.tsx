import { addDays, nightsBetween } from "convex/shared/dates";
import { capacityFor } from "convex/shared/guestCapacity";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { MOST_NIGHTS, nightsText, priceWords, stayPrice, type HandVilla, type StayPlace } from "@/lib/admin/in-hand/villas";
import { dateToIso, formatDate, isoToDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { VillaNightsKey } from "../villa-nights/VillaNightsKey";
import { Lines, type Line } from "./Choice";
import type { Stays } from "./use-stays";

/* What a new stay and one that moves both choose from. */

export const longDay = (day: string) => formatDate(day, { style: "short", weekday: true });

/** Every villa with what these nights cost there, or why it can't be it. */
export function villaLines(villas: readonly HandVilla[], { guests, nights, arrival }: { guests: number; nights: number; arrival?: string }, { plan }: Stays): Line[] {
  return villas.map((villa) => {
    const sleeps = capacityFor(villa, { staff: true }), fits = sleeps >= guests, row = plan?.villas.find((one) => one.villa._id === villa._id);
    const free = fits && row !== undefined && row.runs.some((run) => arrival ? run.from <= arrival && addDays(arrival, nights) <= run.to : addDays(run.from, nights) <= run.to);
    return { value: villa._id, label: villa.name, detail: `Sleeps ${sleeps}`, disabled: !fits, good: free, note: !fits ? "too small" : row && !free ? "not free" : priceWords(stayPrice(villa, nights)) };
  });
}

/** The day they arrive, then the day they leave; the first alone keeps the nights. */
export function DaysTray({ arrival, place, nights, today, onDays, onDone }: { arrival?: string; place: StayPlace | null; nights: number; today: string; onDays: (next: { arrival?: string; nights?: number }) => void; onDone: () => void }) {
  const [from, setFrom] = useState<string | null>(null), shown = arrival ?? place?.from, first = arrival ? { from: isoToDate(arrival)!, to: isoToDate(addDays(arrival, nights))! } : undefined;
  const pick = (day: string) => {
    const long = from ? nightsBetween(from, day) : 0;
    if (from && long > 0 && long <= MOST_NIGHTS) {
      onDays({ arrival: from, nights: long });
      onDone();
      return;
    }
    setFrom(day);
    onDays({ arrival: day });
  };
  return (
    <>
      <Lines label="Days" value={arrival ? undefined : ""} lines={[{ value: "", label: "Any days", detail: "The soonest place, or tap one on the calendar" }]} onChoose={() => { onDays({ arrival: undefined }); onDone(); }} />
      <div className="mt-2 grid gap-2 border-t border-border px-2 pt-3 pb-1">
        <p role="status" className="text-xs text-muted-foreground">{from ? `Arrives ${longDay(from)}. Now the day they leave, or keep ${nightsText(nights)}.` : "Tap the day they arrive."}</p>
        <Calendar mode="range" selected={first} defaultMonth={shown ? isoToDate(shown) : undefined} disabled={{ before: isoToDate(today)! }} onDayClick={(date, { disabled }) => { if (!disabled) pick(dateToIso(date)); }} />
        {from ? <Button type="button" variant="ghost" className="justify-self-end pointer-coarse:min-h-11" onClick={onDone}>Done</Button> : null}
      </div>
    </>
  );
}

const COLOURS: { swatch: string; words: string }[] = [
  { swatch: "border-[1.5px] border-dashed border-emerald-700 bg-card dark:border-emerald-500", words: "Free, as long as this stay. Tap one to choose it" },
  { swatch: "border-[1.5px] border-dashed border-amber-700 bg-card dark:border-amber-400", words: "Free, but somebody’s stay there isn’t confirmed. Ask first" },
  { swatch: "bg-muted", words: "Taken, or too few nights or beds" },
];
/** What the calendar looks like while a stay is in the hand, then the marks its stays always have. `held`: the filled one. */
export function StayColours({ held, moves = false }: { held: string; moves?: boolean }) {
  const rows = [{ swatch: "bg-primary dark:bg-[#f1ede4]", words: held }, ...(moves ? [{ swatch: "border border-foreground", words: "Where it is until you save" }] : []), ...COLOURS];
  return (
    <div className="grid gap-3 pb-2">
      <ul className="grid gap-2 text-sm">{rows.map(({ swatch, words }) => <li key={words} className="flex items-start gap-2.5"><span aria-hidden className={cn("mt-0.5 h-4 w-6 shrink-0 rounded-sm", swatch)} />{words}</li>)}</ul>
      <VillaNightsKey cancelled={false} />
    </div>
  );
}
