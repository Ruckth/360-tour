// After Kokonut UI's Metric Card, MIT (kokonutui.com): trimmed, no chart library.
import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { formatDate } from "@/shared/format/dates";
import { formatMoney, formatNumber } from "@/shared/format/money";

export type MetricPoint = {
  /** YYYY-MM-DD, a resort business date. */
  date: string;
  /** One value per segment, in the order of `segments`. Currency values are integer satang. */
  parts: number[];
};

export type MetricEvent = { date: string; label: string };

/** Every visible word, so a Thai screen can use the chart. */
export type MetricChartCopy = {
  /** Site locale for dates and amounts: "en", "th". */
  locale: string;
  /** Names the period switch. */
  periods: string;
  periodLabel: (days: number) => string;
  vsPrevious: (days: number) => string;
  /** Between a day and the same day of the previous period. */
  vs: string;
  previousPeriod: string;
  inTotal: string;
  /** Names the chart for screen readers, with how to read it. */
  chart: (label: string, days: number) => string;
};

export const METRIC_CHART_COPY: MetricChartCopy = {
  locale: "en",
  periods: "Period",
  periodLabel: (days) => `${days}D`,
  vsPrevious: (days) => `vs previous ${days} days`,
  vs: "vs",
  previousPeriod: "Previous period",
  inTotal: "in total",
  chart: (label, days) => `${label} over the last ${days} days. Arrow keys read each day.`,
};

export const TH_COPY: MetricChartCopy = {
  locale: "th",
  periods: "ช่วงเวลา",
  periodLabel: (days) => `${days} วัน`,
  vsPrevious: (days) => `เทียบ ${days} วันก่อนหน้า`,
  vs: "เทียบ",
  previousPeriod: "ช่วงก่อนหน้า",
  inTotal: "รวม",
  chart: (label, days) => `${label} ${days} วันล่าสุด กดลูกศรเพื่ออ่านทีละวัน`,
};

// The drawing box; it stretches to the chart's width.
const W = 400;
const H = 120;
const PAD = 10;
const DIGIT = /\d/;
/** Segment swatches, strongest first: theme tokens, so both themes read. */
const SWATCHES = ["bg-foreground", "bg-gold", "bg-muted-foreground/60", "bg-muted-foreground/30"];

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const yOf = (height: number) => PAD + (1 - height) * (H - PAD * 2);

/** Heights 0..1 to a smooth SVG path (Catmull-Rom). */
function toPath(heights: number[]) {
  const pts = heights.map((height, i) => [(i / Math.max(1, heights.length - 1)) * W, yOf(height)] as const);
  if (!pts.length) return "";
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] ?? pts[i], pts[i], pts[i + 1], pts[i + 2] ?? pts[i + 1]];
    const c = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c.map((v) => v.toFixed(1)).join(" ")} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

/** The period's days, the one before it (or `against`) to compare with, and both scaled to one range. */
function buildPeriod(data: MetricPoint[], days: number, against?: MetricPoint[]) {
  const current = against ? data : data.slice(-days);
  // A short history has no full period before it: compare with nothing rather than with a stub.
  const previous = against ?? (data.length >= days * 2 ? data.slice(-days * 2, -days) : []);
  const now = current.map((point) => sum(point.parts));
  const before = previous.map((point) => sum(point.parts));
  const all = [...now, ...before];
  const lo = Math.min(...all, 0);
  const hi = Math.max(...all, 1) * 1.04;
  const norm = (value: number) => (value - lo) / (hi - lo || 1);
  return { current, previous, now, before, norm, line: toPath(now.map(norm)), compare: toPath(before.map(norm)) };
}

