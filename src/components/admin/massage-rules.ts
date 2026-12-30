import type { WhenBedsFull } from "convex/shared/beds";
import type { FirstPlace } from "convex/shared/places";

/** The words for Settings › Booking rules › Massages, the same on the settings screen and in its history. */
type Option<T extends string> = { value: T; label: string; hint: string };

export const WHEN_BEDS_FULL_OPTIONS: readonly Option<WhenBedsFull>[] = [
  { value: "warn", label: "Warn only", hint: "Nobody is stopped" },
  { value: "warn_hide_online", label: "Warn staff, hide online", hint: "Guests online don’t see that time" },
  { value: "never", label: "Don’t allow", hint: "The time is not offered" },
];

export const FIRST_PLACE_OPTIONS: readonly Option<FirstPlace>[] = [
  { value: "soonest", label: "Soonest", hint: "First free time; a tie goes to the one that leaves no small gap" },
  { value: "fill_gaps", label: "Fill gaps", hint: "Up to 30 min later if that leaves no small gap" },
  { value: "fair_turns", label: "Fair turns", hint: "Up to 30 min later for who has the fewest massages that day" },
];

/** 0 is stored when nobody set a number. */
export const bedsText = (beds: number) => (beds > 0 ? String(beds) : "No limit");

/** One of these three settings in words, or null for any other. */
export function massageRuleText(name: string, value: unknown): string | null {
  if (name === "beds") return bedsText(Number(value));
  const options: readonly Option<string>[] | null = name === "whenBedsFull" ? WHEN_BEDS_FULL_OPTIONS : name === "firstPlace" ? FIRST_PLACE_OPTIONS : null;
  return options && (options.find((option) => option.value === value)?.label ?? String(value));
}
