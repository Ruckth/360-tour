import { useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "convex/_generated/api";
import { resortMidnight, resortTime24 } from "convex/shared/time";
import { Button } from "@/components/ui/button";
import { staffDate } from "@/shared/format/dates";

/** D20: the first open time on a later date for the chosen service, length and staff, within a bounded window. */
export function NextOpenTime({ args, onChoose }: {
  args: FunctionArgs<typeof api.services.admin.findNextOpenSlot>;
  onChoose: (slot: { date: string; start: number }) => void;
}) {
  const next = useQuery(api.services.admin.findNextOpenSlot, args);
  if (next === undefined) return <span role="status" className="w-full text-xs">Looking for the next open time…</span>;
  if (!next.slot) {
    return (
      <span className="w-full text-xs">
        No open times from {staffDate(resortMidnight(next.from), { weekday: true })} through {staffDate(resortMidnight(next.through), { weekday: true })} for these choices. Change the date{args.appointmentId ? " or staff" : ", staff or length"}.
      </span>
    );
  }
  const slot = next.slot;
  return (
    <>
      <span className="w-full text-xs">Search window {staffDate(resortMidnight(next.from), { weekday: true })} through {staffDate(resortMidnight(next.through), { weekday: true })}.</span>
      <Button type="button" size="sm" className="w-full sm:w-auto" onClick={() => onChoose(slot)}>
        Next open: {staffDate(slot.start, { weekday: true })} · {resortTime24(slot.start)}
      </Button>
    </>
  );
}
