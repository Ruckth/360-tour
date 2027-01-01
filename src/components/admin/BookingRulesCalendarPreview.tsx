import { useMemo, useState } from "react";
import type { DateRange } from "react-day-picker";
import { Calendar } from "@/components/ui/calendar";
import { addDaysIso, dateToIso, isoToDate, nightsBetweenIso } from "@/lib/booking/dates";
import { resortDateLabel, resortLocalParts, resortTodayIso } from "convex/shared/time";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";
import { cn } from "@/lib/utils";

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseIntOr(raw: number | string | undefined, fallback: number, min: number, max: number): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export type BookingPreviewInput = {
  minNights: number;
  maxAdvanceDays: number;
  sameDayCutoff: string;
  unpaidHoldMinutes: number;
};

export type BookingPreviewState = {
  todayIso: string;
  cutoff: string;
  sameDayClosed: boolean;
  firstCheckInIso: string;
  lastCheckInIso: string;
  sampleCheckInIso: string;
  sampleCheckOutIso: string;
  noCheckInWindow: boolean;
  minNights: number;
  unpaidHoldMinutes: number;
  isShortNight: (iso: string) => boolean;
  isBeyondMax: (iso: string) => boolean;
  isDisabledIso: (iso: string) => boolean;
};

/**
 * Computes the exact guest-facing booking calendar rules for a preview timestamp:
 * - Today is closed when `sameDayCutoff` is valid and `local.time >= cutoff` (matches `bookingWrites.ts`).
 * - Arrivals after `today + maxAdvanceDays` are disabled (matches `BookingDatePicker`).
 * - Departures fewer than `minNights` after the sample check-in are greyed (matches `BookingDatePicker`).
 */
export function computeBookingPreview(
  rules: BookingPreviewInput,
  now: number,
  chosenCheckInIso?: string,
): BookingPreviewState {
  const local = resortLocalParts(now);
  const todayIso = resortTodayIso(now);
  const minNights = parseIntOr(rules.minNights, BOOKING_RULE_DEFAULTS.minNights, 1, 365);
  const maxAdvanceDays = parseIntOr(rules.maxAdvanceDays, BOOKING_RULE_DEFAULTS.maxAdvanceDays, 0, 730);
  const unpaidHoldMinutes = parseIntOr(rules.unpaidHoldMinutes, BOOKING_RULE_DEFAULTS.unpaidHoldMinutes, 10, 1440);
  const cutoff = TIME_PATTERN.test(rules.sameDayCutoff.trim()) ? rules.sameDayCutoff.trim() : "";
  const sameDayClosed = Boolean(cutoff && local.time >= cutoff);
  const firstCheckInIso = sameDayClosed ? addDaysIso(todayIso, 1) : todayIso;
  const lastCheckInIso = addDaysIso(todayIso, maxAdvanceDays);
  const noCheckInWindow = firstCheckInIso > lastCheckInIso;

  const validChosen =
    chosenCheckInIso &&
    chosenCheckInIso >= firstCheckInIso &&
    chosenCheckInIso <= lastCheckInIso
      ? chosenCheckInIso
      : undefined;
  const sampleCheckInIso = noCheckInWindow ? "" : (validChosen ?? firstCheckInIso);
  const sampleCheckOutIso = sampleCheckInIso ? addDaysIso(sampleCheckInIso, minNights) : "";

  const isShortNight = (iso: string) => {
    if (!sampleCheckInIso || iso <= sampleCheckInIso) return false;
    return nightsBetweenIso(sampleCheckInIso, iso) < minNights;
  };
  const isBeyondMax = (iso: string) => iso > lastCheckInIso;
  const isDisabledIso = (iso: string) => {
    if (iso < firstCheckInIso) return true;
    if (sampleCheckInIso && isShortNight(iso)) return true;
    if (iso > lastCheckInIso) return true;
    return false;
  };

  return {
    todayIso,
    cutoff,
    sameDayClosed,
    firstCheckInIso,
    lastCheckInIso,
    sampleCheckInIso,
    sampleCheckOutIso,
    noCheckInWindow,
    minNights,
    unpaidHoldMinutes,
    isShortNight,
    isBeyondMax,
    isDisabledIso,
  };
}

/**
 * Live preview using the real guest `Calendar` (`appearance="booking"`).
 * Updates as the owner edits booking rules, before saving.
 */
