import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { change, day, number, series, type HealthData, type HealthResult } from "./common";
import { DatePair, pickedPair, type Picked } from "./DatePair";
import { Spark } from "./Spark";

/** Blood test, on the card and in Compare: the number, the range the lab printed, and the change. */
export const LAB_VIEWS = [["range", "Range"], ["time", "Over time"], ["table", "Table"]] as const;
export type LabView = (typeof LAB_VIEWS)[number][0];
type Row = HealthResult["values"][number];
const bounds = ({ low, high }: Row) =>
  low !== undefined && high !== undefined ? `${number(low)}–${number(high)}` : low !== undefined ? `from ${number(low)}` : high !== undefined ? `up to ${number(high)}` : "";
const range = (row: Row) => bounds(row) ? `Lab range ${bounds(row)}${row.unit ? ` ${row.unit}` : ""}` : "No range on the report";
const shown = (value: number | string) => typeof value === "number" ? number(value) : value;

/** Where the number lies against the range on that report. Only said where the report gives one. */
function side(value: number, { low, high }: Row): "below" | "above" | "within" | null {
  if (low === undefined && high === undefined) return null;
  return low !== undefined && value < low ? "below" : high !== undefined && value > high ? "above" : "within";
}
const SIDE_WORDS = { below: "Below the lab range", above: "Above the lab range", within: "Within the lab range" } as const;

/** The range as a band, the latest result as a dot and the one before as a ring. */
function RangeLine({ row, value, previous }: { row: Row; value: number; previous?: number }) {
  const known = [value, previous, row.low, row.high].filter((item): item is number => item !== undefined);
  const min = Math.min(...known), max = Math.max(...known), room = (max - min || Math.abs(max) || 1) * 0.15;
  const x = (item: number) => ((item - (min - room)) / (max - min + 2 * room)) * 200;
  const from = row.low !== undefined ? x(row.low) : 0, to = row.high !== undefined ? x(row.high) : 200;
  return (
    <svg viewBox="0 0 200 18" preserveAspectRatio="xMinYMid meet" aria-hidden className="h-[18px] w-full max-w-md">
      <rect x="0" y="6" width="200" height="6" rx="3" className="fill-muted" />
      <rect x={from} y="4" width={Math.max(0, to - from)} height="10" rx="2" className="fill-primary/25 stroke-muted-foreground" strokeWidth="1" />
      {previous !== undefined && previous !== value ? <circle cx={x(previous)} cy="9" r="4" className="fill-background stroke-foreground" strokeWidth="1.5" /> : null}
      <circle cx={x(value)} cy="9" r="5" className="fill-foreground" />
    </svg>
  );
}

export function Reports({ data, view, setView, correct, full = false, tools }: {
  data: HealthData; view: LabView; setView: (view: LabView) => void; correct?: (result: HealthResult) => void; full?: boolean; tools?: ReactNode;
}) {
  const [chosen, setPicked] = useState<Picked>({});
  const reports = data.results.filter((result) => result.kind === "lab");
  if (!reports.length) return <p data-empty-card={correct ? undefined : true} className="text-sm text-muted-foreground">No blood test yet.</p>;
  const { at, newer: latest, older } = pickedPair(reports, chosen);
  const earlier = reports.slice(at + 1);
  // Against the day that was chosen, else the last report before this one that measured the test.
  const previous = (row: Row) => series(older ? [older] : earlier, row.key).at(-1);
  // The same test reported in another unit is another test: say so instead of comparing the numbers.
  const otherUnit = (row: Row) => !previous(row) && (older ? [older] : earlier).some((report) => report.values.some((item) => item.key !== row.key && item.label.trim().toLowerCase() === row.label.trim().toLowerCase()));
  // Every test ever measured, each with its results newest first.
  const tests = [...new Set(reports.flatMap((report) => report.values.map((row) => row.key)))].map((key) => {
    const results = reports.flatMap((report) => report.values.filter((row) => row.key === key).map((row) => ({ report, row })));
    return { key, results: full ? results : results.slice(0, 3) };
  });
  const views = LAB_VIEWS.filter(([id]) => id !== "time" || reports.length > 1);
  const picked = views.some(([id]) => id === view) ? view : "range";
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <ToggleGroup sizing="fit" variant="segmented" aria-label="View of blood test" value={picked} onValueChange={(value) => setView(value as LabView)}>
          {views.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
        </ToggleGroup>
        {tools}
      </div>
      {picked === "range" ? (
        <>
        <DatePair items={reports} picked={chosen} onPick={setPicked} />
        <ul className="divide-y divide-border">
          {latest.values.map((row) => {
            const was = previous(row);
            const where = typeof row.value === "number" ? side(row.value, row) : null;
            return (
              <li key={row.key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{row.label}</span>
                <span className="font-semibold tabular-nums">{shown(row.value)} <small className="font-normal">{row.unit}</small></span>
                <span className="w-full text-xs text-muted-foreground">
                  {where ? <span className={where === "within" ? undefined : "font-semibold text-foreground"}>{SIDE_WORDS[where]}. </span> : null}
                  {range(row)}{typeof row.value === "number" ? ` · ${otherUnit(row) ? "Measured in another unit before, not compared" : older && !was ? `Not measured on ${day(older.date)}` : change(row.value, was?.value, was?.date)}` : ""}
                </span>
                {where && typeof row.value === "number" ? <span className="w-full"><RangeLine row={row} value={row.value} previous={was?.value} /></span> : null}
              </li>
            );
          })}
        </ul>
        </>
      ) : null}
      {picked === "time" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {latest.values.filter((row) => typeof row.value === "number").map((row) => {
            const points = series(reports, row.key);
            return (
              <figure key={row.key} className="min-w-0">
                <figcaption className="text-sm [overflow-wrap:anywhere]">{row.label}: <b className="tabular-nums">{shown(row.value)}</b> {row.unit}</figcaption>
                <Spark points={points} label={row.label} unit={row.unit} band={row} />
                <p className="text-xs text-muted-foreground">{range(row)}{points.length > 1 && (row.low !== undefined || row.high !== undefined) ? " (shaded)" : ""}</p>
              </figure>
            );
          })}
        </div>
      ) : null}
      {picked === "table" ? (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">Blood test results by date</caption>
            <thead><tr><th className="py-1 text-left">Test</th><th className="px-2 py-1 text-right font-medium">Result</th><th className="px-2 py-1 text-right font-medium">Date</th><th className="px-2 py-1 text-right font-medium">Lab range</th></tr></thead>
            {tests.map(({ key, results }) => (
              <tbody key={key} className="border-t border-border">
                {results.map(({ report, row }, index) => (
                  <tr key={report.id}>
                    {index === 0 ? <th scope="rowgroup" rowSpan={results.length} className="py-1 text-left align-top font-normal [overflow-wrap:anywhere]">{row.label} <small className="text-muted-foreground">{row.unit}</small></th> : null}
                    <td className="px-2 py-1 text-right">{shown(row.value)}</td>
                    <td className="px-2 py-1 text-right">{day(report.date)}</td>
                    <td className="px-2 py-1 text-right text-xs">{bounds(row) || <><span aria-hidden>–</span><span className="sr-only">none on the report</span></>}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      ) : null}
      <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Report of {day(latest.date)}, entered by {latest.by}.</span>
        {correct ? <Button size="sm" variant="ghost" data-focus="correct" onClick={() => correct(latest)}>Correct this report</Button> : null}
      </p>
    </div>
  );
}
