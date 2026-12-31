import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useHandScene, type HandSceneStore } from "./scene";

/** Above the hours on a phone with more therapists than fit side by side: the way to the others, green when they have an empty place. */
export function HandCorner({ store, shown, others, onNext }: { store: HandSceneStore; shown: readonly string[]; others: number; onNext: () => void }) {
  const free = new Set(useHandScene(store)?.tiles.flatMap(({ staffId }) => shown.includes(staffId) ? [] : [staffId])).size;
  return (
    <button
      type="button"
      onClick={onNext}
      aria-label={`Other therapists: ${others}, ${free ? `${free} with an empty place` : "no empty place"}`}
      className={cn("flex h-full min-h-11 w-full items-center justify-center gap-0.5 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", free ? "text-emerald-800 dark:text-emerald-300" : "text-muted-foreground")}
    >
      +{others}<ChevronRight aria-hidden className="size-3.5" />
    </button>
  );
}