export function BookingRulesCalendarPreview({
  minNights,
  maxAdvanceDays,
  sameDayCutoff,
  unpaidHoldMinutes,
  unsaved = false,
  now,
}: {
  minNights: string;
  maxAdvanceDays: string;
  sameDayCutoff: string;
  unpaidHoldMinutes: string;
  unsaved?: boolean;
  /** Injected by tests; defaults to the current instant. */
  now?: number;
}) {
  const [pickedCheckIn, setPickedCheckIn] = useState<string | undefined>(undefined);
  const [anchorNow] = useState(() => now ?? Date.now());
  const effectiveNow = now ?? anchorNow;

  const state = useMemo(
    () =>
      computeBookingPreview(
        {
          minNights: Number(minNights),
          maxAdvanceDays: Number(maxAdvanceDays),
          sameDayCutoff,
          unpaidHoldMinutes: Number(unpaidHoldMinutes),
        },
        effectiveNow,
        pickedCheckIn,
      ),
    [minNights, maxAdvanceDays, sameDayCutoff, unpaidHoldMinutes, effectiveNow, pickedCheckIn],
  );

  const initialMonth = useMemo(() => {
    const d = isoToDate(state.todayIso) ?? new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }, [state.todayIso]);
  const [visibleMonth, setVisibleMonth] = useState<Date>(initialMonth);

  const selectedRange: DateRange | undefined = useMemo(() => {
    if (!state.sampleCheckInIso) return undefined;
    const from = isoToDate(state.sampleCheckInIso);
    const to = isoToDate(state.sampleCheckOutIso);
    return from ? { from, to: to ?? from } : undefined;
  }, [state.sampleCheckInIso, state.sampleCheckOutIso]);

  const lastCheckInLabel = resortDateLabel(state.lastCheckInIso);
  const cutoffLabel = state.cutoff
    ? state.sameDayClosed
      ? `Today closed (cutoff ${state.cutoff})`
      : `Closes today ${state.cutoff}`
    : null;
  const srSummary = `Guest calendar preview: minimum ${state.minNights} ${state.minNights === 1 ? "night" : "nights"}, unpaid hold ${state.unpaidHoldMinutes} minutes, last check-in ${lastCheckInLabel}${cutoffLabel ? `, ${cutoffLabel}` : ""}.`;

  return (
    <div
      data-testid="booking-rules-calendar-preview"
      className="grid min-w-0 gap-3 border-t border-border pt-4 lg:col-span-2 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-8"
    >
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {unsaved ? <span className="rounded-full bg-accent/25 px-2 py-0.5 font-medium text-foreground">Preview</span> : null}
          <span className="rounded-full bg-muted px-2.5 py-0.5 font-medium text-foreground tabular-nums">
            Held {state.unpaidHoldMinutes} min
          </span>
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground tabular-nums">
            {state.noCheckInWindow ? "No check-in available" : `Last check-in ${lastCheckInLabel}`}
          </span>
          {cutoffLabel ? (
            <span
              className={cn(
                "rounded-full px-2.5 py-0.5 tabular-nums",
                state.sameDayClosed ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
              )}
            >
              {cutoffLabel}
            </span>
          ) : null}
        </div>
        <p className="sr-only">{srSummary}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-3 rounded-[4px] bg-gold" />
            {state.sampleCheckInIso
              ? `${state.minNights}-night sample`
              : "No sample stay"}
          </span>
          {state.minNights > 1 ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-3 rounded-[4px] bg-muted opacity-40" />
              Under {state.minNights} nights
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-3 rounded-[4px] border border-dashed border-muted-foreground/50" />
            Closed
          </span>
        </div>
      </div>

      <div className="w-full max-w-[19rem] overflow-hidden">
        <Calendar
          mode="range"
          appearance="booking"
          compact
          month={visibleMonth}
          onMonthChange={(next) => setVisibleMonth(new Date(next.getFullYear(), next.getMonth(), 1))}
          selected={selectedRange}
          disabled={(date) => state.isDisabledIso(dateToIso(date))}
          modifiers={{
            shortNight: (date) => state.isShortNight(dateToIso(date)),
            cutoffClosed: (date) => state.sameDayClosed && dateToIso(date) === state.todayIso,
          }}
          modifiersClassNames={{
            shortNight: "opacity-35 line-through",
            cutoffClosed: "bg-destructive/10 text-destructive opacity-100 [&>button]:text-destructive [&>button]:line-through",
          }}
          onDayClick={(date) => {
            const iso = dateToIso(date);
            if (!state.isDisabledIso(iso) && iso <= state.lastCheckInIso) {
              setPickedCheckIn(iso);
            }
          }}
        />
      </div>
    </div>
  );
}
