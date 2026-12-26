import { useConvex } from "convex/react";
import { resortDayRange } from "convex/shared/time";
import { useEffect, useRef, useState } from "react";
import { useResortBusinessDate } from "@/shared/format/dates";
import { keepReady, keepVisit, type Known } from "../../load/ask-ahead";
import { whenIdle } from "../../load/when-idle";
import { useMyPermissions } from "../../use-my-permissions";
import { byTime, type Row } from "./rows";

/** The one just left stays this long, for who comes back to it. */
const LEFT_MS = 60_000;

/** Who is in the house: staff go from one to another of them, in any order. Of more than this many the first by time. */
const IN_HOUSE = ["inProgress", "here"], IN_HOUSE_MOST = 6;
const GROUPS = [...IN_HOUSE, "coming"];

/**
 * Who is likely opened next: after `current`, the next of the day that isn't finished, else the first; from the
 * list alone, the first whose turn it is for this person, in the order the list shows.
 */
export function likelyNext(rows: readonly Row[], current: string | undefined): Row | undefined {
  const open = [...rows].sort(byTime).filter((row) => row.visit === current || GROUPS.includes(row.group) && !row.unconfirmed && row.customerId);
  const at = open.findIndex((row) => row.visit === current);
  if (at >= 0) return open[at + 1] ?? (at > 0 ? open[0] : undefined);
  const listed = GROUPS.flatMap((group) => open.filter((row) => row.group === group));
  return listed.find((row) => row.myTurn) ?? listed[0];
}

/** The visit that was `current` before this one, for a minute. */
function useJustLeft(current: string | undefined) {
  const [now, setNow] = useState(current);
  const [left, setLeft] = useState<string>();
  if (now !== current) { setNow(current); setLeft(now); }
  useEffect(() => {
    if (!left) return;
    const timer = setTimeout(() => setLeft(undefined), LEFT_MS);
    return () => clearTimeout(timer);
  }, [left]);
  return left;
}

/**
 * Keeps the pages around the open visit ready: its own, the one just left and the likely next one; and of the others in
 * the house the visit alone, so their name and open step are there at once. Only while today's list names them: what
 * opens a visit to someone without `openAll` ends at midnight or with a change in the database, and the list, which is
 * live and asked again each day, then no longer has it. One going on from yesterday ends some hours into today, which
 * nothing tells the list, so for them it isn't kept. All of it is let go with the list, so nothing is left for who signs
 * in next.
 */
export function useReady(rows: readonly Row[] | undefined, current: string | undefined) {
  const client = useConvex();
  const permissions = useMyPermissions();
  const left = useJustLeft(current);
  const next = rows && likelyNext(rows, current)?.visit;
  // Asked for the day (visitArgs), so on a new one all of it is asked again.
  const day = useResortBusinessDate();
  const open = (rows ?? []).filter((row) => !row.unconfirmed && (permissions.includes("openAll") || row.start === null || resortDayRange(row.start).date === day));
  const around = open.filter((row) => [current, left, next].includes(row.visit));
  const others = open.filter((row) => IN_HOUSE.includes(row.group) && !around.includes(row)).sort(byTime).slice(0, IN_HOUSE_MOST);
  const known = ({ customerId, visit, activityKey }: Row): Known => ({ customerId, visit, activityKey });
  // The visit alone is kept of those around too, so it isn't let go and asked again as one of them turns into the next.
  const wanted = JSON.stringify([
    ...around.map((row) => JSON.stringify({ ...known(row), day, page: true })), ...[...around, ...others].map((row) => JSON.stringify({ ...known(row), day })),
  ].sort());
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    const ready = held.current, keys = JSON.parse(wanted) as string[];
    for (const [key, release] of [...ready]) if (!keys.includes(key)) { ready.delete(key); release(); }
    if (!permissions.length) return;
    const keep = ({ page, ...known }: Known & { page?: true }) => page ? keepReady(client, permissions, known) : keepVisit(client, known);
    return whenIdle(() => { for (const key of keys) if (!ready.has(key)) ready.set(key, keep(JSON.parse(key) as Known & { page?: true })); });
  }, [client, permissions, wanted]);
  useEffect(() => {
    const ready = held.current;
    return () => { for (const release of ready.values()) release(); ready.clear(); };
  }, [client, permissions]);
}
