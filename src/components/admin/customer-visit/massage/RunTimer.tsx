import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { staffTime } from "@/shared/format/dates";
import type { StepBodyProps } from "../types";
import MapWords from "./pieces/MapWords";
import RuleLine from "./pieces/RuleLine";
import { setSound, soundOn, useTimeLeft } from "./pieces/alarm";

function Clock({ visit, startedAt, minutes }: { visit: StepBodyProps["visit"]; startedAt: number; minutes: number }) {
  const time = useTimeLeft(visit.key, startedAt, minutes);
  const [sound, showSound] = useState(soundOn);
  const toggle = () => {
    setSound(!sound);
    showSound(!sound);
  };
  return (
    <div className="grid min-w-0 gap-2">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span role="timer" aria-label={time.over ? "Time over" : "Time left"} className={cn("text-4xl font-semibold tabular-nums", time.over && "text-destructive")}>{time.text}</span>
        <span className={cn("text-sm font-medium", time.over ? "text-destructive" : "text-muted-foreground")}>{time.over ? "over" : "left"}</span>
      </p>
      <p className="text-sm text-muted-foreground">Started {staffTime(startedAt)}, {minutes} minutes booked.</p>
      <p role="status" className={cn("text-sm font-semibold", !time.ending && "sr-only")}>{time.ending ? "5 minutes left or less." : ""}</p>
      <Button type="button" size="sm" variant="ghost" className="min-h-11 -ml-3 justify-self-start" aria-pressed={sound} onClick={toggle}>
        {sound ? "Sound at 5 minutes is on" : "Sound at 5 minutes"}
      </Button>
    </div>
  );
}

/** The running treatment: the time, and what to remember while working. */
export default function RunTimer({ visit, customerId, permissions }: StepBodyProps) {
  const current = useQuery(api.visits.care.current, permissions.includes("treat") || permissions.includes("care") ? { visit: visit.key } : "skip");
  return (
    <div className="grid min-w-0 gap-3">
      {visit.startedAt !== null && visit.minutes !== null
        ? <Clock key={`${visit.key}:${visit.startedAt}`} visit={visit} startedAt={visit.startedAt} minutes={visit.minutes} />
        : <p className="text-sm text-muted-foreground">The start time wasn’t recorded, so there is no timer.</p>}
      {customerId ? <RuleLine customerId={customerId} permissions={permissions} /> : null}
      {current?.map?.mapped ? <MapWords spots={current.map.spots} /> : null}
    </div>
  );
}
