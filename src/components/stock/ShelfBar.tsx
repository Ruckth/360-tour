import { useTranslations } from "use-intl";
import { cn } from "@/lib/utils";
import { formatUnits, type PackLine } from "./purchase-pack";

type Shelf = { onHand: number; onOrder?: number; thisOrder?: number; reorderPoint?: number };

/** The parts of the bar in percent of its width. Stock below zero has no length; its number beside the bar says so. */
export function shelfParts({ onHand, onOrder = 0, thisOrder = 0, reorderPoint }: Shelf) {
  const held = Math.max(0, onHand), total = held + onOrder + thisOrder;
  const width = Math.max(1, total, reorderPoint ?? 0), share = (units: number) => (units / width) * 100;
  return { onHand: share(held), onOrder: share(onOrder), thisOrder: share(thisOrder), mark: reorderPoint === undefined ? null : share(reorderPoint) };
}

const LOOKS = {
  onHand: "bg-foreground/75",
  onOrder: "bg-[repeating-linear-gradient(135deg,var(--color-muted-foreground)_0_2px,transparent_2px_5px)] ring-1 ring-inset ring-muted-foreground",
  thisOrder: "rounded-e-full border border-dashed border-foreground bg-background",
} as const;

/**
 * What stands on the shelf against its reorder point: solid is on hand, striped is on order, dashed is this order, and the
 * upright line is the reorder point. `words` writes the same numbers under it; without them the bar says them itself.
 */
export function ShelfBar({ line, words = false, className, ...shelf }: Shelf & { line: PackLine; words?: boolean; className?: string }) {
  const t = useTranslations("Commerce.stock");
  const { onHand, onOrder = 0, thisOrder = 0, reorderPoint } = shelf, parts = shelfParts(shelf);
  const said = [
    { key: "onHand" as const, text: t("search.onHand", { count: formatUnits(onHand, line) }) },
    ...(onOrder > 0 ? [{ key: "onOrder" as const, text: t("search.onOrder", { count: formatUnits(onOrder, line) }) }] : []),
    ...(thisOrder > 0 ? [{ key: "thisOrder" as const, text: t("balances.thisOrder", { quantity: formatUnits(thisOrder, line) }) }] : []),
  ];
  const point = reorderPoint === undefined ? null : t("balances.row.reorderAt", { quantity: formatUnits(reorderPoint, line) });
  return (
    <div className={cn("grid min-w-0 gap-1", className)} data-slot="shelf">
      <div {...words ? { "aria-hidden": true } : { role: "img", "aria-label": [...said.map((one) => one.text), ...(point ? [point] : [])].join(", ") }} className="relative py-1">
        <div className="flex h-2 overflow-hidden rounded-full bg-foreground/10">
          {said.map(({ key }) => parts[key] > 0 ? <span key={key} data-part={key} className={cn("min-w-1.5", LOOKS[key])} style={{ width: `${parts[key]}%` }} /> : null)}
        </div>
        {parts.mark === null ? null : (
          <span data-part="mark" className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground ring-1 ring-card" style={{ left: `clamp(1px, ${parts.mark}%, calc(100% - 1px))` }} />
        )}
      </div>
      {words ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
          {said.map(({ key, text }) => <li key={key} className="flex items-center gap-1.5"><span aria-hidden className={cn("size-2.5 shrink-0", LOOKS[key], key === "thisOrder" && "rounded-none")} />{text}</li>)}
          {point ? <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-0.5 shrink-0 bg-foreground" />{point}</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
