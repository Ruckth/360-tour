import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatDate, isoMonthShort } from "@/shared/format/dates";
import { DatePair, pickedPair, type Picked } from "../../health/ui/DatePair";
import BodyFigure from "../../massage/pieces/BodyFigure";
import MapWords from "../../massage/pieces/MapWords";
import { hasMap, mapChanges, markedMost, visitMonths } from "../compare-rules";

/** Body maps and visits over time, from visits/care:history. A part the person may not see is not in it. */
export type Visits = FunctionReturnType<typeof api.visits.care.history>["visits"];

export const BODY_VIEWS = [["map", "Two dates"], ["visits", "Each visit"], ["often", "Most often"]] as const;
export type BodyView = (typeof BODY_VIEWS)[number][0];
export const VISIT_VIEWS = [["list", "List"], ["year", "Year"]] as const;
export type VisitView = (typeof VISIT_VIEWS)[number][0];

type Mapped = Visits[number] & { map: NonNullable<Visits[number]["map"]> };

/** One visit's map, drawn and said. */
function Drawn({ visit }: { visit: Mapped }) {
  return (
    <div className="grid min-w-0 content-start gap-2">
      <p className="text-sm"><b>{formatDate(visit.date)}</b>{visit.withName ? <span className="text-muted-foreground"> · {visit.withName}</span> : null}</p>
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <BodyFigure side="back" spots={visit.map.spots} />
        <BodyFigure side="front" spots={visit.map.spots} />
      </div>
      <MapWords spots={visit.map.spots} />
      {visit.map.note ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{visit.map.note}</p> : null}
    </div>
  );
}

function TwoDates({ mapped }: { mapped: readonly Mapped[] }) {
  const [chosen, setChosen] = useState<Picked>({});
  const items = mapped.map((visit) => ({ id: visit.key, date: visit.date }));
  const { at, newer, older } = pickedPair(items, chosen);
  const to = mapped.find((visit) => visit.key === newer.id)!;
  const from = mapped.find((visit) => visit.key === (older ?? items[at + 1])?.id);
  if (!from) return <Drawn visit={to} />;
  const changes = mapChanges(from.map.spots, to.map.spots);
  return (
    <div className="grid min-w-0 gap-3">
      <DatePair items={items} picked={chosen} onPick={setChosen} />
      <div className="grid min-w-0 grid-cols-2 gap-3"><Drawn visit={from} /><Drawn visit={to} /></div>
      <section aria-label="Changes" className="grid gap-1 text-sm">
        <h3 className="font-semibold">Changes</h3>
        {changes.length ? <ul className="grid gap-1">{changes.map((line) => <li key={line}>{line}</li>)}</ul> : <p>The same places are marked on both.</p>}
      </section>
    </div>
  );
}

export function BodyHistory({ visits, more, view, setView }: { visits: Visits; more: boolean; view: BodyView; setView: (view: BodyView) => void }) {
  const mapped = visits.filter(hasMap);
  if (!mapped.length) return <p className="text-sm text-muted-foreground">No body map yet.</p>;
  return (
    <div className="grid min-w-0 gap-3">
      {mapped.length > 1 ? (
        <ToggleGroup sizing="fit" variant="segmented" aria-label="View of body maps" value={view} onValueChange={(value: BodyView) => setView(value)}>
          {BODY_VIEWS.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
        </ToggleGroup>
      ) : <p className="text-sm text-muted-foreground">Only one body map so far.</p>}
      {mapped.length < 2 ? <Drawn visit={mapped[0]} />
        : view === "map" ? <TwoDates mapped={mapped} />
          : view === "visits" ? (
            <ul className="divide-y divide-border">
              {mapped.map((visit) => <li key={visit.key} className="max-w-md py-3"><Drawn visit={visit} /></li>)}
            </ul>
          ) : <Often visits={visits} />}
      {more ? <p className="text-xs text-muted-foreground">Only the latest visits are shown.</p> : null}
    </div>
  );
}

function Often({ visits }: { visits: Visits }) {
  return (
    <div className="grid gap-4">
      {(["focus", "avoid"] as const).map((mark) => {
        const { of, places } = markedMost(visits, mark);
        return places.length ? (
          <section key={mark} className="grid gap-1" aria-label={mark === "focus" ? "Marked most often" : "Avoid"}>
            <h3 className="text-sm font-semibold">{mark === "focus" ? "Marked most often" : "Avoid"}</h3>
            <ul className="grid gap-1">
              {places.slice(0, 8).map((place) => (
                <li key={place.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 text-sm">
                  <span className="min-w-0">{place.name}</span>
                  <span className="tabular-nums">{place.times} of {of} visits</span>
                  <span aria-hidden className="col-span-2 h-2 rounded bg-muted"><span className={mark === "focus" ? "block h-2 rounded bg-primary" : "block h-2 rounded bg-foreground"} style={{ width: `${(place.times / of) * 100}%` }} /></span>
                </li>
              ))}
            </ul>
          </section>
        ) : null;
      })}
    </div>
  );
}

const month = (value: string) => isoMonthShort(`${value}-15`, "en", { year: true });

export function VisitHistory({ visits, more, view, setView }: { visits: Visits; more: boolean; view: VisitView; setView: (view: VisitView) => void }) {
  if (!visits.length) return <p className="text-sm text-muted-foreground">No earlier visit.</p>;
  const year = visitMonths(visits);
  return (
    <div className="grid min-w-0 gap-3">
      <ToggleGroup sizing="fit" variant="segmented" aria-label="View of visits" value={view} onValueChange={(value: VisitView) => setView(value)}>
        {VISIT_VIEWS.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
      </ToggleGroup>
      {view === "list" ? (
        <ul className="divide-y divide-border">
          {visits.map((visit) => (
            <li key={visit.key} className="grid gap-1 py-2 text-sm">
              <p><b>{formatDate(visit.date)}</b> · {visit.what}{visit.withName ? <span className="text-muted-foreground"> · {visit.withName}</span> : null}</p>
              {visit.note ? <p className="[overflow-wrap:anywhere]">{[...visit.note.quick, visit.note.text].filter(Boolean).join(". ")}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="text-sm tabular-nums">
            <caption className="sr-only">Days with a visit, by month</caption>
            <thead><tr><th />{year.months.map((item) => <th key={item} className="px-2 py-1 font-medium">{month(item)}</th>)}</tr></thead>
            <tbody>
              {year.rows.map((row) => (
                <tr key={row.what} className="border-t border-border">
                  <th scope="row" className="py-1 pe-2 text-left font-normal">{row.what}</th>
                  {row.counts.map((count, index) => <td key={year.months[index]} className="px-2 py-1 text-center">{count ? <b>{count}</b> : <><span aria-hidden className="text-muted-foreground">·</span><span className="sr-only">none</span></>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more ? <p className="text-xs text-muted-foreground">Only the latest visits are shown.</p> : null}
    </div>
  );
}
