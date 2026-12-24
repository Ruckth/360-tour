import { api } from "convex/_generated/api";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { Megaphone } from "lucide-react";
import Link from "@/platform/link";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { adminMarketingPath } from "@/components/admin/admin-routes";
import { EASE_OUT } from "@/components/ui/expandable";
import { MotionFeatures, useMotionReady } from "@/components/ui/lazy-motion";

const linkClass = "inline-flex min-h-11 items-center font-semibold underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm";

/** "2 referrals to decide", "99+ referrals to decide". */
export function referralsText(count: number, capped = false) {
  return `${count}${capped ? "+" : ""} ${count === 1 && !capped ? "referral" : "referrals"} to decide`;
}

/**
 * "1 coupon ends within 2 days", "3 coupons end within 2 days"; "3+ coupons end…" when only the
 * newest active coupons were read.
 */
export const couponsEndingText = (count: number, capped = false) =>
  `${count}${capped ? "+" : ""} ${count === 1 && !capped ? "coupon ends" : "coupons end"} within 2 days`;

/** A count that slides its new value in when it changes (instantly with reduced motion). */
function Counted({ value, children }: { value: number; children: string }) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  return (
    <span className="inline-grid overflow-hidden">
      <AnimatePresence initial={false} mode="popLayout">
        <m.span
          key={value}
          className="[grid-area:1/1]"
          initial={ready && !reduce ? { opacity: 0, y: "60%" } : false}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: "-60%", transition: { duration: 0.15 } }}
          transition={reduce ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }}
        >
          {children}
        </m.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * Today's one marketing line (render it only for people with Marketing access): referrals waiting for a decision
 * (Affiliates › Review) and coupons that stop taking bookings within two days (Coupons). Hidden while
 * loading and when both are zero.
 */
export function TodayMarketingLine({ today }: { today: string }) {
  const line = useKeptQuery(api.marketing.touchpoints.todayLine, { today });
  if (!line || (line.referralsToDecide === 0 && line.couponsEnding === 0)) return null;
  return (
    <MotionFeatures>
      <p data-testid="today-marketing" className="flex min-w-0 flex-wrap items-center gap-x-2 rounded-xl border border-border bg-card px-3 text-sm text-muted-foreground sm:px-4">
        <Megaphone aria-hidden className="size-4 shrink-0" />
        <span className="sr-only">Marketing:</span>
        {line.referralsToDecide > 0 ? (
          <Link href={`${adminMarketingPath("affiliates")}?tab=review`} className={linkClass}>
            <Counted value={line.referralsToDecide}>{referralsText(line.referralsToDecide, line.referralsCapped)}</Counted>
          </Link>
        ) : null}
        {line.referralsToDecide > 0 && line.couponsEnding > 0 ? <span aria-hidden>·</span> : null}
        {line.couponsEnding > 0 ? (
          <Link href={adminMarketingPath("coupons")} className={linkClass}>
            <Counted value={line.couponsEnding}>{couponsEndingText(line.couponsEnding, line.couponsCapped)}</Counted>
          </Link>
        ) : null}
      </p>
    </MotionFeatures>
  );
}
