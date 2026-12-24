import { useTranslations } from "use-intl";
import { cn } from "@/lib/utils";

type Quality = "missing" | "estimated";

const TONES: Record<Quality, string> = {
  missing: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  estimated: "bg-sky-500/15 text-sky-800 dark:text-sky-300",
};

/**
 * A cost that isn't actual, in the same words everywhere in Stock › Valuation: "No cost" or "Estimated", with an
 * optional detail after it ("No cost · 3 pieces").
 */
export function CostQualityFlag({ quality, detail }: { quality: Quality; detail?: string }) {
  const t = useTranslations("Commerce.stock.costQuality");
  return (
    <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", TONES[quality])}>
      {detail ? `${t(quality)} · ${detail}` : t(quality)}
    </span>
  );
}

/** The weakest cost a report row rests on: no cost outranks an estimate; nothing when every cost is actual. */
export function WorstCostFlag({ row }: { row: { estimated: number; missing: number } }) {
  if (row.missing > 0) return <CostQualityFlag quality="missing" />;
  if (row.estimated > 0) return <CostQualityFlag quality="estimated" />;
  return null;
}
