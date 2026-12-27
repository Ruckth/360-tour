import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Package } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useCatchFocus } from "@/components/ui/hold-button";
import { useCommerceCopy } from "./commerce-copy";
import { refusalText } from "./commerce-refusals";
import { withSwapOwner } from "./pay-desk-backend";
import type { Run } from "./useOrderWrites";

type Sessions = NonNullable<FunctionReturnType<typeof api.pos.packages.sessionsFor>>;
export type RowSessions = { block: Sessions["block"]; branchId?: Id<"branches"> } & Sessions["visits"][number];

/**
 * A visit on the bill that a package can pay for: Use 1 session, or the session in use and how to take it off. A
 * package that can't be used now says why. A visit that names no guest asks first whether it is the bill's guest.
 */
export default function RowSession({ session, disabled, run }: { session: RowSessions; disabled: boolean; run: Run }) {
  const copy = useCommerceCopy();
  const { t } = copy;
  const use = withSwapOwner(useMutation(api.pos.packages.useSession));
  const undo = withSwapOwner(useMutation(api.pos.packages.undoSession));
  const [asking, setAsking] = useState<Id<"sessionGrants"> | null>(null);
  const { lineId, using, options, guest, confirm, block, branchId } = session;
  // The button pressed is gone after the change: the keyboard goes on from what took its place.
  const [changed, setChanged] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  useCatchFocus(place, changed && (using ? "used" : "options"));
  if (using) {
    return (
      <div ref={place} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gold/40 bg-gold/5 py-1 pl-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="session-used">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="block font-medium">{t("packages.paysVisit", { name: using.packageName })}</span>
          {using.problem ? <span role="alert" className="block text-xs text-destructive">{refusalText(using.problem, copy)}</span>
            : <span className="block text-xs text-muted-foreground tabular-nums">{t("packages.leftBeforeAfter", { before: using.left, after: using.left - 1 })}</span>}
        </span>
        <Button type="button" variant="ghost" className="h-11" disabled={disabled} onClick={() => void run(() => undo({ lineId }), () => setChanged(true))}>{t("vouchers.takeOff")}</Button>
      </div>
    );
  }
  const apply = (grantId: Id<"sessionGrants">) => run(() => use({ lineId, grantId, ...(confirm ? { confirmGuest: true } : {}), ...(branchId ? { branchId } : {}) }), () => { setAsking(null); setChanged(true); });
  return (
    <div ref={place} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ul className="grid gap-2" data-testid="session-options">
        {options.map(({ grantId, packageName, left, problem }) => (
          <li key={grantId} className="grid gap-2 rounded-lg border border-border py-1 pl-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 flex-1 basis-32 items-start gap-2 [overflow-wrap:anywhere]">
                <Package aria-hidden className="mt-0.5 size-4 shrink-0 text-gold-text" />
                <span className="min-w-0">
                  <span className="block">{t("packages.sessionsLeft", { name: packageName, count: left })}</span>
                  {block || problem ? <span className="block text-xs text-muted-foreground">{block ? t("vouchers.unavailableRoomStay") : refusalText(problem!, copy)}</span> : null}
                </span>
              </span>
              {block || problem || asking === grantId ? null : (
                <Button type="button" variant="outline" className="mr-1 h-11" disabled={disabled} aria-label={`${t("packages.useOneSession")}: ${packageName}`} onClick={() => { if (confirm) setAsking(grantId); else void apply(grantId); }}>{t("packages.useOneSession")}</Button>
              )}
            </div>
            {asking === grantId ? (
              <div className="grid gap-2 pr-3 pb-2" role="group" aria-label={t("refusals.sessionConfirmGuest", { name: guest })}>
                <p>{t("refusals.sessionConfirmGuest", { name: guest })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" className="h-auto min-h-11 whitespace-normal" disabled={disabled} onClick={() => void apply(grantId)}>{t("packages.thisIsCustomer", { name: guest })}</Button>
                  <Button type="button" variant="outline" className="h-11" disabled={disabled} onClick={() => setAsking(null)}>{t("vouchers.cancel")}</Button>
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
