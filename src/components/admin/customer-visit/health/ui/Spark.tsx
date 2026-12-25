import { day, number, type Point } from "./common";

/**
 * One number over time, drawn by hand. `band` is the range printed by the lab and `goal` the customer's
 * goal; neither says what a value means. Dots and a dashed line, so colour is never the only sign.
 * `second` is the other number of a pair (the lower blood pressure): dashed, with square marks.
 * The first and last point say their value and day. One result, or results of one day only, draw no line.
 */
export function Spark({ points, label, unit, band, goal, second }: { points: readonly Point[]; label: string; unit: string; band?: { low?: number; high?: number }; goal?: number; second?: { points: readonly Point[]; label: string } }) {
  const width = 200, height = 60, pad = 9;
  const measure = (value: string) => unit ? `${value} ${unit}` : value;
  const all = [...points, ...second?.points ?? []].map((point) => point.value)
    .concat([band?.low, band?.high, goal].filter((value): value is number => value !== undefined));
  const min = Math.min(...all), max = Math.max(...all), room = (max - min || 1) * 0.16;
  const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
  const dates = [...points, ...second?.points ?? []].map((point) => at(point.date));
  const first = dates.length ? Math.min(...dates) : 0, span = dates.length ? Math.max(...dates) - first : 0;
  const x = (date: string) => span ? pad + ((at(date) - first) / span) * (width - 2 * pad) : width / 2;
  const y = (value: number) => height - 6 - ((value - min + room) / (max - min + 2 * room)) * (height - 12);
  const top = band?.high !== undefined ? y(band.high) : 0, bottom = band?.low !== undefined ? y(band.low) : height;
  const said = (name: string, list: readonly Point[]) => `${name}: ${list.map((point) => `${day(point.date)} ${number(point.value)}${unit ? ` ${unit}` : ""}`).join(", ")}`;
  const text = [said(label, points), ...(second ? [said(second.label, second.points)] : [])].join(". ");
  const path = (list: readonly Point[]) => list.map((point, index) => `${index && !point.gap ? "L" : "M"}${x(point.date)} ${y(point.value)}`).join("");
  // Upper and lower of one reading are said together.
  const reading = (index: number) => measure([points, second?.points].flatMap((list) => list?.[index] ? [number(list[index].value)] : []).join("/"));
  if (!points.length) return <p className="text-xs text-muted-foreground">No result yet.</p>;
  if (points.length === 1) return <p className="text-xs text-muted-foreground">Only one result so far, {day(points[0].date)}.</p>;
  // A line needs two different days: results of one day are listed.
  if (new Set(points.map((point) => point.date)).size < 2) {
    return (
      <ul aria-label={`${label}, results of one day`} className="text-sm tabular-nums">
        {points.map((point, index) => <li key={index}>{day(point.date)}: {reading(index)}</li>)}
      </ul>
    );
  }
  const end = (index: number) => <><b className="font-semibold text-foreground">{reading(index)}</b><br />{day(points[index].date)}</>;
  return (
    <div className="grid w-full max-w-md min-w-0 gap-1">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={text} className="h-auto w-full">
      {band && (band.low !== undefined || band.high !== undefined) ? <rect x="0" y={top} width={width} height={Math.max(0, bottom - top)} rx="3" className="fill-muted stroke-muted-foreground" strokeWidth="1" /> : null}
      {goal !== undefined ? <path d={`M0 ${y(goal)}H${width}`} strokeDasharray="4 4" className="stroke-foreground" fill="none" strokeWidth="1" /> : null}
      <path d={path(points)} fill="none" strokeWidth="2" className="stroke-primary" />
      {second ? <path d={path(second.points)} fill="none" strokeWidth="2" strokeDasharray="6 3" className="stroke-foreground" /> : null}
      {second?.points.map((point, index) => <rect key={`${point.date}-${index}`} x={x(point.date) - 3} y={y(point.value) - 3} width="6" height="6" className="fill-foreground" />)}
      {points.map((point, index) => (
        <circle key={`${point.date}-${index}`} cx={x(point.date)} cy={y(point.value)} r={index === points.length - 1 ? 4.5 : 3.5}
          className={index === points.length - 1 ? "fill-primary" : "fill-background stroke-primary"} strokeWidth="1.5" />
      ))}
    </svg>
    <p className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums"><span>{end(0)}</span><span className="text-right">{end(points.length - 1)}</span></p>
    </div>
  );
}
