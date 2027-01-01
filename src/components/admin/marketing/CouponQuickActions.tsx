import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Archive, CalendarPlus, CalendarX2, ChevronDown, Copy, CopyPlus, Link2, MoreHorizontal, Pause, Play, QrCode, type LucideIcon } from "lucide-react";
import { useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { EASE_OUT } from "@/components/ui/expandable";
import { MotionFeatures, useMotionReady } from "@/components/ui/lazy-motion";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { formatDate } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { useConfirm } from "../ConfirmDialog";
import type { RowAction } from "./MarketingBits";
import type { CouponQuick } from "./coupon-quick-actions";
import type { CouponRow } from "./types";

// The coupon's quick changes from its list row and its page header: Pause / Resume and Extend undo
// from the toast without a confirm; End today and Archive ask first.

type SetCouponStatus = typeof api.marketing.commands.setCouponStatus.setCouponStatus;
type ChangeCouponEnd = typeof api.marketing.commands.changeCouponEnd.changeCouponEnd;

export type CouponQuickApi = {
  setCouponStatus: (args: FunctionArgs<SetCouponStatus>) => Promise<FunctionReturnType<SetCouponStatus>>;
  /** Absent: Extend and End today aren't offered. */
  changeCouponEnd?: (args: FunctionArgs<ChangeCouponEnd>) => Promise<FunctionReturnType<ChangeCouponEnd>>;
};

type Coupon = Pick<CouponRow, "_id" | "code" | "currentVersion"> & { rules?: Pick<CouponRow["rules"], "stayTo"> };

/** A menu item, with an optional short reason under a disabled one ("Stay dates ended"). */
export type CouponAction = RowAction & { hint?: string };

const undo = (failed: string, work: () => Promise<unknown>) => ({
  label: "Undo",
  run: async () => {
    try {
      await work();
    } catch (error) {
      throw new Error(errorText(error, failed));
    }
  },
});

const closes = (bookTo?: string) => (bookTo ? `now closes ${formatDate(bookTo)}` : "has no close date");
/** Extending books more days, not more nights: say so when the stay window still ends first. */
const extended = (coupon: Coupon, bookTo?: string) =>
  bookTo && coupon.rules?.stayTo ? `${coupon.code}: Book until ${formatDate(bookTo)} · stays still end ${formatDate(coupon.rules.stayTo)}` : `${coupon.code} ${closes(bookTo)}`;

/** The quick changes, the toast they report in (render `<Toast {...quick.toast} />`) and the coupon being changed. */
export function useCouponQuickActions(api: CouponQuickApi) {
  const toast = useToast();
  const confirm = useConfirm();
  const [pending, setPending] = useState<Id<"coupons"> | null>(null);
  const busy = useRef(false);

  async function run(coupon: Coupon, work: () => Promise<void>, failed: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(coupon._id);
    try {
      await work();
    } catch (error) {
      toast.fail(errorText(error, failed));
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  const status = (coupon: Coupon, to: "active" | "paused") =>
    run(coupon, async () => {
      const from = to === "paused" ? "active" : "paused";
      await api.setCouponStatus({ couponId: coupon._id, status: to, expectedStatus: from });
      toast.show(
        `${coupon.code} ${to === "paused" ? "paused" : "resumed"}`,
        undo(`Couldn’t ${to === "paused" ? "resume" : "pause"} ${coupon.code}.`, () => api.setCouponStatus({ couponId: coupon._id, status: from, expectedStatus: to })),
      );
    }, `Couldn’t ${to === "paused" ? "pause" : "resume"} the coupon.`);

  async function end(coupon: Coupon, change: FunctionArgs<ChangeCouponEnd>["change"], done: (bookTo?: string) => string) {
    const changeEnd = api.changeCouponEnd;
    if (!changeEnd) return;
    await run(coupon, async () => {
      const result = await changeEnd({ couponId: coupon._id, change, expectedVersion: coupon.currentVersion });
      toast.show(
        done(result.bookTo),
        undo(`Couldn’t undo the change to ${coupon.code}.`, () =>
          changeEnd({ couponId: coupon._id, change: { kind: "restore", bookTo: result.previousBookTo }, expectedVersion: result.version })),
      );
    }, "Couldn’t change the coupon’s dates.");
  }

  return {
    toast,
    pending,
    pause: (coupon: Coupon) => status(coupon, "paused"),
    resume: (coupon: Coupon) => status(coupon, "active"),
    extend: (coupon: Coupon, days: 7 | 30) => end(coupon, { kind: "extend", days }, (bookTo) => extended(coupon, bookTo)),
    async endToday(coupon: Coupon) {
      const ok = await confirm({
        title: `End ${coupon.code} today?`,
        description: "Guests can use it until midnight tonight. Links that suggest it keep working, without the offer.",
        confirmLabel: "End today",
        destructive: true,
      });
      if (ok) await end(coupon, { kind: "end_today" }, () => `${coupon.code} closes tonight`);
    },
    async archive(coupon: Coupon) {
      const ok = await confirm({
        title: `Archive ${coupon.code}?`,
        description: "It can’t be used or edited again. Its versions and history stay.",
        confirmLabel: "Archive coupon",
        destructive: true,
      });
      if (ok) await run(coupon, async () => {
        await api.setCouponStatus({ couponId: coupon._id, status: "archived" });
        toast.show(`${coupon.code} archived`);
      }, "Couldn’t archive the coupon.");
    },
    async copy(text: string, what: string) {
      try {
        await navigator.clipboard.writeText(text);
        toast.show(`Copied ${what}`);
      } catch {
        toast.fail(`Couldn’t copy. Select ${what} and copy it by hand.`);
      }
    },
  };
}

export type CouponQuickActions = ReturnType<typeof useCouponQuickActions>;

/**
 * The menu items for a coupon, in the order staff reach for them. `only` keeps some of them (the
 * page header shows the others as buttons).
 */
export function couponMenu(
  coupon: Coupon,
  quick: CouponQuick,
  actions: CouponQuickActions,
  extra: { shareUrl?: string; shareLabel?: string; onQr?: () => void; onDuplicate?: () => void; extendable: boolean },
  only?: readonly ("copyLink" | "qr" | "copyCode" | "status" | "extend" | "endToday" | "duplicate" | "archive")[],
): CouponAction[] {
  const busy = actions.pending === coupon._id;
  const want = (key: NonNullable<typeof only>[number]) => !only || only.includes(key);
  const stayEnded = quick.stayEnded ? { disabled: true, hint: "Stay dates ended" } : {};
  const list: (CouponAction | false)[] = [
    want("copyLink") && quick.liveLink && extra.shareUrl ? { label: "Copy link", icon: Link2, onSelect: () => void actions.copy(extra.shareUrl!, extra.shareLabel ?? "the link") } : false,
    want("qr") && quick.qr && extra.onQr ? { label: "QR card", icon: QrCode, onSelect: extra.onQr } : false,
    want("copyCode") ? { label: "Copy code", icon: Copy, onSelect: () => void actions.copy(coupon.code, coupon.code) } : false,
    want("status") && quick.pause ? { label: "Pause", icon: Pause, onSelect: () => void actions.pause(coupon), disabled: busy } : false,
    want("status") && quick.resume ? { label: "Resume", icon: Play, onSelect: () => void actions.resume(coupon), disabled: busy } : false,
    want("extend") && quick.extend && extra.extendable ? { label: "Extend 7 days", icon: CalendarPlus, onSelect: () => void actions.extend(coupon, 7), disabled: busy, ...stayEnded } : false,
    want("extend") && quick.extend && extra.extendable ? { label: "Extend 30 days", icon: CalendarPlus, onSelect: () => void actions.extend(coupon, 30), disabled: busy, ...stayEnded } : false,
    want("endToday") && quick.endToday && extra.extendable ? { label: "End today", icon: CalendarX2, onSelect: () => void actions.endToday(coupon), destructive: true, disabled: busy } : false,
    want("duplicate") && quick.duplicate && extra.onDuplicate ? { label: "Duplicate", icon: CopyPlus, onSelect: extra.onDuplicate } : false,
    want("archive") && quick.archive ? { label: "Archive", icon: Archive, onSelect: () => void actions.archive(coupon), destructive: true, disabled: busy } : false,
  ];
  return list.filter((item): item is CouponAction => item !== false);
}

/**
 * A coupon's menu: a labelled button (Extend ▾), or with `iconOnly` the row's ⋯ (same look as
 * MarketingBits' RowMenu). Items can carry a short reason under them when they're off.
 */
export function MenuButton({ label, icon: Icon, actions, className, iconOnly = false }: { label: string; icon?: LucideIcon; actions: CouponAction[]; className?: string; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {iconOnly ? (
          <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} className={cn("text-muted-foreground hover:text-foreground", className)}>
            <MoreHorizontal aria-hidden className="size-4" />
          </Button>
        ) : (
          <Button type="button" size="sm" variant="ghost" className={cn("hover:bg-muted", className)}>
            {Icon ? <Icon aria-hidden className="size-4" /> : null}
            {label}
            <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align={iconOnly ? "end" : "start"} className="w-52 p-1">
        <ul className="grid">
          {actions.map(({ label: text, icon: ItemIcon, onSelect, destructive, disabled, hint }) => (
            <li key={text}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onSelect();
                }}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9",
                  destructive ? "text-destructive" : "text-foreground",
                )}
              >
                <ItemIcon aria-hidden className={cn("size-4 shrink-0", destructive ? "text-destructive" : "text-muted-foreground")} />
                <span className="grid min-w-0">
                  {text}
                  {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Shows its children, and when `swapKey` changes after the first render the new value fades and
 * scales in (a badge or figure that just changed). `appear` also fades in the first paint (a hint
 * that just showed up). Instant with reduced motion.
 */
export function SwapIn({ swapKey, children, className, appear = false }: { swapKey: string; children: ReactNode; className?: string; appear?: boolean }) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  // Remembered from the previous render: only a change animates, never the first paint.
  const [shown, setShown] = useState(swapKey);
  const [changed, setChanged] = useState(appear);
  if (shown !== swapKey) {
    setShown(swapKey);
    setChanged(true);
  }
  const animate = changed && ready && !reduce;
  return (
    <MotionFeatures>
      <m.span
        key={swapKey}
        className={cn("inline-flex", className)}
        initial={animate ? { opacity: 0, scale: 0.9 } : false}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.18, ease: EASE_OUT }}
      >
        {children}
      </m.span>
    </MotionFeatures>
  );
}
