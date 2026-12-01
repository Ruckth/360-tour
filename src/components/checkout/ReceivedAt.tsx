"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * "Received now · Change": when the money came in. Usually now; Change opens the Bangkok date and
 * time, so the amount and Confirm fit above a phone keyboard.
 */
export function ReceivedAt({
  value,
  edited,
  open,
  onToggle,
  onChange,
}: {
  value: string;
  edited: boolean;
  open: boolean;
  onToggle: () => void;
  onChange: (value: string) => void;
}) {
  const [day, time = ""] = value.split("T");
  return (
    <div className="grid min-w-0 gap-2">
      <p className="flex min-h-11 flex-wrap items-center justify-center gap-x-1.5 text-center text-[13px]">
        <span className="text-muted-foreground">
          {edited ? <>Received <span className="tabular-nums">{day} · {time}</span> Bangkok</> : "Received now"}
        </span>
        <span aria-hidden className="text-muted-foreground">·</span>
        <Button
          type="button"
          variant="link"
          aria-expanded={open}
          aria-controls="payment-received-at"
          aria-label="Edit payment time"
          className="min-h-11 px-0 text-[13px] text-muted-foreground underline underline-offset-4"
          onClick={onToggle}
        >
          Edit time
        </Button>
      </p>
      {open ? (
        <div id="payment-received-at" className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border border-border/70 px-2 py-3">
          <Label htmlFor="payment-effective">Money received date · Bangkok time</Label>
          <Input
            id="payment-effective"
            type="date"
            className="min-w-0 max-w-full"
            value={day}
            onChange={(e) => onChange(`${e.target.value}T${time}`)}
          />
          <Label htmlFor="payment-effective-time">Money received time · Bangkok time</Label>
          <Input
            id="payment-effective-time"
            type="time"
            className="min-w-0 max-w-full"
            value={time}
            onChange={(e) => onChange(`${day}T${e.target.value}`)}
          />
          <p className="text-xs text-muted-foreground">The receipt keeps its own issue time.</p>
        </div>
      ) : null}
    </div>
  );
}