/** Each digit rolls on its own wheel; separators sit still. Off with reduced motion. */
function RollingNumber({ value }: { value: string }) {
  const chars = value.split("");
  return (
    <span aria-hidden className="inline-flex tabular-nums">
      {chars.map((char, i) => {
        const key = chars.length - i; // keyed from the right, so units stay put
        if (!DIGIT.test(char)) return <span key={`s${key}`}>{char}</span>;
        return (
          <span key={`d${key}`} className="relative inline-block h-[1em] overflow-hidden leading-none">
            <span className="invisible">0</span>
            <span className="absolute inset-x-0 top-0 flex flex-col transition-transform duration-300 ease-out motion-reduce:transition-none" style={{ transform: `translateY(-${Number(char) * 10}%)` }}>
              {"0123456789".split("").map((digit) => <span key={digit} className="block h-[1em] leading-none">{digit}</span>)}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * A daily metric (earnings, clicks) with its parts: a period switch (7/30 days), the total against the
 * period before, a line with the previous period dashed behind it, pinned event days and a breakdown by
 * segment. Hover, drag or the arrow keys read one day (Home/End jump, Escape clears). `data` is oldest
 * first and needs twice the longest period so every period has one to compare with. Currency shows
 * whole baht from satang values. No surface of its own.
 *
 * With `against`, `data` is one fixed stretch (a month so far) drawn day for day over those days of another one. The
 * heading, the switch and the breakdown are the caller's then, and amounts keep their satang to agree with its list.
 */
export function MetricChart({ label, segments, data, against, events = [], periods = [7, 30], defaultPeriod, format = "currency", currency = "THB", copy = METRIC_CHART_COPY, className }: {
  label: string;
  segments: string[];
  data: MetricPoint[];
  against?: MetricPoint[];
  events?: MetricEvent[];
  periods?: number[];
  defaultPeriod?: number;
  format?: "currency" | "number";
  currency?: string;
  copy?: MetricChartCopy;
  className?: string;
}) {
  const clipId = `${useId().replace(/:/g, "")}-lit`;
  const [chosen, setPeriod] = useState(defaultPeriod ?? periods.at(-1) ?? 30);
  const period = against ? data.length : chosen;
  const [cursor, setCursor] = useState<number | null>(null);
  const pressed = useRef(false);
  const chart = useRef<HTMLDivElement>(null);
  const info = useMemo(() => buildPeriod(data, period, against), [data, period, against]);
  const last = info.current.length - 1;
  const day = cursor !== null && cursor <= last ? cursor : null;

  const show = (value: number) => format === "currency" ? formatMoney(against ? value : Math.round(value / 100) * 100, currency, { locale: copy.locale }) : formatNumber(value, { locale: copy.locale });
  const short = (date: string) => formatDate(date, { locale: copy.locale, style: "short" });
  const value = day === null ? sum(info.now) : info.now[day];
  const compare = day === null ? sum(info.before) : (info.before[day] ?? 0);
  const delta = (against ? compare > 0 : compare) ? (value - compare) / compare : null;
  const point = day === null ? undefined : info.current[day];
  const twin = day === null ? undefined : info.previous[day];
  const event = point ? events.find((e) => e.date === point.date) : undefined;
  const caption = point ? [formatDate(point.date, { locale: copy.locale, style: "short", weekday: true }), ...(against && !twin ? [] : [copy.vs, short(twin?.date ?? point.date)])].join(" ") : copy.vsPrevious(period);
  const formatted = show(value);
  const valueText = point ? `${formatDate(point.date, { locale: copy.locale, style: "short", weekday: true })}: ${formatted}${event ? `, ${event.label}` : ""}` : `${formatted} ${copy.inTotal}`;
  const parts = segments.map((_, i) => sum((point ? [point] : info.current).map((p) => p.parts[i] ?? 0)));
  const partsTotal = sum(parts);

  const xOf = (i: number) => (last > 0 ? (i / last) * W : W);
  const pct = (i: number) => `${(xOf(i) / W) * 100}%`;
  const top = (v: number) => `${(yOf(info.norm(v)) / H) * 100}%`;
  const pinned = events.map((e) => ({ ...e, at: info.current.findIndex((p) => p.date === e.date) })).filter((e) => e.at >= 0);

  const indexAt = (clientX: number) => {
    const rect = chart.current?.getBoundingClientRect();
    if (!rect || !rect.width) return last;
    return Math.round(clamp((clientX - rect.left) / rect.width, 0, 1) * last);
  };
  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" || pressed.current) setCursor(indexAt(event.clientX));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { setCursor(null); return; }
    const move = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -Infinity, End: Infinity } as Record<string, number>)[event.key];
    if (move === undefined || last < 0) return;
    event.preventDefault();
    setCursor(clamp((day ?? last + (move < 0 ? 1 : 0)) + move, 0, last));
  };

  return (
    <div data-slot="metric-chart" className={cn("w-full select-none", className)}>
      {against ? null : (
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-sm text-muted-foreground">{label}</p>
          <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label={copy.periods} value={String(period)} onValueChange={(next) => { setCursor(null); setPeriod(Number(next)); }} className="shrink-0">
            {periods.map((days) => (
              <ToggleGroupItem key={days} value={String(days)} className="min-h-7 px-2.5 tabular-nums group-data-[variant=segmented]/toggle:text-xs">{copy.periodLabel(days)}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}

      <p className={cn("text-3xl font-semibold tracking-tight", against ? "text-[length:min(1.875rem,10vw)] leading-9" : "mt-2")}>
        {against ? <span className="tabular-nums">{formatted}</span> : (
          <>
            <span className="sr-only">{formatted}</span>
            <RollingNumber value={formatted} />
          </>
        )}
      </p>
      <div className="mt-1 flex min-h-5 items-center gap-2 text-sm tabular-nums">
        {delta === null ? null : (
          <span className={cn("shrink-0 font-medium", delta >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
            {delta >= 0 ? "▲" : "▼"} {formatNumber(Math.abs(delta), { locale: copy.locale, style: "percent", maximumFractionDigits: 1 })}
          </span>
        )}
        <span aria-live="polite" className="min-w-0 truncate text-muted-foreground">
          {caption}
          {event ? <span className="text-gold-text"> · {event.label}</span> : null}
        </span>
      </div>

      <div
        ref={chart}
        role="slider"
        tabIndex={0}
        aria-label={copy.chart(label, period)}
        aria-valuemin={1}
        aria-valuemax={Math.max(info.current.length, 1)}
        aria-valuenow={day === null ? info.current.length : day + 1}
        aria-valuetext={valueText}
        onKeyDown={onKeyDown}
        onBlur={() => setCursor(null)}
        onPointerDown={(event) => { pressed.current = true; try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not capturable */ } onPointer(event); }}
        onPointerMove={onPointer}
        onPointerUp={(event) => { pressed.current = false; if (event.pointerType !== "mouse") setCursor(null); }}
        onPointerCancel={() => { pressed.current = false; setCursor(null); }}
        onPointerLeave={() => { if (!pressed.current) setCursor(null); }}
        className="relative mt-4 h-28 cursor-crosshair touch-pan-y rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background"
      >
        <svg aria-hidden className="absolute inset-0 size-full overflow-visible" preserveAspectRatio="none" viewBox={`0 0 ${W} ${H}`}>
          <defs>
            <clipPath id={clipId}><rect x={0} y={-10} width={day === null ? W : xOf(day)} height={H + 20} /></clipPath>
          </defs>
          <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="stroke-border" vectorEffect="non-scaling-stroke" />
          <path d={info.compare} className="fill-none stroke-muted-foreground/40" strokeDasharray="3 4" strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
          {info.line ? <path d={`${info.line}L${W} ${H}L0 ${H}Z`} clipPath={`url(#${clipId})`} className="fill-foreground/5" /> : null}
          <path d={info.line} className="fill-none stroke-foreground/25" strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          <path d={info.line} clipPath={`url(#${clipId})`} className="fill-none stroke-foreground" strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {pinned.map((e, i) => (
          <span key={`${e.date}-${i}`} aria-hidden className="pointer-events-none absolute inset-y-0 w-px border-l border-dashed border-gold/60" style={{ left: pct(e.at) }}>
            <span className="absolute -bottom-0.5 -left-[3.5px] size-1.5 rounded-full bg-gold ring-2 ring-background" />
          </span>
        ))}
        {day !== null ? (
          <>
            <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ left: pct(day) }} />
            {info.before[day] === undefined ? null : (
              <span aria-hidden className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-muted-foreground/50 bg-background" style={{ left: pct(day), top: top(info.before[day]) }} />
            )}
            <span aria-hidden className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-4 ring-background" style={{ left: pct(day), top: top(info.now[day]) }} />
          </>
        ) : last >= 0 ? (
          <span aria-hidden className="pointer-events-none absolute right-0 size-2 translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-4 ring-background" style={{ top: top(info.now[last]) }} />
        ) : null}
      </div>

      <div className="mt-2 flex justify-between gap-2 text-xs tabular-nums text-muted-foreground">
        <span>{info.current[0] ? short(info.current[0].date) : ""}</span>
        <span className="flex items-center gap-1.5"><span aria-hidden className="h-px w-3 border-t border-dashed border-muted-foreground/60" />{copy.previousPeriod}</span>
        <span>{info.current[last] ? short(info.current[last].date) : ""}</span>
      </div>

      {segments.length > 1 && !against ? (
        <div className="mt-3 border-t border-border pt-3">
          <div aria-hidden className="flex h-1.5 gap-0.5">
            {segments.map((name, i) => (
              <span key={name} className={cn("min-w-0 rounded-full transition-[flex-grow] duration-300 motion-reduce:transition-none", SWATCHES[i % SWATCHES.length])} style={{ flexGrow: parts[i] }} />
            ))}
          </div>
          <ul className="mt-2 grid gap-0.5">
            {segments.map((name, i) => (
              <li key={name} className="flex items-center gap-2.5 py-1 text-sm">
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", SWATCHES[i % SWATCHES.length])} />
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{name}</span>
                <span className="font-medium tabular-nums">{show(parts[i])}</span>
                <span className="w-10 text-right tabular-nums text-muted-foreground">{formatNumber(partsTotal ? parts[i] / partsTotal : 0, { locale: copy.locale, style: "percent", maximumFractionDigits: 0 })}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
