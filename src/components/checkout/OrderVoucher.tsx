import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { ChevronRight, Ticket } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { voucherUse } from "convex/shared/commerce/vouchers";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { eligibleGoodwill } from "convex/shared/membership";
import { useCommerceCopy } from "./commerce-copy";
import { refusalText } from "./commerce-refusals";
import type { CommerceRefusal, OrderView } from "./types";
import type { Run } from "./useOrderWrites";
import { withSwapOwner } from "./pay-desk-backend";
import { VoucherCodeField } from "./VoucherCodeField";

type OnOrder = NonNullable<FunctionReturnType<typeof api.pos.vouchers.onOrder>>;
/** One gift voucher paying part of the bill, as the payment sends it. */
export type VoucherPart = { voucherId: Id<"vouchers">; paid: number; goodwill: number };
type OrderVouchers = OnOrder & {
  parts: VoucherPart[]; total: number; goodwill: number;
  /** The guest's invite credit: what this bill could use of it beside its vouchers, and what of `total` it pays once staff chose it. */
  reward: { available: number; used: number; endsAt: number | null };
  /** A voucher is on the bill but its balance isn't here yet: payment waits, so nobody pays the whole amount another way. */
  loading: boolean;
  /** Vouchers are in use here, or one is on the bill: the bill shows "Use a voucher". */
  shown: boolean;
};

const NONE: OrderVouchers = { offered: false, max: 0, block: null, vouchers: [], parts: [], total: 0, goodwill: 0, reward: { available: 0, used: 0, endsAt: null }, loading: false, shown: false };

const sum = (parts: readonly VoucherPart[]) => parts.reduce((total, part) => total + part.paid + part.goodwill, 0);

/**
 * The gift vouchers entered on an open bill and what each pays: in the order they were entered, as much as the bill
 * needs. `useReward`: staff chose the guest's invite credit, which then pays after the vouchers, in the places they leave.
 */
export function useOrderVouchers(view: OrderView | null | undefined, useReward: boolean): OrderVouchers {
  const open = view?.order.state === "unpaid" && view.lines.length > 0;
  // With no rows yet, only to say what a named guest already holds.
  const answer = useQuery(api.pos.vouchers.onOrder, useForToday(open || (view?.order.state === "unpaid" && view.customer) ? { orderId: view.order._id } : "skip"));
  if (!view || (!open && !view.customer)) return NONE;
  if (!open) return { ...NONE, holds: answer?.holds };
  if (!answer) return { ...NONE, loading: Boolean(view.order.enteredVouchers?.length) };
  const entered = answer.vouchers.filter((voucher) => !voucher.problem);
  const rewards = answer.block ? [] : (answer.rewards ?? []).slice(0, Math.max(0, answer.max - entered.length));
  const parts = answer.block ? [] : voucherUse([...entered, ...(useReward ? rewards : [])], view.totals.due, eligibleGoodwill(view.lines));
  return {
    ...answer, parts, loading: false, shown: answer.vouchers.length > 0 || (answer.offered && view.totals.due > 0),
    reward: { available: sum(rewards), used: sum(parts.filter((part) => rewards.some((reward) => reward.voucherId === part.voucherId))), endsAt: rewards[0]?.expiresAt ?? null },
    total: sum(parts), goodwill: parts.reduce((total, part) => total + part.goodwill, 0),
  };
}

/** Why credit can't be used too: the bill already has its two vouchers. */
export function CreditOff() {
  return useCommerceCopy().t("vouchers.creditOff");
}

/**
 * Use a voucher: a code pays its part of the bill first, the rest by cash, card or transfer. On a bill that can't take
 * one the button is off, with the reason. Only the masked code shows here.
 */
