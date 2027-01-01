import { useMemo, useState } from "react";
import type { DateRange } from "react-day-picker";
import { Calendar } from "@/components/ui/calendar";
import { addDaysIso, dateToIso, isoToDate, isStayDayClosedByRules, nightsBetweenIso } from "@/lib/booking/dates";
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
  /** After the sample check-in, but too soon to leave. */
  isShortNight: (iso: string) => boolean;
  /** Past the last day to arrive: still a day to leave on. */
  isCheckOutOnly: (iso: string) => boolean;
  isDisabledIso: (iso: string) => boolean;
};

/**
 * What a guest may pick once the sample check-in is chosen, by the rules as typed:
 * - Today is closed once the resort's clock reaches `sameDayCutoff`, as `bookingWrites.ts` refuses it.
 * - Everything else is the guests' own picker rule, `isStayDayClosedByRules`.
 */
export function computeBookingPreview(
  rules: BookingPreviewInput,
  now: number,
  chosen: { checkIn?: string; checkOut?: string } = {},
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
    chosen.checkIn && chosen.checkIn >= firstCheckInIso && chosen.checkIn <= lastCheckInIso ? chosen.checkIn : undefined;
  const sampleCheckInIso = noCheckInWindow ? "" : (validChosen ?? firstCheckInIso);
  const closedByRules = (iso: string) =>
    isStayDayClosedByRules(iso, { choosing: "checkOut", checkIn: sampleCheckInIso, minNights, maxCheckIn: lastCheckInIso });
  const earliestCheckOutIso = sampleCheckInIso ? addDaysIso(sampleCheckInIso, minNights) : "";
  const sampleCheckOutIso = validChosen && chosen.checkOut && chosen.checkOut >= earliestCheckOutIso ? chosen.checkOut : earliestCheckOutIso;

  const isDisabledIso = (iso: string) => iso < firstCheckInIso || closedByRules(iso);
  const isShortNight = (iso: string) => Boolean(sampleCheckInIso) && iso > sampleCheckInIso && closedByRules(iso);
  const isCheckOutOnly = (iso: string) => iso > lastCheckInIso && !isDisabledIso(iso);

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
    isCheckOutOnly,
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
  const [picked, setPicked] = useState<{ checkIn?: string; checkOut?: string }>({});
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
        picked,
      ),
    [minNights, maxAdvanceDays, sameDayCutoff, unpaidHoldMinutes, effectiveNow, picked],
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
      : `Today closes at ${state.cutoff}`
    : null;
  const srSummary = `Guest calendar preview: minimum ${state.minNights} ${state.minNights === 1 ? "night" : "nights"}, unpaid hold ${state.unpaidHoldMinutes} minutes, last check-in ${lastCheckInLabel}${cutoffLabel ? `, ${cutoffLabel}` : ""}.`;

  // The key names check-out days only while the month shown has some.
  const shownUntil = dateToIso(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0));
  const sampleNights = state.sampleCheckInIso ? nightsBetweenIso(state.sampleCheckInIso, state.sampleCheckOutIso) : 0;

  /** As for a guest: a day after the check-in is the check-out; any other, or a day after both are chosen, starts again. */
  function pick(iso: string) {
    if (state.isDisabledIso(iso)) return;
    if (iso > state.sampleCheckInIso && (!picked.checkOut || state.isCheckOutOnly(iso))) setPicked({ checkIn: state.sampleCheckInIso, checkOut: iso });
    else setPicked({ checkIn: iso });
  }

  return (
    <div
      data-testid="booking-rules-calendar-preview"
      className="grid min-w-0 gap-3 border-t border-border pt-4 sm:col-span-2 md:grid-cols-[19rem_minmax(0,1fr)] md:items-start md:gap-8"
    >
      <div className="grid min-w-0 gap-3">
        <h4 className="text-[13px] font-medium">What guests can book</h4>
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
              ? `${sampleNights}-night sample`
              : "No sample stay"}
          </span>
          {state.minNights > 1 ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-3 rounded-[4px] bg-muted opacity-40" />
              Under {state.minNights} nights
            </span>
          ) : null}
          {state.isCheckOutOnly(shownUntil) ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-0 w-3 border-b-2 border-dotted border-muted-foreground" />
              Check-out only
            </span>
          ) : null}
        </div>
      </div>

      <div className="w-full max-w-[19rem] overflow-hidden md:order-first">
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
            checkOutOnly: (date) => state.isCheckOutOnly(dateToIso(date)),
            cutoffClosed: (date) => state.sameDayClosed && dateToIso(date) === state.todayIso,
          }}
          modifiersClassNames={{
            shortNight: "opacity-35 line-through",
            checkOutOnly: "text-muted-foreground [&>button]:underline [&>button]:decoration-dotted [&>button]:decoration-2 [&>button]:underline-offset-4",
            cutoffClosed: "bg-destructive/10 text-destructive opacity-100 [&>button]:text-destructive [&>button]:line-through",
          }}
          onDayClick={(date) => pick(dateToIso(date))}
        />
      </div>
    </div>
  );
}
