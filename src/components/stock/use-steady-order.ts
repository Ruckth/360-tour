import { useRef } from "react";

/**
 * Loaded rows in the order they first came, so a row doesn't jump when an answer moves it in the server's order (a
 * reason given to a changed line). A row that isn't loaded any more is left out, never shown as it was.
 */
/* eslint-disable react-hooks/refs -- an append-only list of places given out; the same rows always give the same order, and a state copy would render every page twice */
export function useSteadyOrder<Row extends { _id: string }>(rows: readonly Row[], key: string): Row[] {
  const store = useRef({ key, places: new Map<string, number>() });
  if (store.current.key !== key) store.current = { key, places: new Map() };
  const { places } = store.current;
  for (const row of rows) if (!places.has(row._id)) places.set(row._id, places.size);
  return [...rows].sort((a, b) => places.get(a._id)! - places.get(b._id)!);
}
/* eslint-enable react-hooks/refs */
