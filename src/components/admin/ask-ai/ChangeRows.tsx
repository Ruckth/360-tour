import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatCardValue, useCardFormat, type CardFormat } from "@/lib/ask-ai/card-format";
import type { CardRow, CardValue } from "./ask-ai-types";

/**
 * A card's before → after rows, in ChangeConfirmDialog's look: the old value struck through, then the new one in
 * bold. Dates, money and counts never break mid-value on a phone; free text and SKUs break only when one alone is wider than the card.
 * Rows come from the server's dry run, never from the AI's text.
 */
export function ChangeRows({ rows, labelId }: { rows: readonly CardRow[]; labelId?: string }) {
  const format = useCardFormat();
  if (!rows.length) return null;
  return (
    <dl aria-labelledby={labelId} className="m-0 grid px-3 py-1.5 text-sm">
      {rows.map((row, index) => (
        <div
          key={`${row.labelKey}-${index}`}
          className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] gap-x-3 border-b border-dashed border-border py-1.5 last:border-b-0 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]"
        >
          <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{rowLabel(row.labelKey, format)}</dt>
          <dd className="m-0 min-w-0">
            <RowValue row={row} format={format} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function rowLabel(key: string, format: CardFormat) {
  return format.has(`rows.${key}`) ? format.t(`rows.${key}`) : format.t("rows.unknown");
}

function RowValue({ row, format }: { row: CardRow; format: CardFormat }) {
  if (row.before && row.after) {
    const changed = formatCardValue(row.before, format) !== formatCardValue(row.after, format);
    if (!changed) return <Value value={row.after} format={format} />;
    return (
      <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span className="sr-only">{format.t("card.rows.from")}</span>
        <Value value={row.before} format={format} className="text-muted-foreground line-through decoration-muted-foreground/60" />
        <ArrowRight aria-hidden className="size-3.5 shrink-0 translate-y-0.5 text-muted-foreground rtl:rotate-180" />
        <span className="sr-only">{format.t("card.rows.to")}</span>
        <Value value={row.after} format={format} className="font-semibold text-foreground" />
      </span>
    );
  }
  const only = row.value ?? row.after ?? row.before;
  return only ? <Value value={only} format={format} /> : null;
}

function Value({ value, format, className }: { value: CardValue; format: CardFormat; className?: string }) {
  return (
    <span className={cn(value.type === "text" || value.type === "sku" ? "[overflow-wrap:anywhere]" : "whitespace-nowrap", className)}>
      {formatCardValue(value, format)}
    </span>
  );
}
