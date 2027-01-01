import type { NotificationConfig, StayMessage } from "convex/shared/notifications/types";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { SAMPLE_STAY_NIGHTS, stayWeek, type StayDot } from "./stay-week";

/** Dots closer than this share of the line go one below the other, so each keeps its 44 px and its name. */
const APART = 0.15;

function inLanes(dots: readonly StayDot[], span: number) {
  const last: number[] = [];
  return dots.map((dot) => {
    const free = last.findIndex((day) => (dot.day - day) / span >= APART), lane = free < 0 ? last.length : free;
    last[lane] = dot.day;
    return { dot, lane };
  });
}

const DOTS = {
  sends: "size-3.5 bg-primary",
  moved: "size-3.5 border-2 border-amber-600 bg-background dark:border-amber-400",
  skipped: "size-4 border border-dashed border-destructive bg-background text-destructive",
} as const;
const Dot = ({ status, className }: { status: keyof typeof DOTS; className?: string }) => (
  <span aria-hidden className={cn("grid place-items-center rounded-full", DOTS[status], className)}>{status === "skipped" ? <X className="size-2.5" /> : null}</span>
);

/** Every timed message of a sample stay at the moment the sending rules give it. Pressing one opens its row. */
export function StayWeekRail({ config, openId, onSelect }: { config: NotificationConfig; openId: string | null; onSelect: (id: StayMessage) => void }) {
  const { dots, from, to } = stayWeek(config);
  if (!dots.length) return null;
  const span = to - from, at = (day: number) => `${((day - from) / span * 100).toFixed(2)}%`;
  const placed = inLanes(dots, span), lanes = Math.max(...placed.map(({ lane }) => lane)) + 1;
  const not = (["moved", "skipped"] as const).filter((status) => dots.some((dot) => dot.status === status));
  return (
    <section aria-label="When a guest gets them" className="grid min-w-0 gap-1 pt-4 [--lane:2.75rem] sm:[--lane:4rem]" data-testid="stay-week">
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>Example: a stay of {SAMPLE_STAY_NIGHTS} nights</span>
        {not.map((status) => <span key={status} className="flex items-center gap-1.5"><Dot status={status} />{status === "moved" ? "Goes at another time" : "Doesn't go"}</span>)}
      </p>
      <div className="relative min-w-0" style={{ height: `calc(var(--lane) * ${lanes})` }}>
        <span aria-hidden className="absolute inset-y-0 rounded-md bg-emerald-50 dark:bg-emerald-950/40" style={{ left: at(0), right: `calc(100% - ${at(SAMPLE_STAY_NIGHTS)})` }} />
        {Array.from({ length: lanes }, (_, lane) => <span key={lane} aria-hidden className="absolute inset-x-0 h-px bg-border" style={{ top: `calc(var(--lane) * ${lane} + 1.375rem)` }} />)}
        <ul>
          {placed.map(({ dot, lane }) => (
            <li key={dot.key} className="absolute w-11 -translate-x-1/2" style={{ left: `clamp(1.375rem, ${at(dot.day)}, calc(100% - 1.375rem))`, top: `calc(var(--lane) * ${lane})` }}>
              <button type="button" aria-label={dot.label} aria-pressed={openId === dot.id} onClick={() => onSelect(dot.id)}
                className="group relative grid size-11 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                <Dot status={dot.status} className={cn("transition-transform group-hover:scale-125 motion-reduce:transition-none", openId === dot.id && "ring-2 ring-foreground ring-offset-2 ring-offset-background")} />
                <span className="absolute top-9 hidden w-max text-xs text-foreground sm:block">{dot.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <p aria-hidden className="relative h-4 text-xs text-muted-foreground">
        <span className="absolute -translate-x-1/2" style={{ left: at(0) }}>Arrival</span>
        <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: at(SAMPLE_STAY_NIGHTS) }}>Check-out</span>
      </p>
    </section>
  );
}
