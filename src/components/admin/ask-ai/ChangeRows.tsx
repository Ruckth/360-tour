import { ArrowRight } from "lucide-react";
import { useSyncExternalStore } from "react";
import { CopyButton } from "@/components/admin/marketing/MarketingBits";
import { shortUrl } from "@/components/admin/marketing/marketing-format";
import { cn } from "@/lib/utils";
import { formatCardValue, rowLabel, useCardFormat, type CardFormat } from "@/lib/ask-ai/card-format";
import type { CardRow, CardValue } from "./ask-ai-types";

/**
 * A card's before → after rows, in ChangeConfirmDialog's look: the old value struck through, then the new one in
 * bold. Dates, money and counts never break mid-value on a phone; a method's name ("FIFO (เข้าก่อนออกก่อน)") wraps between its
 * words; free text and SKUs break only when one alone is wider than the card. With very large text the value goes under
 * its name, so an amount is never cut.
 * Rows come from the server's dry run, never from the AI's text. With `copyLink` (what a change did, on a done card), a
 * short link the same rows call live gets the Links list's Copy button for its full address.
 */
export function ChangeRows({ rows, copyLink = false }: { rows: readonly CardRow[]; copyLink?: boolean }) {
  const format = useCardFormat();
  const origin = useSyncExternalStore(noSubscribe, siteOrigin, serverOrigin);
  if (!rows.length) return null;
  const live = copyLink && rows.some((row) => row.label === "linkStatus" && row.value.type === "choice" && row.value.choice === "active");
  return (
    <dl className="@container m-0 grid px-3 py-1.5 text-sm">
      {rows.map((row, index) => (
        <div
          key={`${row.label}-${index}`}
          className="grid gap-x-3 border-b border-dashed border-border py-1.5 last:border-b-0 @[14rem]:grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] sm:@[14rem]:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]"
        >
          <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{rowLabel(format, row.label)}</dt>
          <dd className="m-0 min-w-0">
            {live && row.label === "shortLink" && row.value.type === "text" ? (
              <span className="flex min-w-0 items-center gap-1">
                <RowValue row={row} format={format} />
                <CopyButton
                  text={shortUrl(origin, row.value.text).full}
                  label={format.t("card.rows.copy", { value: row.value.text })}
                  status={{ copied: format.t("card.rows.copied"), failed: format.t("card.rows.copyFailed") }}
                  className="-my-1 size-8 shrink-0 max-sm:size-10 [&_svg]:size-3.5"
                />
              </span>
            ) : (
              <RowValue row={row} format={format} />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// Short links live on the site the admin is served from, as on the Links screen; none during server render.
const noSubscribe = () => () => {};
const siteOrigin = () => window.location.origin;
const serverOrigin = () => "";

function RowValue({ row, format }: { row: CardRow; format: CardFormat }) {
  if (row.before) {
    const changed = formatCardValue(row.before, format, row.label) !== formatCardValue(row.value, format, row.label);
    if (!changed) return <Value value={row.value} label={row.label} format={format} />;
    return (
      <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span className="sr-only">{format.t("card.rows.from")}</span>
        <Value value={row.before} label={row.label} format={format} className="text-muted-foreground line-through decoration-muted-foreground/60" />
        <ArrowRight aria-hidden className="size-3.5 shrink-0 translate-y-0.5 text-muted-foreground rtl:rotate-180" />
        <span className="sr-only">{format.t("card.rows.to")}</span>
        <Value value={row.value} label={row.label} format={format} className="font-semibold text-foreground" />
      </span>
    );
  }
  return <Value value={row.value} label={row.label} format={format} />;
}

function Value({ value, label, format, className }: { value: CardValue; label: string; format: CardFormat; className?: string }) {
  // Free text and SKUs break anywhere; method names wrap between words (Thai at 320 px); other values stay on one line.
  const breaksAnywhere = value.type === "text" || value.type === "sku";
  const oneLine = !breaksAnywhere && value.type !== "method";
  return (
    <span className={cn(breaksAnywhere && "[overflow-wrap:anywhere]", oneLine && "whitespace-nowrap", className)}>
      {formatCardValue(value, format, label)}
    </span>
  );
}
