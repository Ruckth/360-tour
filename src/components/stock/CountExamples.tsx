import type { Id } from "convex/_generated/dataModel";
import { useTranslations } from "use-intl";
import { countDifference, sheetSystemNumber, type CountLine } from "./count-display";
import type { CountCopy } from "./count-errors";
import { CountEntry } from "./CountSheetParts";
import type { CountAutosave } from "./use-count-autosave";

const ID = "example" as Id<"stockCountLines">;
/** Only what a row reads of its line: an item with `onHand` in the system now. */
const lineWith = (onHand: number) => ({ _id: ID, onHand }) as CountLine;

/** A count with a sale before and one after it, by the sheet's own rule: the difference is against the stock at that moment. */
export function countWhileSelling({ start, soldBefore, counted, soldAfter }: { start: number; soldBefore: number; counted: number; soldAfter: number }) {
  const atCount = start - soldBefore, diff = countDifference(lineWith(atCount), counted, false, false)!;
  // Approving adds the difference to what the system has by then.
  return { atCount, diff, after: atCount - soldAfter + diff };
}

const EXAMPLE = { start: 10, soldBefore: 1, counted: 8, soldAfter: 2 };

/** Keep selling, drawn: a sale, the count, another sale. `label` says the rule in words for a screen reader. */
export function CountWhileSelling({ label }: { label: string }) {
  const t = useTranslations("Commerce.stock.count") as unknown as CountCopy;
  const { start, soldBefore, counted, soldAfter } = EXAMPLE, { atCount, diff, after } = countWhileSelling(EXAMPLE);
  const steps = [
    { what: t("start.sale", { count: soldBefore }), then: `${start} → ${atCount}` },
    { what: t("start.youCount", { count: counted }), then: t("entry.short", { count: -diff }), count: true },
    { what: t("start.sale", { count: soldAfter }), then: `${counted} → ${after}` },
  ];
  return (
    <div className="grid min-w-0 gap-1">
      <p className="sr-only">{label}</p>
      <ol aria-hidden data-testid="count-while-selling" className="grid grid-cols-[repeat(auto-fit,minmax(min(5.5rem,100%),1fr))] text-sm">
        {steps.map(({ what, then, count }, index) => (
          <li key={index} className="grid min-w-0 content-start gap-0.5 pe-2">
            <span className="mb-1 flex items-center">
              <span className={count ? "size-3 shrink-0 rounded-full bg-foreground" : "size-3 shrink-0 rounded-full border-2 border-muted-foreground"} />
              <span className="h-px flex-1 bg-border" />
            </span>
            <span className={count ? "font-semibold" : ""}>{what}</span>
            <span className={count ? "font-medium text-destructive tabular-nums" : "text-muted-foreground tabular-nums"}>{then}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One row as the people who count see it, with the system's number or without it: the sheet's own box, not to be typed in. */
export function CountRowExample({ name, sku, onHand, blind, label }: { name: string; sku?: string; onHand: number; blind: boolean; label: string }) {
  const t = useTranslations("Commerce.stock.count") as unknown as CountCopy;
  const line = lineWith(onHand), system = sheetSystemNumber(line, blind), typed = onHand > 0 ? onHand - 1 : 1;
  const autosave = {
    lock: "owner", textOf: () => String(typed), draftOf: () => undefined, countedOf: () => typed, waiting: () => false,
    edit: () => {}, settle: () => {}, flush: async () => {}, retry: async () => {},
  } as unknown as CountAutosave;
  return (
    <div className="min-w-0">
      <p className="sr-only">{label}</p>
      <div inert aria-hidden data-testid="count-row-example" className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-y border-border py-1.5">
        <div className="grid min-w-0 flex-1 basis-24 gap-0.5 text-sm leading-tight">
          <span className="font-medium [overflow-wrap:anywhere]">{name}</span>
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {sku ? <span className="[overflow-wrap:anywhere]">{sku}</span> : null}
            {system !== undefined ? <span>{t("system", { count: system })}</span> : null}
          </span>
        </div>
        <CountEntry t={t} line={line} label={name} autosave={autosave} blind={blind} example />
      </div>
    </div>
  );
}