export function UseVoucher({ view, vouchers, branchId, run, disabled, asked = 0 }: {
  view: OrderView; vouchers: OrderVouchers; branchId?: Id<"branches">; run: Run; disabled?: boolean;
  /** Counts up each time the line under the guest asks for the code field. */
  asked?: number;
}) {
  const copy = useCommerceCopy();
  const { t, money, date } = copy;
  const id = useId();
  const enter = withSwapOwner(useMutation(api.pos.vouchers.enterCode));
  const takeOff = withSwapOwner(useMutation(api.pos.vouchers.removeFromOrder));
  const [open, setOpen] = useState(false);
  const [heard, setHeard] = useState(asked);
  if (asked !== heard) {
    setHeard(asked);
    setOpen(true);
  }
  /** The voucher staff just entered: said once it shows, for a screen reader. */
  const [entered, setEntered] = useState<Id<"vouchers"> | null>(null);
  const home = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  // The field took the focus with it: back to the button that opened it.
  useEffect(() => {
    if (open || !cancelled.current) return;
    cancelled.current = false;
    (opener.current ?? home.current)?.focus();
  }, [open]);
  const { block, vouchers: rows, parts, total } = vouchers;
  const orderId = view.order._id;
  const news = rows.find((voucher) => voucher.voucherId === entered), pays = news && parts.find((part) => part.voucherId === entered);
  const said = news ? [t("vouchers.onOrder", { code: news.maskedCode }), pays ? `−${money(pays.paid + pays.goodwill)}` : null].filter(Boolean).join(" · ") : "";
  const more = rows.length < vouchers.max && total < view.totals.due;

  /** Sent after any edit still saving. A refusal or a failure shows under the field, not on the page. */
  async function use(code: string) {
    const result: { refusal?: CommerceRefusal; failure?: unknown } = {};
    await run(async () => {
      try {
        const answer = await enter({ orderId, code, ...(branchId ? { branchId } : {}) });
        if (answer.status === "refused") result.refusal = answer.refusal;
        else setEntered(answer.voucherId);
      } catch (failure) {
        result.failure = failure;
      }
    });
    if (result.failure) throw result.failure;
    if (!result.refusal) {
      // Not on "Take off": a scanner's extra Enter would take the voucher off again.
      home.current?.focus();
      setOpen(false);
    }
    return result.refusal ?? null;
  }

  return (
    <div ref={home} role="group" aria-label={t("vouchers.use")} tabIndex={-1} className="mb-2 grid gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="order-vouchers">
      <p role="status" className="sr-only">{said}</p>
      {rows.map((voucher) => {
        const part = parts.find((item) => item.voucherId === voucher.voucherId);
        const uses = part ? part.paid + part.goodwill : 0;
        const left = voucher.paid + voucher.goodwill - uses;
        const note = voucher.problem ? refusalText(voucher.problem, copy)
          : block ? null
          : !uses ? t("vouchers.notNeeded")
          : [left ? t("vouchers.staysOn", { amount: money(left) }) : t("vouchers.nothingLeft"), !left || voucher.expiresAt === null ? null : t("vouchers.validUntil", { date: date(lastUsableAt(voucher.expiresAt)) })].filter(Boolean).join(" · ");
        return (
          <div key={voucher.voucherId} data-testid="order-voucher" className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg border px-3 py-1.5", voucher.problem ? "border-amber-300/80 bg-amber-50 text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200" : "border-gold/40 bg-gold/5")}>
            <span className="min-w-0 flex-1 basis-40 text-sm font-medium [overflow-wrap:anywhere]">{t("vouchers.onOrder", { code: voucher.maskedCode })}</span>
            {uses ? <span className="font-sans text-sm font-medium tabular-nums">−{money(uses)}</span> : null}
            <Button type="button" size="sm" variant="ghost" className="-mr-2 h-9 px-2 text-xs" disabled={disabled} aria-label={`${t("vouchers.takeOff")}: ${t("vouchers.onOrder", { code: voucher.maskedCode })}`}
              onClick={() => { setEntered(null); home.current?.focus(); void run(() => takeOff({ orderId, voucherId: voucher.voucherId })); }}>{t("vouchers.takeOff")}</Button>
            {note ? <span className={cn("basis-full text-xs", !voucher.problem && "text-muted-foreground")}>{note}</span> : null}
          </div>
        );
      })}
      {open && !block ? (
        <VoucherCodeField submitLabel={t("vouchers.useCode")} autoFocus disabled={disabled} onCode={use} onCancel={() => { cancelled.current = true; setOpen(false); }} />
      ) : more || block ? (
        <>
          <button ref={opener} type="button" disabled={disabled || Boolean(block)} aria-describedby={block ? `${id}-why` : undefined} onClick={() => setOpen(true)}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-dashed border-border px-3 py-1.5 text-left text-sm font-medium text-muted-foreground transition hover:border-gold/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60">
            <Ticket aria-hidden className="size-4 shrink-0 text-gold-text" />
            <span className="min-w-0 flex-1">{t("vouchers.use")}</span>
            {block ? null : <ChevronRight aria-hidden className="size-4 shrink-0" />}
          </button>
          {block ? <p id={`${id}-why`} data-testid="voucher-blocked" className="-mt-1 text-xs text-muted-foreground">{t(block === "roomStay" ? "vouchers.unavailableRoomStay" : "vouchers.unavailableSellsVoucher")}</p> : null}
        </>
      ) : null}
    </div>
  );
}
