import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useState } from "react";
import { useForToday } from "@/components/admin/customers/use-for-today";
import type { Row } from "./rows";

/** Rows of each source shown at first, and how many more one "Show more" brings; the server's most. */
const PAGE = 200;
const MOST = 1000;

type Day = { rows: Row[]; date: string; more: boolean };

/** One read for the appointments and one for the stays, both of today, so the list turns over at midnight. */
export function useTodayRows() {
  const [limit, setLimit] = useState(PAGE);
  const appointments = useQuery(api.visits.day.list, useForToday({ source: "appointments" as const, limit }));
  const stays = useQuery(api.visits.day.list, useForToday({ source: "stays" as const, limit }));
  const [shown, setShown] = useState<{ appointments: unknown; stays: unknown; day: Day } | null>(null);
  // While more rows load, the ones on screen stay.
  if (appointments && stays && (shown?.appointments !== appointments || shown.stays !== stays)) {
    setShown({ appointments, stays, day: { rows: [...appointments.rows, ...stays.rows], date: appointments.date, more: appointments.more || stays.more } });
  }
  return { day: shown?.day ?? null, showMore: shown?.day.more && limit < MOST ? () => setLimit((now) => Math.min(now + PAGE, MOST)) : undefined };
}
