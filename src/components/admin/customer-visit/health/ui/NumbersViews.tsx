import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { exactDifference, METRICS, readNumber, SCAN_METRICS, USE_A_DOT, VITAL_METRICS, type Metric } from "convex/shared/healthResults";
import { useMutation } from "convex/react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { lockedWhile } from "../../locked";
import { useOperationKey } from "../../use-operation-key";
import { change, day, errorText, number, series, shownValue, type HealthData, type HealthResult, type Point } from "./common";
import { Spark } from "./Spark";

/** The views of "Numbers over time", on the card and in Compare. */
export const NUMBER_VIEWS = [["trend", "Trend"], ["all", "All"], ["goal", "Goals"], ["table", "Table"]] as const;
export type NumberView = (typeof NUMBER_VIEWS)[number][0];
/** The numbers this view follows; the limbs of a scan are on the muscle card. */
const SHOWN = METRICS.filter((metric) => !["ra", "la", "tr", "rl", "ll"].includes(metric.key));
const measured = (result: HealthResult, metric: Metric) => result.values.find((row) => row.key === metric.key)?.value;

function Chart({ results, item, goal }: { results: readonly HealthResult[]; item: Metric; goal?: number }) {
  const pressure = item.key === "sys" || item.key === "dia";
  const points = series(results, pressure ? "sys" : item.key);
  const lower = pressure ? series(results, "dia") : undefined;
  const label = pressure ? "Blood pressure" : item.label;
  return (
    <>
      <Spark points={points} label={pressure ? "Upper" : label} unit={item.unit} goal={pressure ? undefined : goal}
        second={lower ? { points: lower, label: "Lower" } : undefined} />
      {points.length > 1 && (lower || goal !== undefined) ? <p className="text-xs text-muted-foreground">{lower ? "Solid line: upper. Dashed: lower." : "Dashed line: goal."}</p> : null}
    </>
  );
}

