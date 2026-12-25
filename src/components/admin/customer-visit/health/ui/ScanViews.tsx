import { exactDifference, SCAN_METRICS } from "convex/shared/healthResults";
import { useState, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { change, day, number, type HealthData, type HealthResult } from "./common";
import { DatePair, pickedPair, type Picked } from "./DatePair";

/** Muscle by body part, on the card and in Compare. */
export const SCAN_VIEWS = [["body", "Body"], ["sides", "Left, right"], ["table", "Table"]] as const;
export type ScanView = (typeof SCAN_VIEWS)[number][0];
const PARTS = SCAN_METRICS.filter((metric) => ["ra", "la", "tr", "rl", "ll"].includes(metric.key));

const muscleScans = (data: HealthData) => data.results.filter((result) => result.kind === "scan" && result.values.some((row) => PARTS.some((part) => part.key === row.key)));

const measured = (scan: HealthResult, key: string) => {
  const value = scan.values.find((row) => row.key === key)?.value;
  return typeof value === "number" ? value : undefined;
};

/** Left against right from one scan only: two scans are never set against each other as two sides. */
function sideWords(scans: readonly HealthResult[], left: string, right: string) {
  const scan = scans.find((item) => measured(item, left) !== undefined && measured(item, right) !== undefined);
  if (!scan) return "Not measured on both sides in one scan";
  const difference = exactDifference(measured(scan, right)!, measured(scan, left)!);
  const words = difference === 0 ? "The same on both sides" : `${number(Math.abs(difference))} kg more on the ${difference > 0 ? "right" : "left"}`;
  return scan === scans[0] ? words : `On ${day(scan.date)}: ${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

export function Muscle({ data, view, setView, full = false, tools }: { data: HealthData; view: ScanView; setView: (view: ScanView) => void; full?: boolean; tools?: ReactNode }) {
  const [chosen, setChosen] = useState<Picked>({});
  const scans = muscleScans(data);
  if (!scans.length) return <p data-empty-card className="text-sm text-muted-foreground">No body scan with muscle by body part yet.</p>;
  const { at, newer, older } = pickedPair(scans, chosen);
  /** The chosen scan and everything before it, newest first. */
  const from = scans.slice(at);
  const last = (key: string) => {
    const scan = from.find((item) => measured(item, key) !== undefined);
    return scan ? { scan, value: measured(scan, key)! } : undefined;
  };
  const max = Math.max(1, ...["ra", "la", "rl", "ll"].map((key) => last(key)?.value ?? 0));
  const columns = (full ? scans : scans.slice(0, 4)).slice().reverse();
  const part = (key: string, label: string) => {
    const now = last(key);
    const earlier = now ? from.slice(from.indexOf(now.scan) + 1) : [];
    const was = (older ? earlier.filter((item) => item === older) : earlier).find((item) => measured(item, key) !== undefined);
    return (
      <div className="min-w-0 rounded-lg border border-border p-2" role="group" aria-label={label}>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-semibold tabular-nums">{now ? `${number(now.value)} kg` : "–"}</p>
        {now && now.scan !== newer ? <p className="text-xs font-medium">From {day(now.scan.date)}</p> : null}
        {now ? <p className="text-xs text-muted-foreground">{older && !was ? `Not measured on ${day(older.date)}` : change(now.value, was && measured(was, key), was?.date)}</p> : null}
      </div>
    );
  };
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <ToggleGroup sizing="fit" variant="segmented" aria-label="View of muscle" value={view} onValueChange={(value) => setView(value as ScanView)}>
          {SCAN_VIEWS.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
        </ToggleGroup>
        {tools}
      </div>
      {view === "table" ? null : <DatePair items={scans} picked={chosen} onPick={setChosen} />}
      {view === "body" ? (
        <div className="grid grid-cols-2 gap-2">
          {part("ra", "Right arm")}{part("la", "Left arm")}
          <div className="col-span-2">{part("tr", "Trunk")}</div>
          {part("rl", "Right leg")}{part("ll", "Left leg")}
        </div>
      ) : null}
      {view === "sides" ? (
        <div className="grid gap-3">
          {([["Arms", "la", "ra"], ["Legs", "ll", "rl"]] as const).map(([name, left, right]) => (
            <div key={name} className="grid gap-1" role="group" aria-label={name}>
              <p className="text-sm font-medium">{name}</p>
              {([["Left", left], ["Right", right]] as const).map(([side, key]) => {
                const now = last(key);
                return (
                  <div key={side} className="flex flex-wrap items-center gap-x-2 text-sm tabular-nums">
                    <span className="w-12 shrink-0">{side}</span>
                    <span className="h-3 min-w-0 flex-1 rounded bg-muted"><span className="block h-3 rounded bg-primary" style={{ width: `${((now?.value ?? 0) / max) * 100}%` }} /></span>
                    <span className="w-16 shrink-0 text-right">{now ? `${number(now.value)} kg` : "–"}</span>
                    {now && now.scan !== newer ? <span className="w-full text-right text-xs font-medium">From {day(now.scan.date)}</span> : null}
                  </div>
                );
              })}
              <p className="text-xs text-muted-foreground">{sideWords(from, left, right)}</p>
            </div>
          ))}
        </div>
      ) : null}
      {view === "table" ? (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">Muscle by body part and date, in kg</caption>
            <thead><tr><th className="py-1 text-left">kg</th>{columns.map((scan) => <th key={scan.id} className="px-2 py-1 text-right font-medium">{day(scan.date)}</th>)}</tr></thead>
            <tbody>
              {PARTS.map((metric) => (
                <tr key={metric.key} className="border-t border-border">
                  <th scope="row" className="py-1 text-left font-normal">{metric.label}</th>
                  {columns.map((scan) => <td key={scan.id} className="px-2 py-1 text-right">{measured(scan, metric.key) === undefined ? "–" : number(measured(scan, metric.key)!)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">Scan of {day(newer.date)}.</p>
    </div>
  );
}
