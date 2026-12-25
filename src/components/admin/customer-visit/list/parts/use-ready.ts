import { useConvex } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { keepReady, type Known } from "../../load/ask-ahead";
import { whenIdle } from "../../load/when-idle";
import { useMyPermissions } from "../../use-my-permissions";
import { byTime, type Row } from "./rows";

/** The one just left stays this long, for who comes back to it. */
const LEFT_MS = 60_000;

const GROUPS = ["inProgress", "here", "coming"];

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
 * Keeps the pages around the open visit ready: its own, the one just left and the likely next one. Only while today's
 * list names them: what opens a visit to someone without `openAll` ends at midnight or with a change in the database,
 * and the list, which is live and asked again each day, then no longer has it. All of it is let go with the list, so
 * nothing is left for who signs in next.
 */
export function useReady(rows: readonly Row[] | undefined, current: string | undefined) {
  const client = useConvex();
  const permissions = useMyPermissions();
  const left = useJustLeft(current);
  const next = rows && likelyNext(rows, current)?.visit;
  const around = (rows ?? []).filter((row) => !row.unconfirmed && [current, left, next].includes(row.visit));
  const wanted = JSON.stringify(around.map((row) => JSON.stringify({ customerId: row.customerId, visit: row.visit, activityKey: row.activityKey } satisfies Known)).sort());
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    const ready = held.current, keys = JSON.parse(wanted) as string[];
    for (const [key, release] of [...ready]) if (!keys.includes(key)) { ready.delete(key); release(); }
    if (!permissions.length) return;
    return whenIdle(() => { for (const key of keys) if (!ready.has(key)) ready.set(key, keepReady(client, permissions, JSON.parse(key) as Known)); });
  }, [client, permissions, wanted]);
  useEffect(() => {
    const ready = held.current;
    return () => { for (const release of ready.values()) release(); ready.clear(); };
  }, [client, permissions]);
}
