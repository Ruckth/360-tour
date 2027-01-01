import type { PackageContent } from "convex/shared/commerce/pricing";
import { SplitBar } from "@/components/ui/split-bar";
import { formatMoney } from "@/shared/format";
import { packageSplit, type SplitRule } from "./package-split";

const PARTS = {
  voucher: { label: "Gift voucher", color: "var(--gold-text)" },
  sessions: { label: "Sessions", color: "var(--calendar-blue)" },
  product: { label: "Products", color: "var(--calendar-teal)" },
} as const;

/** A package's price cut into what is inside, as the till will share it. Nothing while there is only one kind of thing to share it over. */
export function PackageSplitBar({ title, price, contents, rule }: { title: string; price: number; contents: readonly PackageContent[]; rule: SplitRule }) {
  const parts = packageSplit(price, contents, rule);
  if (!parts || parts.length < 2) return null;
  return (
    <figure className="grid min-w-0 gap-2 text-xs" data-testid="package-split">
      <figcaption className="text-muted-foreground">{title}: {formatMoney(price)}. A refund gives back each part&apos;s share.</figcaption>
      <SplitBar label={parts.map(({ kind, share }) => `${PARTS[kind].label} ${formatMoney(share)}`).join(", ")} parts={parts.map(({ kind, share }) => ({ key: kind, amount: share, color: PARTS[kind].color }))} />
      <ul aria-hidden className="flex flex-wrap gap-x-4 gap-y-1">
        {parts.map(({ kind, share }) => (
          <li key={kind} className="flex items-baseline gap-1.5">
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: PARTS[kind].color }} />
            <span className="text-muted-foreground">{PARTS[kind].label}</span> <span className="font-semibold whitespace-nowrap tabular-nums">{formatMoney(share)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
