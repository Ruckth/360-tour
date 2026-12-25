import { cn } from "@/lib/utils";
import type { VisitData } from "../types";
import { useTimeLeft } from "./pieces/alarm";

function Warning({ visitKey, startedAt, minutes }: { visitKey: string; startedAt: number; minutes: number }) {
  const time = useTimeLeft(visitKey, startedAt, minutes);
  const words = time.ending ? "5 minutes left or less." : time.over ? "The booked time is over." : "";
  return <p role="status" className={cn(words ? "rounded-lg border border-foreground p-3 text-sm font-semibold" : "sr-only")}>{words}</p>;
}

/** The running treatment's warning while another step is on screen. */
export default function RunWarning({ visit }: { visit: VisitData }) {
  return visit.startedAt !== null && visit.minutes !== null
    ? <Warning key={`${visit.key}:${visit.startedAt}`} visitKey={visit.key} startedAt={visit.startedAt} minutes={visit.minutes} />
    : null;
}
