import type { ReactElement } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ConditionLine } from "./ConditionLine";
import { LevelMedal } from "./LevelMedal";
import type { ConditionView, LevelView } from "./types";

/**
 * The level ladder in a bottom sheet, opened by `children` (the level card's ⓘ): every level with
 * Reached, Current or Next, then what the next level takes, condition by condition. Never pay.
 */
export function LevelLadder({ name, levels, heldIndex, conditions, months, note, children }: {
  name: string;
  levels: LevelView[];
  heldIndex: number;
  conditions: ConditionView[];
  /** How many months running the conditions must be met. */
  months: number;
  note?: string;
  children: ReactElement;
}) {
  const held = levels[heldIndex];
  const next = levels[heldIndex + 1];
  return (
    <Sheet>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent side="bottom" data-testid="level-ladder" className="md:bottom-4 md:left-1/2 md:right-auto md:w-[30rem] md:-translate-x-1/2 md:rounded-2xl md:border">
        <SheetHeader>
          <SheetTitle>Level ladder</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">{held ? `${name} · ${held.name}` : name}</SheetDescription>
        </SheetHeader>
        <ul aria-label="Levels" className="grid">
          {levels.map((level, i) => (
            <li key={level.id} data-status={i < heldIndex ? "reached" : i === heldIndex ? "current" : i === heldIndex + 1 ? "next" : "ahead"} className="flex items-center gap-2.5 border-b border-border py-2 text-sm last:border-0">
              <LevelMedal level={level} on={i <= heldIndex} />
              <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{level.name}</span>
              {i < heldIndex ? <span className="text-xs font-semibold whitespace-nowrap text-emerald-700 dark:text-emerald-400"><span aria-hidden>✓ </span>Reached</span>
                : i === heldIndex ? <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-primary-foreground">Current</span>
                : i === heldIndex + 1 ? <span className="text-xs font-semibold whitespace-nowrap text-gold-text">Next</span> : null}
            </li>
          ))}
        </ul>
        {next && conditions.length ? (
          <div className="grid gap-1.5">
            <p className="text-sm font-semibold">{months > 1 ? `To reach ${next.name}, every month for ${months} months running` : `To reach ${next.name}, in one month`}</p>
            <ul aria-label={`What ${next.name} takes`} className="grid gap-1">
              {conditions.map((condition) => <ConditionLine key={condition.id} condition={condition} />)}
            </ul>
          </div>
        ) : null}
        <div className="grid gap-1 text-xs text-muted-foreground">
          <p>Levels follow the rules the owner sets. A level-up changes commission from the 1st of next month; a salary change is agreed separately.</p>
          {note ? <p>{note}</p> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
