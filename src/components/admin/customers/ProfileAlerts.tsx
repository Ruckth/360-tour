import type { CustomerLens } from "convex/shared/customerLens";
import { Clock, CircleAlert } from "lucide-react";
import { Button, ButtonLink } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { dueText } from "./customer-chase";
import { owesSomething, unpaidHeadline } from "./customer-history";
import { useDebtHref } from "./ProfileBills";
import { TOUCH } from "./customer-ui";
import type { ProfileData } from "./use-profile-data";

/** "฿8,500 unpaid · Across 1 open bill"; a count or "To check" leads without "unpaid". */
const alertText = (headline: { value: string; hint: string }) =>
  headline.value === "To check" ? headline.hint : /^\d+ (open bills?|unpaid)$/.test(headline.value) ? `${headline.value} · ${headline.hint}` : `${headline.value} unpaid · ${headline.hint}`;

const LINE = "flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-sm";
const ACTION = cn("h-auto min-h-0 p-0 font-semibold", TOUCH);

/**
 * One line each for what needs staff now: what is unpaid (a stay or visit opens itself, Collect opens the open-bill chooser) and a
 * follow-up due today or overdue (Open goes to the Activity tab, where To chase has its actions).
 * Both need the lens's `due`; a viewer without it sees neither, and nothing when there is nothing due.
 */
export function ProfileAlerts({ lens, data, onCollect, onOpenFollowUp, className }: {
  lens: CustomerLens; data: ProfileData; onCollect: () => void; onOpenFollowUp: () => void; className?: string;
}) {
  const debtHref = useDebtHref();
  if (!lens.due) return null;
  const { unpaid, chase } = data;
  // On the visit page what they owe is said once, by the strip and the Money tab.
  const headline = unpaid && owesSomething(unpaid) && data.toPay === undefined ? unpaidHeadline(unpaid) : null;
  // Follow-ups only: balances show in Unpaid and expiries in Balances, so each is told once.
  const followUp = chase?.items.find((item) => item.kind === "manual" && (item.dueState === "today" || item.dueState === "overdue"));
  if (!headline && !followUp) return null;
  // What is on no bill is paid from the stay or visit itself; the bill chooser has nothing for it.
  const first = unpaid?.unbilled[0], firstHref = first && debtHref(first);
  return (
    <div role="group" aria-label="Needs attention" className={cn("grid max-w-3xl divide-y divide-border overflow-hidden rounded-lg border border-border", className)}>
      {headline ? (
        <div className={cn(LINE, "bg-destructive/5")}>
          <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
          <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{alertText(headline)}</p>
          {first && firstHref ? <ButtonLink href={firstHref} variant="link" className={ACTION}>{first.kind === "stay" ? "Open stay" : "Open visit"}</ButtonLink> : null}
          {unpaid?.bills.length ? <Button variant="link" className={ACTION} onClick={onCollect}>Collect</Button> : null}
        </div>
      ) : null}
      {followUp ? (
        <div className={cn(LINE, "bg-amber-50 text-amber-950 dark:bg-amber-400/10 dark:text-amber-100")}>
          <Clock aria-hidden className="size-4 shrink-0" />
          <p className="min-w-0 font-medium [overflow-wrap:anywhere]">
            Follow-up {followUp.dueState === "overdue" ? "overdue" : "due today"}: {followUp.reason}
            {followUp.dueState === "overdue" ? <span className="font-normal"> · {dueText(followUp)}</span> : null}
          </p>
          <Button variant="link" className={ACTION} onClick={onOpenFollowUp}>Open</Button>
        </div>
      ) : null}
    </div>
  );
}
