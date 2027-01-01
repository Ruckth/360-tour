import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Plus, TriangleAlert } from "lucide-react";
import { useContext, useId, useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import Link from "@/platform/link";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { AddFollowUpForm, ChaseItemActions } from "./ChaseActions";
import { ChaseShareAction } from "./ChaseShare";
import { dueText, lastOutcomeText, nextAction, outreachNote, ownerText, reasonText, type ChaseCardData } from "./customer-chase";
import { TOUCH } from "./customer-ui";
import { ProfileTabsOnly } from "./use-profile-data";

/**
 * The profile's To chase card, beside Money: what is due for this customer, earliest first, each with
 * its one next action (Open checkout, View ledger or Log outcome) and its menu, plus Add follow-up.
 * Balances and expiries clear on their own when paid, used or ended.
 */
export function ChaseCard({ customerId, name, canAdd, className, onSaved, id, onViewLedger }: {
  customerId: Id<"customers">; name: string; canAdd: boolean; className?: string; onSaved: (message: string) => void;
  id?: string;
  /** "View ledger" opens Balances on the profile tabs; without it the item links to the page's #packages. */
  onViewLedger?: (section: "unpaid" | "packages") => void;
}) {
  const today = useResortBusinessDate();
  const chase = useQuery(api.pos.customerFollowUps.customerChase, { customerId, today });
  const headingId = useId();
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  return (
    <section id={id} aria-labelledby={headingId} className={cn("grid content-start gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-lg font-semibold">To chase</h3>
        {canAdd ? <Button ref={addButton} variant="ghost" className="-mr-4" onClick={() => setAdding(true)}><Plus aria-hidden className="size-4" /> Add follow-up</Button> : null}
      </div>
      {chase === undefined ? <SkeletonRows label="Loading To chase" rows={2} /> : <ChaseList data={chase} customerId={customerId} name={name} onSaved={onSaved} onViewLedger={onViewLedger} />}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); addButton.current?.focus(); }}>
          {adding ? <AddFollowUpForm customerId={customerId} onCancel={() => setAdding(false)} onSaved={(message) => { setAdding(false); onSaved(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ChaseList({ data, customerId, name, onSaved, onViewLedger }: { data: ChaseCardData | null; customerId: Id<"customers">; name: string; onSaved: (message: string) => void; onViewLedger?: (section: "unpaid" | "packages") => void }) {
  const visitPage = useContext(ProfileTabsOnly) !== null;
  const [offer, setOffer] = useState<string>();
  // On the visit page, no row at all means nothing is queued to work it out: it isn't on its way.
  if (!data && visitPage) return <p className="text-sm text-muted-foreground">Not worked out for this customer yet.</p>;
  // No row yet, or not counted yet: say it is updating rather than "nothing to chase".
  if (!data || (!data.counted && data.items.length === 0)) return <p className="text-sm text-muted-foreground">Updating…</p>;
  return <>
    {data.items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing to chase. Open balances, packages or vouchers ending within 14 days, follow-ups and outreach show here.</p> : (
      <ul aria-label={`To chase for ${name}`} className="grid divide-y divide-border">
        {data.items.map((item) => {
          const action = nextAction(item);
          const outcome = lastOutcomeText(item);
          const consent = outreachNote(item);
          return (
            <li key={item.key} className="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div className="grid min-w-0 gap-0.5 text-sm">
                <span className="font-medium [overflow-wrap:anywhere]">{reasonText(item, { amount: !visitPage })}</span>
                <span className="text-xs text-muted-foreground">
                  <span className={cn(item.dueState === "overdue" && "font-medium text-destructive")}>{dueText(item)}</span> · {ownerText(item)}
                  {item.snoozedUntil ? <Badge variant="muted" className="ml-2">Snoozed</Badge> : null}
                </span>
                {consent ? <span className="text-xs text-muted-foreground">{consent}</span> : null}
                {outcome ? <span className="text-xs text-muted-foreground">Last: {outcome}</span> : null}
              </div>
              <div className={cn("flex flex-wrap items-center gap-1", !action.href && "max-sm:-ml-4")}>
                {(action.label === "View ledger" || action.label === "See unpaid") && onViewLedger ? <Button variant="link" className={cn("h-auto p-0 font-medium", TOUCH)} onClick={() => onViewLedger(action.label === "See unpaid" ? "unpaid" : "packages")}>{action.label}</Button>
                  : action.href ? <Link href={action.href} className={cn("inline-flex items-center text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>{action.label}</Link> : null}
                <ChaseShareAction item={item} name={name} onCopied={onSaved} offer={offer} onOffer={setOffer} />
                <ChaseItemActions customerId={customerId} item={item} name={name} onSaved={onSaved} outcomeButton={!action.href} />
              </div>
            </li>
          );
        })}
      </ul>
    )}
    {data.more > 0 ? <p className="text-xs text-muted-foreground">{data.more}{data.moreCapped ? "+" : ""} more {data.more === 1 && !data.moreCapped ? "follow-up" : "follow-ups"} due later.</p> : null}
    {data.updating && data.counted ? <p className="text-xs text-muted-foreground">Updating…</p> : null}
    {data.partial ? (
      <p className="flex gap-1.5 text-xs text-amber-900 dark:text-amber-200"><TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />Some bills, packages or vouchers couldn’t all be read, so something may be missing.</p>
    ) : null}
  </>;
}
