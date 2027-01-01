import { useEffect } from "react";
import { shortName } from "@/lib/short-name";

// The records open on this page, newest last: the newest one names the tab (465).
const records: { name: string }[] = [];
let page = "";
let painted = "";

function paint() {
  const top = records.at(-1);
  // A title this module didn't write is the page's own (the router's): the one to build on and to give back.
  if (document.title !== painted) page = document.title;
  painted = top ? `${top.name} · ${page}` : page;
  document.title = painted;
}

/**
 * Puts the open record before the page's name in the browser tab: "R-000042 · Receipt · Admin". Pass null until it is
 * loaded, and nothing the person may not see. A number or one short name: never a phone, email or full name.
 */
export function useTabTitle(record: string | null | undefined) {
  useEffect(() => {
    if (!record) return;
    const entry = { name: record };
    records.push(entry);
    paint();
    return () => {
      records.splice(records.indexOf(entry), 1);
      paint();
    };
  }, [record]);
}

/** A guest's first name for a tab, or null when what we hold is a phone number, an email or an account id. */
export function firstName(name: string | null | undefined) {
  const first = name && shortName(name);
  return first && first.length <= 30 && !/[\d@+_]/.test(first) ? first : null;
}

/** The same, for a place that only has the record in its JSX, after early returns. */
export function TabTitle({ record }: { record: string | null | undefined }) {
  useTabTitle(record);
  return null;
}
