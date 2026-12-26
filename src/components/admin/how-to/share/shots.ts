import type { Guide } from "convex/shared/guides/types";
import index from "@/guides/pictures/index.json";

/** One picture per step, taken from the real screen by `bun run guides:pictures`. `at`: how far down the control is. */
type Shot = { file: string; w: number; h: number; at: number; step: string };
type Taken = { made: string; shots: Shot[] };
const files = import.meta.glob<string>("../../../../guides/pictures/*.webp", { eager: true, query: "?url", import: "default" });
export const taken = (guide: Guide): Taken | undefined => (index as Record<string, Taken>)[guide.id];

/** A step's picture, by the step's ID, so a step that moved keeps its own. */
export function shotsOf(guide: Guide) {
  const shots = taken(guide)?.shots ?? [];
  return guide.steps.map(({ id }) => {
    const shot = shots.find(({ step }) => step === id), src = shot && files[`../../../../guides/pictures/${shot.file}`];
    return shot && src ? { ...shot, src } : undefined;
  });
}
