import { Gift } from "lucide-react";
import { eligibleGoodwill } from "convex/shared/membership";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import type { OrderView } from "./types";

/**
 * The guest's own invite rewards, offered like Use credit and never used by themselves. `reward`: what this bill could
 * take of them (`available`) and what it takes now (`used`). Its own file, so Checkout opens without it: few guests have one.
 */
export default function UseReward({ view, reward, use, onUseChange, disabled }: {
  view: OrderView;
  reward: { available: number; used: number; endsAt: number | null };
  use: boolean;
  onUseChange: (use: boolean) => void;
  disabled?: boolean;
}) {
  if (reward.available <= 0 || view.totals.due <= 0 || !eligibleGoodwill(view.lines)) return null;
  return (
    <label data-testid="use-reward" className={cn("-mx-2 mb-1 flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/60", disabled && "opacity-50")}>
      <input type="checkbox" className="size-5" checked={use} disabled={disabled} onChange={(event) => onUseChange(event.target.checked)} />
      <Gift aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 grow basis-36">Use invite credit · <span className="tabular-nums">{formatMoney(reward.available)}</span> available
        {reward.endsAt === null ? null : <span className="block text-xs text-muted-foreground">Until {staffDate(lastUsableAt(reward.endsAt))}</span>}</span>
      {use && reward.used ? <span className="ml-auto font-sans tabular-nums">−{formatMoney(reward.used)}</span> : null}
    </label>
  );
}
