import { spotWords, type BodyMark, type BodySpot } from "convex/shared/bodyMap";
import { cn } from "@/lib/utils";

export const MARKS: readonly [BodyMark, string][] = [["focus", "Focus"], ["avoid", "Avoid"]];

/** The mark's sign: filled for focus, striped for avoid, so colour is never the only difference. */
export function MarkSign({ mark }: { mark: BodyMark }) {
  return (
    <span aria-hidden="true" className={cn("inline-block size-3 shrink-0 rounded-sm", mark === "focus" ? "bg-teal-700 dark:bg-teal-400"
      : "bg-[repeating-linear-gradient(45deg,#c2331f_0_2px,#f0b6ab_2px_4px)]")} />
  );
}

/** A map in words, the same everywhere. `avoid` first when something must be left alone. */
export default function MapWords({ spots, className }: { spots: readonly BodySpot[]; className?: string }) {
  const lines = MARKS.map(([mark, label]) => ({ mark, label, words: spotWords(spots, mark) })).filter((line) => line.words);
  if (!lines.length) return <p className={cn("text-sm text-muted-foreground", className)}>Nothing marked on the body map</p>;
  return (
    <ul className={cn("grid gap-0.5 text-sm", className)}>
      {lines.map(({ mark, label, words }) => (
        <li key={mark} className="flex min-w-0 items-baseline gap-1.5">
          <MarkSign mark={mark} />
          <span className="min-w-0 break-words"><b className="font-semibold">{label}</b> {words.toLowerCase()}</span>
        </li>
      ))}
    </ul>
  );
}
