"use client";

import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslations } from "@/platform/intl";

/** Guests as − / number / +, so a tablet changes the count with a tap instead of the keyboard. */
export function GuestCountField({ id, value, max, onChange, describedBy }: {
  id: string;
  value: string;
  max?: number;
  onChange: (value: string) => void;
  describedBy?: string;
}) {
  const t = useTranslations("Commerce.calendar");
  const count = Number(value) || 0;
  const step = (by: number) => onChange(String(Math.max(1, Math.min(max ?? Infinity, count + by))));
  return (
    <div className="flex items-center gap-1">
      <Button type="button" size="icon" variant="outline" className="shrink-0" aria-label={t("removeGuest")} aria-controls={id} disabled={count <= 1} onClick={() => step(-1)}>
        <Minus aria-hidden className="size-4" />
      </Button>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
        aria-describedby={describedBy}
        className="w-14 px-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <Button type="button" size="icon" variant="outline" className="shrink-0" aria-label={t("addGuest")} aria-controls={id} disabled={max !== undefined && count >= max} onClick={() => step(1)}>
        <Plus aria-hidden className="size-4" />
      </Button>
    </div>
  );
}
