"use client";

import { daysInMonth, isMonthDay, monthDay, monthDayLabel } from "convex/shared/customerConsent";
import { useId } from "react";
import { Label } from "@/components/ui/label";

/** Birthday and anniversary as stored (`MM-DD`) or null. */
export type Occasions = { birthday: string | null; anniversary: string | null };
/** The form's draft: month and day picked separately ("" while not chosen). */
export type OccasionDraft = Record<keyof Occasions, { month: string; day: string }>;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FIELDS = [{ key: "birthday", label: "Birthday" }, { key: "anniversary", label: "Anniversary" }] as const;

const part = (value: string | null) => (value && isMonthDay(value) ? { month: String(Number(value.slice(0, 2))), day: String(Number(value.slice(3))) } : { month: "", day: "" });
export const occasionDraft = (occasions: Occasions | null | undefined): OccasionDraft => ({ birthday: part(occasions?.birthday ?? null), anniversary: part(occasions?.anniversary ?? null) });

/** The stored values, or a problem when only a month or only a day is chosen. */
export function readOccasions(draft: OccasionDraft): { value: Occasions; problem: null } | { value: null; problem: string } {
  const value: Occasions = { birthday: null, anniversary: null };
  for (const { key, label } of FIELDS) {
    const { month, day } = draft[key];
    if (!month && !day) continue;
    if (!month || !day) return { value: null, problem: `${label}: choose both a month and a day, or neither.` };
    const stored = monthDay(Number(month), Number(day));
    if (!isMonthDay(stored)) return { value: null, problem: `${label}: choose a day that exists in that month.` };
    value[key] = stored;
  }
  return { value, problem: null };
}

/** "Birthday 5 Jan · Anniversary 12 Jun", or null when neither is known. */
export function occasionsText(occasions: Occasions | null | undefined) {
  if (!occasions) return null;
  const parts = FIELDS.flatMap(({ key, label }) => (occasions[key] ? [`${label} ${monthDayLabel(occasions[key]!)}`] : []));
  return parts.length ? parts.join(" · ") : null;
}

const SELECT = "h-11 min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

/** Birthday and anniversary in the Edit dialog: a month and a day each, never a year. */
export function OccasionFields({ value, onChange, disabled }: { value: OccasionDraft; onChange: (next: OccasionDraft) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <fieldset className="grid gap-3" aria-describedby={`${id}-hint`}>
      <legend className="text-sm font-medium">Occasions (optional)</legend>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">Month and day only. We never ask for the year.</p>
      {FIELDS.map(({ key, label }) => {
        const { month, day } = value[key];
        const days = month ? daysInMonth(Number(month)) : 31;
        const set = (next: Partial<{ month: string; day: string }>) => {
          const merged = { month, day, ...next };
          // A day the new month doesn't have (31 Apr) is cleared rather than kept.
          if (merged.month && merged.day && Number(merged.day) > daysInMonth(Number(merged.month))) merged.day = "";
          onChange({ ...value, [key]: merged });
        };
        return (
          <div key={key} className="grid gap-1">
            <span id={`${id}-${key}`} className="text-sm">{label}</span>
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
              <Label htmlFor={`${id}-${key}-month`} className="sr-only">{label} month</Label>
              <select id={`${id}-${key}-month`} aria-describedby={`${id}-${key}`} className={SELECT} value={month} disabled={disabled} onChange={(event) => set({ month: event.target.value })}>
                <option value="">Month</option>
                {MONTHS.map((name, index) => <option key={name} value={String(index + 1)}>{name}</option>)}
              </select>
              <Label htmlFor={`${id}-${key}-day`} className="sr-only">{label} day</Label>
              <select id={`${id}-${key}-day`} aria-describedby={`${id}-${key}`} className={SELECT} value={day} disabled={disabled} onChange={(event) => set({ day: event.target.value })}>
                <option value="">Day</option>
                {Array.from({ length: days }, (_, index) => String(index + 1)).map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}