export function Numbers({ data, view, setView, customerId, add, correct, full = false, tools }: {
  data: HealthData; view: NumberView; setView: (view: NumberView) => void; customerId: Id<"customers">; add: boolean;
  correct?: (result: HealthResult) => void; /** Compare: every date in the table. */ full?: boolean; tools?: ReactNode;
}) {
  const results = data.results.filter((result) => result.kind !== "lab");
  const metrics = SHOWN.filter((metric) => series(results, metric.key).length);
  const [picked, setPicked] = useState("");
  const metric = metrics.find((item) => item.key === picked) ?? metrics[0];
  const goal = (key: string) => data.goals.find((item) => item.metric === key)?.target;
  if (!metric) return <p data-empty-card={add ? undefined : true} className="text-sm text-muted-foreground">No vital signs or body scan yet.</p>;
  const views = NUMBER_VIEWS.filter(([id]) => id !== "goal" || data.goals.length || add);
  const shown = views.some(([id]) => id === view) ? view : "trend";
  const latest = (item: Metric) => {
    const points = series(results, item.key), at = points[points.length - 1], before = points[points.length - 2];
    return { points, at, before };
  };
  const columns = (full ? results : results.slice(0, 4)).slice().reverse();
  /** A value from before the newest entry says its own day. */
  const older = (point: Point) => point.date !== results[0].date;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <ToggleGroup sizing="fit" variant="segmented" aria-label="View of numbers" value={shown} onValueChange={(value) => setView(value as NumberView)}>
          {views.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
        </ToggleGroup>
        {tools}
      </div>
      {shown === "trend" ? (
        <div className="grid min-w-0 gap-3 md:grid-cols-2">
          <ul className="divide-y divide-border">
            {metrics.map((item) => {
              const { at, before } = latest(item);
              return (
                <li key={item.key}>
                  <button type="button" aria-pressed={item.key === metric.key} onClick={() => setPicked(item.key)}
                    className="flex min-h-11 w-full flex-wrap items-baseline justify-between gap-x-3 rounded px-2 py-2 text-left aria-pressed:bg-muted">
                    <span className="text-sm">{item.label}</span>
                    <span className="text-base font-semibold tabular-nums">{number(at.value)} <small className="font-normal">{item.unit}</small></span>
                    <span className="w-full text-xs text-muted-foreground">{older(at) ? `Measured ${day(at.date)}. ` : ""}{change(at.value, before?.value, before?.date)}{goal(item.key) !== undefined ? ` · Goal ${number(goal(item.key)!)}` : ""}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <figure className="grid content-start gap-1"><Chart results={results} item={metric} goal={goal(metric.key)} /></figure>
        </div>
      ) : null}
      {shown === "all" ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {metrics.filter((item) => item.key !== "dia").map((item) => {
            const { at } = latest(item), lower = item.key === "sys" ? series(results, "dia").at(-1) : undefined;
            return (
              <figure key={item.key} className="min-w-0">
                <figcaption className="text-sm">
                  {item.key === "sys" ? "Blood pressure" : item.label}: <b className="tabular-nums">{number(at.value)}{lower ? `/${number(lower.value)}` : ""}</b> {item.unit}
                  {older(at) ? <span className="text-muted-foreground">, measured {day(at.date)}</span> : null}
                </figcaption>
                <Chart results={results} item={item} goal={goal(item.key)} />
              </figure>
            );
          })}
        </div>
      ) : null}
      {shown === "goal" ? <Goals data={data} metrics={metrics} points={(item) => latest(item).points} customerId={customerId} add={add} /> : null}
      {shown === "table" ? (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">Numbers by date</caption>
            <thead><tr><th className="py-1 text-left">Number</th>{columns.map((result) => <th key={result.id} className="px-2 py-1 text-right font-medium">{day(result.date)}<span className="block text-xs font-normal text-muted-foreground">{result.kind === "vitals" ? "Vital signs" : "Body scan"}</span></th>)}</tr></thead>
            <tbody>
              {metrics.map((item) => (
                <tr key={item.key} className="border-t border-border">
                  <th scope="row" className="py-1 text-left font-normal">{item.label} <small className="text-muted-foreground">{item.unit}</small></th>
                  {columns.map((result) => <td key={result.id} className="px-2 py-1 text-right">{measured(result, item) !== undefined ? shownValue(measured(result, item)!) : <><span aria-hidden>–</span><span className="sr-only">not measured</span></>}</td>)}
                </tr>
              ))}
              {add && correct ? (
                <tr className="border-t border-border"><th className="sr-only">Correct</th>
                  {columns.map((result) => <td key={result.id} className="px-2 py-1 text-right"><Button size="sm" variant="ghost" data-focus={result.id} aria-label={`Correct the ${result.kind === "vitals" ? "vital signs" : "body scan"} of ${day(result.date)}`} onClick={() => correct(result)}>Correct</Button></td>)}
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{`Latest entry by ${results[0].by}, ${day(results[0].date)}`}</p>
    </div>
  );
}

/** First, latest and goal on one line: hollow ring, filled dot, upright bar. */
function GoalLine({ first, latest, goal, label }: { first: number; latest: number; goal: number; label: string }) {
  const values = [first, latest, goal];
  const min = Math.min(...values), span = Math.max(...values) - min || 1;
  const x = (value: number) => 8 + ((value - min) / span) * 184;
  return (
    <svg viewBox="0 0 200 20" preserveAspectRatio="xMinYMid meet" role="img" aria-label={`${label}: first ${number(first)}, latest ${number(latest)}, goal ${number(goal)}`} className="h-5 w-full max-w-md">
      <path d="M4 10H196" className="stroke-muted-foreground" strokeWidth="1" fill="none" />
      <rect x={x(goal) - 1.5} y="2" width="3" height="16" className="fill-foreground" />
      {first !== latest ? <circle cx={x(first)} cy="10" r="4" className="fill-background stroke-primary" strokeWidth="1.5" /> : null}
      <circle cx={x(latest)} cy="10" r="4.5" className="fill-primary" />
    </svg>
  );
}

/** A goal per number: shown beside the latest value, never judged. */
function Goals({ data, metrics, points, customerId, add }: {
  data: HealthData; metrics: readonly Metric[]; points: (metric: Metric) => readonly Point[]; customerId: Id<"customers">; add: boolean;
}) {
  const save = useMutation(api.visits.health.setGoal);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const key = useOperationKey();
  /** Setting a goal that was removed or changed since is a new write. */
  const round = useRef(0);
  async function set(metric: Metric, target: number | null) {
    setError("");
    setSaving(metric.key);
    try {
      await save({ customerId, metric: metric.key, target, unit: metric.unit, operationKey: key([round.current, metric.key, target]) });
      // Another goal may be open by now.
      setEditing((now) => now === metric.key ? null : now);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSaving((now) => now === metric.key ? null : now);
    }
  }
  const all = [...VITAL_METRICS, ...SCAN_METRICS].filter((metric) => metrics.some((item) => item.key === metric.key));
  return (
    <ul className="divide-y divide-border">
      {data.goals.length ? <li className="py-1 text-xs text-muted-foreground">Ring: first result. Dot: latest. Upright bar: goal.</li> : null}
      {all.map((metric) => {
        const goal = data.goals.find((item) => item.metric === metric.key);
        if (!goal && !add) return null;
        const list = points(metric), at = list[list.length - 1], now = at.value;
        return (
          <li key={metric.key} className="grid gap-2 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{metric.label}: {at.date === data.results.find((result) => result.kind !== "lab")?.date ? "now" : `on ${day(at.date)}`} <b className="tabular-nums">{number(now)}</b> {metric.unit}{goal ? <>, goal <b className="tabular-nums">{number(goal.target)}</b> {metric.unit} ({number(Math.abs(exactDifference(now, goal.target)))} apart)</> : null}</span>
              {add && editing !== metric.key ? <Button size="sm" variant="ghost" onClick={() => { setEditing(metric.key); setValue(goal ? String(goal.target) : ""); round.current += 1; }}>{goal ? "Change goal" : "Set goal"}</Button> : null}
            </div>
            {goal ? <GoalLine label={metric.label} first={list[0].value} latest={now} goal={goal.target} /> : null}
            {editing === metric.key ? (
              <form {...lockedWhile(saving === metric.key)} className="flex flex-wrap items-center gap-2" noValidate onSubmit={(event) => { event.preventDefault(); const next = readNumber(value); if (typeof next !== "number") return setError(next === "comma" ? USE_A_DOT : "Enter a number."); void set(metric, next); }}>
                <Input aria-label={`Goal for ${metric.label}`} inputMode="decimal" autoFocus className="w-28" value={value} onChange={(event) => setValue(event.target.value)} />
                <Button size="sm" type="submit" variant="secondary">Save goal</Button>
                {goal ? <Button size="sm" type="button" variant="ghost" onClick={() => void set(metric, null)}>End goal</Button> : null}
                <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              </form>
            ) : null}
          </li>
        );
      })}
      {error ? <li role="alert" className="py-2 text-sm text-destructive">{error}</li> : null}
    </ul>
  );
}
