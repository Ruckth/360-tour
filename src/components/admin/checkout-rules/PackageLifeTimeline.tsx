import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { EXAMPLE, packageLife, type LifePoint } from "./package-life";
import type { Terms } from "./use-checkout-rules";

const WORDS: Record<LifePoint["id"], (point: LifePoint) => { when: string; what: string; money: string }> = {
  sold: () => ({ when: "Day 0", what: "Sold", money: `${formatMoney(EXAMPLE.price)} paid` }),
  unused: ({ day, back }) => ({ when: `To day ${day}`, what: "Nothing used", money: `${formatMoney(back)} back` }),
  used: ({ day, back }) => ({ when: `To day ${day}`, what: `${EXAMPLE.used} used`, money: `${formatMoney(back)} back` }),
  ended: ({ day, back }) => back
    ? { when: `After day ${day}`, what: `${EXAMPLE.sessions - EXAMPLE.used} left over`, money: `${formatMoney(back)} kept` }
    : { when: `After day ${day}`, what: `${EXAMPLE.sessions - EXAMPLE.used} lost`, money: `${formatMoney(0)} back` },
};

/** One package from the sale to after its last day: what is left of it and the money the guest can get back, as the rules being typed say. */
export function PackageLifeTimeline({ terms }: { terms: Terms }) {
  return (
    <figure className="grid gap-2" data-testid="package-life">
      <figcaption className="text-xs text-muted-foreground">Example: {EXAMPLE.sessions} sessions for {formatMoney(EXAMPLE.price)}</figcaption>
      <ol className="grid sm:grid-flow-col sm:auto-cols-fr">
        {packageLife(terms).map((point) => {
          const { when, what, money } = WORDS[point.id](point);
          return (
            <li key={point.id} className="relative grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 border-l-2 border-border py-1.5 pl-4 text-xs sm:grid-cols-1 sm:gap-y-0.5 sm:border-l-0 sm:border-t-2 sm:py-0 sm:pt-3 sm:pr-3 sm:pl-0">
              <span aria-hidden className={cn("absolute top-3 -left-[5px] size-2 rounded-full sm:-top-[5px] sm:left-0", point.id === "ended" && !point.back ? "bg-destructive" : "bg-foreground")} />
              <span className="min-w-0"><span className="font-medium">{when}</span> <span className="text-muted-foreground">· {what}</span></span>
              <span className={cn("text-right text-sm font-semibold whitespace-nowrap tabular-nums sm:text-left", point.id === "ended" && !point.back && "text-destructive")}>{money}</span>
              <span aria-hidden className="flex gap-1 pt-1">
                {point.sessions.map((state, index) => (
                  <span key={index} data-session={state} className={cn("size-2.5 rounded-full border-[1.5px]",
                    state === "left" ? "border-primary bg-primary" : state === "used" ? "border-muted-foreground" : "border-dashed border-destructive")} />
                ))}
              </span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
