import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface DayRailBusyBlock {
  startMin: number;
  endMin: number;
  label?: string;
}

export interface DayRailStartTime {
  startMin: number;
  available: boolean;
  label?: string;
}

export interface DayRailProps {
  /** Workday start in minutes from midnight (e.g. 600 for 10:00). */
  workStartMin: number;
  /** Workday end in minutes from midnight (e.g. 1020 for 17:00). Must be greater than `workStartMin`. */
  workEndMin: number;
  /** Booked intervals already occupying time on the rail. */
  busyBlocks: readonly DayRailBusyBlock[];
  /** Currently selected start time in minutes from midnight, or `null` when none is selected. */
  selectedStartMin: number | null;
  /** Where a booking that is moved is now, with its turnaround: drawn faded behind the selected place. */
  movedFrom?: { startMin: number; endMin: number } | null;
  /** Core service duration in minutes. */
  serviceDurationMin: number;
  /** Extra duration contributed by selected add-ons in minutes. Default: 0. */
  addOnsDurationMin?: number;
  /** Buffer/turnaround duration in minutes. Default: 0. */
  turnaroundMin?: number;
  /** Highlights the selected block in a clash/warning style when the chosen time does not fit. */
  hasClash?: boolean;
  /** Optional explanation announced to screen readers when the selected time clashes. */
  clashReason?: string;
  /** Candidate start times rendered in the picker grid. Left out where the times are chosen elsewhere. */
  startTimes?: readonly DayRailStartTime[];
  /** Called when a start-time button is clicked (both available and unavailable). Arrow keys only move focus. */
  onSelectStart?: (startMin: number) => void;
  /** Optional header label on the left above the rail (e.g. "Open times · Nok"). */
  headerLabel?: ReactNode;
  /** Optional working hours label on the right above the rail (e.g. "Works 10:00–17:00"). */
  workHoursLabel?: string;
  /** Optional legend label for the service segment. */
  serviceLabel?: string;
  /** Optional legend label for the add-ons segment. */
  addOnsLabel?: string;
  /** Optional legend label for the turnaround segment. */
  turnaroundLabel?: string;
  /** Optional label for booked intervals and the booked legend swatch. Default: "Booked". */
  bookedLabel?: string;
  /** Accessible name for the start-time radiogroup. Default: "Start time". */
  startTimesLabel?: string;
  /** Accessible suffix for available start-time buttons. Default: "fits". */
  availableHint?: string;
  /** Accessible suffix for unavailable start-time buttons. Default: "doesn’t fit". */
  unavailableHint?: string;
  className?: string;
}

const MINUTES_PER_DAY = 1440;

const BUSY_HATCH_STYLE: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, var(--border) 0 1px, transparent 1px 6px)",
};

const BUSY_LEGEND_STYLE: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, var(--border) 0 1px, transparent 1px 4px)",
};

const ADDONS_OK_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in oklch, var(--calendar-teal) 68%, var(--background))",
};

const ADDONS_CLASH_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in oklch, var(--destructive) 68%, var(--background))",
};

const TURNAROUND_OK_STYLE: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(90deg, color-mix(in oklch, var(--calendar-teal) 45%, transparent) 0 4px, color-mix(in oklch, var(--calendar-teal) 18%, transparent) 4px 8px)",
};

const TURNAROUND_CLASH_STYLE: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(90deg, color-mix(in oklch, var(--destructive) 45%, transparent) 0 4px, color-mix(in oklch, var(--destructive) 18%, transparent) 4px 8px)",
};

