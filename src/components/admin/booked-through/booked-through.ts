import { agentNameOf, BOOKED_THROUGH, bookedThroughName, type BookedThrough } from "convex/shared/bookedThrough";

/** "Booked through" as it is being filled in. */
export type Through = { through: BookedThrough | null; agent: string };

export const NOT_NOTED = "Not noted";

/** The usual ways, and the one already stored when it only comes from a linked calendar (Expedia). */
export const throughOptions = (stored: BookedThrough | null) => [
  { value: "", label: NOT_NOTED },
  ...[...BOOKED_THROUGH, ...(stored && !(BOOKED_THROUGH as readonly string[]).includes(stored) ? [stored] : [])].map((value) => ({ value, label: bookedThroughName(value) })),
];

/** "Agent · Siam Trips", "LINE". */
export function throughText(through: BookedThrough | null | undefined, agent?: string | null) {
  if (!through) return NOT_NOTED;
  return through === "agent" && agent ? `${bookedThroughName(through)} · ${agent}` : bookedThroughName(through);
}

/** Why a price was agreed, as the history keeps it: staff don't type it when an agent booked. */
export const agreedWith = ({ through, agent }: Through) => through === "agent" ? `Agreed with ${agentNameOf(through, agent) ?? "the agent"}` : "";

/** What is saved: nothing for "Not noted". */
export const throughArgs = ({ through, agent }: Through) => {
  const agentName = agentNameOf(through, agent);
  return through ? { bookedThrough: through, ...(agentName ? { agentName } : {}) } : {};
};
