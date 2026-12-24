import { HEARD_FROM, type HeardFrom } from "convex/shared/heardFrom";

/** What staff tap and read for each "Heard from" answer (convex/shared/heardFrom). */
export const HEARD_FROM_LABELS: Record<HeardFrom, string> = {
  walk_in: "Walk-in",
  phone: "Phone",
  line: "LINE",
  facebook: "Facebook",
  instagram: "Instagram",
  google: "Google",
  friend: "Friend",
  partner: "Partner",
};

export const HEARD_FROM_OPTIONS = HEARD_FROM.map((value) => ({ value, label: HEARD_FROM_LABELS[value] }));

/** An answer's label; an unknown stored value is shown as it is rather than hidden. */
export function heardFromLabel(value: string): string {
  return (HEARD_FROM_LABELS as Record<string, string>)[value] ?? value;
}