function sanitizeMinutes(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function formatMinutes(totalMinutes: number): string {
  // A day that ends at midnight ends at 24:00, not 00:00.
  if (Math.round(totalMinutes) === MINUTES_PER_DAY) return "24:00";
  const normalized = ((Math.round(totalMinutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function buildHourTicks(workStartMin: number, workEndMin: number): readonly { minute: number; pct: number }[] {
  const span = workEndMin - workStartMin;
  if (span <= 0) return [];
  const firstHour = Math.ceil(workStartMin / 60);
  const lastHour = Math.floor(workEndMin / 60);
  if (lastHour < firstHour) return [];

  const hourStep = lastHour - firstHour > 12 ? 2 : 1;
  const ticks: { minute: number; pct: number }[] = [];
  for (let hour = firstHour; hour <= lastHour; hour += hourStep) {
    const minute = hour * 60;
    ticks.push({ minute, pct: ((minute - workStartMin) / span) * 100 });
  }
  return ticks;
}

/**
 * Proportional day timeline and start-time picker for staff appointment scheduling.
 * Shows existing booked intervals alongside the selected service, add-ons, and turnaround segments
 * so staff immediately see why a start time fits or clashes.
 */
export function DayRail({
  workStartMin,
  workEndMin,
  busyBlocks,
  selectedStartMin,
  movedFrom = null,
  serviceDurationMin,
  addOnsDurationMin = 0,
  turnaroundMin = 0,
  hasClash = false,
  clashReason,
  startTimes = [],
  onSelectStart,
  headerLabel,
  workHoursLabel,
  serviceLabel,
  addOnsLabel,
  turnaroundLabel,
  bookedLabel = "Booked",
  startTimesLabel = "Start time",
  availableHint = "fits",
  unavailableHint = "doesn’t fit",
  className,
}: DayRailProps) {
  const hasValidRange =
    Number.isFinite(workStartMin) && Number.isFinite(workEndMin) && workEndMin > workStartMin;
  const span = hasValidRange ? workEndMin - workStartMin : 0;

  const svcMin = sanitizeMinutes(serviceDurationMin);
  const addMin = sanitizeMinutes(addOnsDurationMin);
  const turnMin = sanitizeMinutes(turnaroundMin);
  const totalBlockMin = svcMin + addMin + turnMin;

  const toPct = (minute: number) => ((minute - workStartMin) / span) * 100;
  const ticks = hasValidRange ? buildHourTicks(workStartMin, workEndMin) : [];
  const thinTicksOnPhone = ticks.length > 8;

  const visibleBusyBlocks = hasValidRange
    ? busyBlocks
        .map((block, index) => {
          if (!Number.isFinite(block.startMin) || !Number.isFinite(block.endMin)) return null;
          const start = Math.max(workStartMin, block.startMin);
          const end = Math.min(workEndMin, block.endMin);
          if (end <= start) return null;
          return {
            key: `${block.startMin}-${block.endMin}-${index}`,
            startMin: start,
            endMin: end,
            leftPct: toPct(start),
            widthPct: ((end - start) / span) * 100,
            label: block.label ?? bookedLabel,
          };
        })
        .filter((block): block is NonNullable<typeof block> => block !== null)
    : [];

  const hasSelectedBlock =
    hasValidRange &&
    selectedStartMin !== null &&
    Number.isFinite(selectedStartMin) &&
    totalBlockMin > 0;

  const selectedRangeLabel =
    hasSelectedBlock && selectedStartMin !== null
      ? `${formatMinutes(selectedStartMin)}–${formatMinutes(selectedStartMin + svcMin + addMin)}`
      : "";

  const selectedEndWithTurnaround =
    hasSelectedBlock && selectedStartMin !== null ? selectedStartMin + totalBlockMin : null;

  const overlappingBlock =
    hasSelectedBlock && selectedStartMin !== null && selectedEndWithTurnaround !== null
      ? visibleBusyBlocks.find(
          (block) => selectedStartMin < block.endMin && selectedEndWithTurnaround > block.startMin,
        )
      : undefined;

  const accessibleSummary =
    hasSelectedBlock && selectedStartMin !== null && selectedEndWithTurnaround !== null
      ? (() => {
          const base = `Selected ${selectedRangeLabel}`;
          if (!hasClash) return `${base}, ${availableHint}`;
          if (clashReason?.trim()) return `${base}, ${clashReason.trim()}`;
          if (overlappingBlock) {
            return `${base}, overlaps ${overlappingBlock.label} ${formatMinutes(overlappingBlock.startMin)}–${formatMinutes(overlappingBlock.endMin)}`;
          }
          if (selectedStartMin < workStartMin || selectedEndWithTurnaround > workEndMin) {
            return `${base}, runs past working hours (${formatMinutes(workStartMin)}–${formatMinutes(workEndMin)})`;
          }
          return `${base}, ${unavailableHint}`;
        })()
      : "";

  // One tab stop for the whole group (the chosen time, else the first): arrow keys move between times.
  const group = useRef<HTMLDivElement>(null);
  const focusIndex = Math.max(0, startTimes.findIndex((slot) => slot.startMin === selectedStartMin));
  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const target = event.key === "Home" ? 0 : event.key === "End" ? startTimes.length - 1 : step === undefined ? null : (index + step + startTimes.length) % startTimes.length;
    if (target === null) return;
    event.preventDefault();
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[target]?.focus();
  };

  const resolvedServiceLabel = serviceLabel ?? `Service ${svcMin} min`;
  const resolvedAddOnsLabel = addOnsLabel ?? `Add-ons +${addMin} min`;
  const resolvedTurnaroundLabel = turnaroundLabel ?? `Turnaround ${turnMin} min`;

  return (
    <div className={cn("grid min-w-0 gap-2.5", className)}>
      {headerLabel || workHoursLabel ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {headerLabel ? <div className="min-w-0 text-sm font-semibold text-foreground">{headerLabel}</div> : null}
          {workHoursLabel ? <span className="text-xs text-muted-foreground tabular-nums">{workHoursLabel}</span> : null}
        </div>
      ) : null}

      {hasValidRange ? (
        <div className="grid min-w-0 gap-1.5" aria-hidden="true">
          <div
            data-day-rail-track="true"
            className="relative h-14 min-w-0 overflow-hidden rounded-lg border border-border/80 bg-emerald-50/70 dark:bg-emerald-950/25"
          >
            {visibleBusyBlocks.map((block) => (
              <div
                key={block.key}
                data-day-rail-busy="true"
                style={{
                  ...BUSY_HATCH_STYLE,
                  left: `${block.leftPct}%`,
                  width: `${block.widthPct}%`,
                }}
                className="@container absolute inset-y-0 grid place-items-center overflow-hidden border-x border-border bg-muted text-xs font-semibold whitespace-nowrap text-muted-foreground"
              >
                {/* Too narrow for a word: the hatching and the legend say it, never half a word. */}
                <span className="hidden max-w-full truncate px-0.5 @[3rem]:block">{block.label}</span>
              </div>
            ))}

            {movedFrom ? (
              <div
                data-day-rail-moved-from="true"
                style={{ left: `${toPct(movedFrom.startMin)}%`, width: `${((movedFrom.endMin - movedFrom.startMin) / span) * 100}%` }}
                className="absolute inset-y-1.5 rounded-md border border-dashed border-[var(--calendar-teal)] bg-[var(--calendar-teal)]/15"
              />
            ) : null}

            {hasSelectedBlock && selectedStartMin !== null ? (
              <div
                data-day-rail-selected="true"
                data-clash={hasClash ? "true" : "false"}
                style={{
                  left: `${toPct(selectedStartMin)}%`,
                  width: `${(totalBlockMin / span) * 100}%`,
                }}
                className="absolute inset-y-1.5 flex overflow-hidden rounded-md transition-[left,width] duration-300 ease-out motion-reduce:transition-none"
              >
                {svcMin > 0 ? (
                  <span
                    data-segment="service"
                    style={{ flex: `${svcMin} 1 0px` }}
                    className={cn(
                      "@container flex min-w-0 items-center overflow-hidden text-xs font-semibold whitespace-nowrap tabular-nums",
                      hasClash
                        ? "bg-destructive text-destructive-foreground"
                        : "bg-[var(--calendar-teal)] text-white",
                    )}
                  >
                    <span className="hidden px-1 @[2.5rem]:block">{formatMinutes(selectedStartMin)}<span className="hidden @[5.25rem]:inline">–{formatMinutes(selectedStartMin + svcMin + addMin)}</span></span>
                  </span>
                ) : null}

                {addMin > 0 ? (
                  <span
                    data-segment="addons"
                    style={{
                      ...(hasClash ? ADDONS_CLASH_STYLE : ADDONS_OK_STYLE),
                      flex: `${addMin} 1 0px`,
                    }}
                    className="block min-w-0"
                  />
                ) : null}

                {turnMin > 0 ? (
                  <span
                    data-segment="turnaround"
                    style={{
                      ...(hasClash ? TURNAROUND_CLASH_STYLE : TURNAROUND_OK_STYLE),
                      flex: `${turnMin} 1 0px`,
                    }}
                    className="block min-w-0"
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          {ticks.length > 0 ? (
            <div data-day-rail-ticks="true" className="relative h-4 min-w-0 text-xs text-muted-foreground">
              {ticks.map((tick, index) => {
                const isEdge = index === 0 || index === ticks.length - 1;
                const alignClass =
                  tick.pct <= 4
                    ? "translate-x-0"
                    : tick.pct >= 96
                      ? "-translate-x-full"
                      : "-translate-x-1/2";
                // The first and last hour stand inside the strip: an hour right beside one would run into it.
                const fromEdge = Math.min(tick.pct, 100 - tick.pct);
                const hideOnPhone = !isEdge && ((thinTicksOnPhone && index % 2 === 1) || fromEdge < 16);
                return (
                  <span
                    key={tick.minute}
                    style={{ left: `${tick.pct}%` }}
                    className={cn(
                      "absolute whitespace-nowrap tabular-nums",
                      alignClass,
                      hideOnPhone && "max-sm:hidden",
                      !isEdge && fromEdge < 12 && "hidden",
                    )}
                  >
                    {formatMinutes(tick.minute)}
                  </span>
                );
              })}
            </div>
          ) : null}

          <div data-day-rail-legend="true" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {hasSelectedBlock && svcMin > 0 ? (
              <span className="inline-flex items-center gap-1.5" data-legend="service">
                <span
                  className={cn(
                    "h-2.5 w-3.5 shrink-0 rounded-[3px]",
                    hasClash ? "bg-destructive" : "bg-[var(--calendar-teal)]",
                  )}
                />
                <span>{resolvedServiceLabel}</span>
              </span>
            ) : null}

            {hasSelectedBlock && addMin > 0 ? (
              <span className="inline-flex items-center gap-1.5" data-legend="addons">
                <span
                  style={hasClash ? ADDONS_CLASH_STYLE : ADDONS_OK_STYLE}
                  className="h-2.5 w-3.5 shrink-0 rounded-[3px]"
                />
                <span>{resolvedAddOnsLabel}</span>
              </span>
            ) : null}

            {hasSelectedBlock && turnMin > 0 ? (
              <span className="inline-flex items-center gap-1.5" data-legend="turnaround">
                <span
                  style={hasClash ? TURNAROUND_CLASH_STYLE : TURNAROUND_OK_STYLE}
                  className="h-2.5 w-3.5 shrink-0 rounded-[3px]"
                />
                <span>{resolvedTurnaroundLabel}</span>
              </span>
            ) : null}

            {movedFrom ? (
              <span className="inline-flex items-center gap-1.5" data-legend="moved-from">
                <span className="h-2.5 w-3.5 shrink-0 rounded-[3px] border border-dashed border-[var(--calendar-teal)] bg-[var(--calendar-teal)]/15" />
                <span>Where it is now</span>
              </span>
            ) : null}

            <span className="inline-flex items-center gap-1.5" data-legend="booked">
              <span
                style={BUSY_LEGEND_STYLE}
                className="h-2.5 w-3.5 shrink-0 rounded-[3px] border border-border bg-muted"
              />
              <span>{bookedLabel}</span>
            </span>
          </div>
        </div>
      ) : null}

      <span className="sr-only" data-day-rail-summary="true">
        {accessibleSummary}
      </span>

      {startTimes.length > 0 ? (
        <div ref={group} role="radiogroup" aria-label={startTimesLabel} className="flex max-h-48 min-w-0 flex-wrap gap-1.5 overflow-y-auto p-0.5">
          {startTimes.map((slot, index) => {
            const isSelected = selectedStartMin === slot.startMin;
            const label = slot.label ?? formatMinutes(slot.startMin);
            return (
              <button
                key={`${slot.startMin}-${index}`}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={`${label}, ${slot.available ? availableHint : unavailableHint}`}
                tabIndex={index === focusIndex ? 0 : -1}
                data-available={slot.available ? "true" : "false"}
                onClick={() => onSelectStart?.(slot.startMin)}
                onKeyDown={(event) => moveFocus(event, index)}
                className={cn(
                  "min-h-10 min-w-16 cursor-pointer rounded-lg border px-2.5 text-sm font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background pointer-coarse:min-h-11",
                  slot.available
                    ? isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:bg-muted"
                    : isSelected
                      ? "border-destructive bg-destructive/10 text-destructive line-through"
                      : "border-dashed border-border bg-transparent text-muted-foreground line-through hover:bg-muted/50",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
