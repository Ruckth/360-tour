import { api } from "convex/_generated/api";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { resortMidnight } from "convex/shared/time";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { dueSoon, REFUNDS_TO_PAY_PATH } from "@/components/checkout/refunds-to-pay";
import { Skeleton } from "@/components/ui/skeleton";
import { staffCalendarHref } from "@/lib/staff-links";
import type { AppHref } from "@/platform/href";
import { firstPage } from "@/shared/convex/first-page";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { formatMoney } from "@/shared/format";
import { staffDateTime } from "@/shared/format/dates";
import { canOpenCustomers, canOpenResortDesk } from "../admin-access";
import { displayDate, stayRange } from "../admin-bookings-shared";
import { adminMarketingPath } from "../admin-routes";
import { coverWords, stillOpen } from "../cover/use-needs-cover";
import { chasePath } from "../customers/customer-chase";
import { sourceLabel } from "../labels";
import { couponsEndingText, referralsText } from "../share/marketing-words";
import { useStaffAccess } from "../staff-access";
import { AskedAbout, askedText } from "../site-guests/AskedAbout";
import { ClashRow, LeftRow, leftGroups, News } from "../TodaySiteCalendars";
import { jobsOf, StockJobText } from "../TodayStockLine";
import type { todayGroups } from "../TodayStrip";
import { useStockBranch } from "../use-stock-branch";
import { useSafeQueueCounts } from "../waiting-chats";
import { waitedWords, waitsLong } from "../waiting-transfers";
import { useAskAgain, useRead, type Read } from "./use-read";

const CloseVisits = lazy(() => import("./CloseVisits").then((module) => ({ default: module.CloseVisits })));

/** One thing that waits. `at`: when it was due, the oldest first; null: no date, so last. `urgent`: before all others, and never folded away. */
export type Job = {
  key: string;
  at: number | null;
  text: ReactNode;
  note?: ReactNode;
  urgent?: boolean;
} & ({ href: AppHref; detail?: never } | { href?: never; detail: () => ReactNode });

export type Waiting = {
  jobs: Job[];
  failed: { what: string; again: () => void }[];
  pending: boolean;
  /** Anything at all could wait for this person. */
  watched: boolean;
  /** What the last closing of visits left out. */
  notice: string;
};

type Groups = ReturnType<typeof todayGroups> | null;
/** After every date. */
const NO_DATE = Number.MAX_SAFE_INTEGER;

/**
 * Everything that waits for this person, from the reads of the pages it belongs to, all asked side by side. Each
 * source is asked only for somebody who may open the page its lines lead to; a failed one says so by itself.
 */
export function useWaiting(today: string, now: number, groups: Groups, stays: Pick<Read<unknown>, "failed" | "pending" | "again">): Waiting {
  const access = useStaffAccess();
  const hotel = canOpenResortDesk(access, "bookings");
  const chats = canOpenResortDesk(access, "chats");
  const { services: spa, checkout, marketing } = access.capabilities;
  const customers = canOpenCustomers(access);
  const reach = useForReach({});
  const { branch } = useStockBranch();
  const holdsStockRole = Boolean(branch && access.stockBranchIds?.includes(branch.id));

  const transfers = useRead(api.bookings.transferChecks.waiting, checkout ? {} : "skip");
  const refunds = useRead(api.pos.commands.returnItems.toPay, checkout ? {} : "skip");
  const chase = useRead(api.pos.customerFollowUps.chaseDueCount, customers ? { today } : "skip");
  const problems = useRead(api.notifications.admin.problems, hotel ? reach : "skip");
  const emails = useRead(api.bookings.guestEmailDelivery.failed, hotel ? reach : "skip");
  const stripe = useRead(api.bookings.payments.stripe.hostedPaymentIssues, hotel ? {} : "skip");
  const stayCaptures = useRead(api.bookings.payments.stripe.pendingCaptureReviews, hotel ? firstPage({}, 25) : "skip");
  const spaCaptures = useRead(api.services.payments.stripe.pendingCaptureReviews, spa ? firstPage({}, 25) : "skip");
  const sites = useRead(api.bookings.calendar.siteStays.today, hotel ? { seenOn: today } : "skip");
  const stock = useRead(api.commerce.stockToday.summary, branch ? { branchId: branch.id, today } : "skip");
  // Not kept: every sale changes it. Without a role at the branch the answer is always nothing, so it isn't asked.
  const [lowSkipped, askLow] = useAskAgain();
  const low = useQueryStatus(api.commerce.stockToday.lowStock, branch && holdsStockRole && !lowSkipped ? { branchId: branch.id } : "skip");
  const lowRead = { failed: low.status === "error", pending: holdsStockRole && low.status === "pending", again: askLow };
  const share = useRead(api.marketing.touchpoints.todayLine, marketing ? { today } : "skip");
  const unclosed = useRead(api.services.admin.unclosedVisits, spa ? { today } : "skip");
  // Asked after the spa's own line, so the page never waits for it; also when that one can't be read.
  const away = useRead(api.services.cover.needsCover, spa && (unclosed.data || unclosed.failed) ? { today } : "skip");
  const [chatsAsked, setChatsAsked] = useState(0);
  const queue = useSafeQueueCounts(chats, chatsAsked);
  const [notice, setNotice] = useState("");

  const jobs: Job[] = [];
  const start = resortMidnight(today);

  for (const row of transfers.data?.rows ?? []) {
    jobs.push({
      key: `transfer-${row.checkId}`, at: row.submittedAt, urgent: waitsLong(row.submittedAt, now),
      text: <>Check the bank: {formatMoney(row.amountMinor)} from {row.guestName}{row.villa ? `, ${row.villa}` : ""}</>,
      note: waitedWords(row.submittedAt, now), href: `/admin/transfers?check=${encodeURIComponent(row.checkId)}` as AppHref,
    });
  }
  const moreTransfers = transfers.data ? transfers.data.count - transfers.data.rows.length : 0;
  if (moreTransfers > 0) {
    jobs.push({ key: "transfers-more", at: transfers.data!.rows.at(-1)?.submittedAt ?? start, text: `${moreTransfers}${transfers.data!.more ? "+" : ""} more transfers to check`, href: "/admin/transfers" });
  }
  for (const stay of groups?.notArrived ?? []) {
    jobs.push({ key: `arrive-${stay._id}`, at: resortMidnight(stay.checkIn), urgent: true, text: <>Did not arrive: {stay.guestName}</>, note: `Booked from ${displayDate(stay.checkIn)}`, href: "/admin/hotel?today=notArrived" });
  }
  for (const row of dueSoon(refunds.data?.rows ?? [], now)) {
    jobs.push({
      key: `refund-${row.returnId}`, at: row.dueAt, urgent: row.dueAt <= now,
      text: <>Refund to pay: {formatMoney(row.amount)} · {row.title}</>, note: row.dueAt <= now ? "Late" : `By ${staffDateTime(row.dueAt)}`, href: REFUNDS_TO_PAY_PATH,
    });
  }
  if (chase.data?.count) {
    jobs.push({ key: "chase", at: start, text: `To chase: ${chase.data.more ? "99+" : chase.data.count} due now`, href: chasePath("dueNow") });
  }

  // As on Hotel: a message no app got through, one nobody can tell about, and an email not already among them.
  const unsure = problems.data?.unsure ?? [];
  const contacts = [...(problems.data?.failed ?? []), ...(problems.data?.stuck ?? [])];
  const messageHref = (id: string) => `/admin/hotel?message=${encodeURIComponent(id)}` as AppHref;
  for (const [rows, words] of [[contacts, "Message did not arrive:"], [unsure, "Did the message arrive?"]] as const) {
    for (const row of rows) {
      jobs.push({ key: `message-${row.id}`, at: row.contactAt ?? start, text: <>{words} {row.guestName}</>, note: MESSAGE_NAMES[row.message], href: messageHref(row.id) });
    }
  }
  for (const email of emails.data ?? []) {
    const listed = [...contacts, ...unsure].some((row) => email.kind === "notification" && email.message === row.message
      && email.sourceId === ("appointmentId" in row && row.appointmentId ? row.appointmentId : row.bookingId));
    if (!listed) jobs.push({ key: `email-${email.id}`, at: email.endedAt, text: <>Email did not go out: {email.guestName ?? "a guest"}</>, href: messageHref(email.id) });
  }

  const stripeHref = (id: string) => `/admin/hotel?stripe=${encodeURIComponent(id)}` as AppHref;
  const overdue = (stripe.data?.waiting ?? []).filter((row) => row.nextCheckAt !== null && row.nextCheckAt <= now);
  for (const row of [...(stripe.data?.review ?? []), ...overdue]) {
    jobs.push({
      key: `stripe-${row.id}`, at: row.receivedAt,
      text: <>Stripe needs a look{row.amountMinor === null ? "" : `: ${formatMoney(row.amountMinor, row.currency ?? "THB")}`}</>,
      note: "Stay payment", href: stripeHref(row.id),
    });
  }
  for (const review of stayCaptures.data?.page ?? []) {
    jobs.push({ key: `capture-${review._id}`, at: review._creationTime, text: `Stripe payment to reconcile: ${formatMoney(review.amount, review.currency.toUpperCase())}`, note: "Stay", href: stripeHref(review._id) });
  }
  for (const review of spaCaptures.data?.page ?? []) {
    jobs.push({ key: `spa-capture-${review._id}`, at: review._creationTime, text: `Stripe payment to reconcile: ${formatMoney(review.amount, review.currency.toUpperCase())}`, note: "Spa", href: `/admin/staff/calendar?stripe=${encodeURIComponent(review._id)}` as AppHref });
  }

  for (const clash of sites.data?.clashes ?? []) {
    jobs.push({
      key: `clash-${clash.id}`, at: resortMidnight(clash.start), urgent: true,
      text: `${clash.villa}: two stays on the same nights`, note: stayRange(clash), detail: () => <ul><ClashRow clash={clash} /></ul>,
    });
  }
  for (const asked of sites.data?.asked ?? []) {
    jobs.push({ key: `asked-${asked.bookingId}`, at: resortMidnight(asked.start), urgent: true, text: askedText(asked), note: `${asked.villa}, ${stayRange(asked)}`, detail: () => <AskedAbout asked={asked} /> });
  }
  for (const [key, stays] of leftGroups(sites.data?.left ?? [])) {
    jobs.push({
      // The guest may be in the villa now, and only tonight is still closed.
      key: `left-${key}`, at: resortMidnight(stays[0].start), urgent: stays[0].keeps === "tonight",
      text: `${stays[0].villa}: ${sourceLabel(stays[0].site)} dropped ${stays.length > 1 ? `${stays.length} stays` : "a stay"}`, detail: () => <ul><LeftRow stays={stays} /></ul>,
    });
  }
  for (const source of sites.data?.silent ?? []) {
    jobs.push({
      key: `silent-${source.id}`, at: source.since ?? start, text: `${source.villa}: we can’t read ${sourceLabel(source.site)}`,
      note: "New bookings there don’t close here", href: `/admin/hotel?panel=ota-calendars&villa=${encodeURIComponent(source.propertyId)}` as AppHref,
    });
  }
  const news = sites.data?.news ?? [];
  if (news.length) {
    jobs.push({ key: "news", at: null, text: `${news.length} ${news.length === 1 ? "change" : "changes"} on other booking sites`, detail: () => <News news={news} /> });
  }

  const cover = stillOpen(away.data?.rows ?? [], now);
  if (cover.first) {
    jobs.push({
      key: "cover", at: cover.rows[0].start, urgent: cover.first === today, text: coverWords(cover.count, away.data!.more),
      note: cover.first === today ? "Therapist is off" : `Therapist is off, from ${displayDate(cover.first)}`, href: staffCalendarHref({ date: cover.first, cover: "all" }),
    });
  }
  const unclosedCount = unclosed.data?.count ?? 0;
  if (unclosedCount) {
    jobs.push({
      key: "unclosed", at: unclosed.data!.since,
      text: `${unclosedCount}${unclosed.data!.more ? "+" : ""} ${unclosedCount === 1 ? "visit" : "visits"} not closed`,
      detail: () => <Suspense fallback={<Skeleton className="h-11 w-full" />}><CloseVisits today={today} onSkipped={setNotice} /></Suspense>,
    });
  }
  if (queue && queue.waiting > 0) {
    jobs.push({ key: "chats", at: start, text: `${queue.waiting > 99 ? "99+" : queue.waiting} ${queue.waiting === 1 ? "chat needs" : "chats need"} you`, href: "/admin/chats" });
  }
  if (stock.data) {
    for (const job of jobsOf(stock.data, low.data)) jobs.push({ key: `stock-${job.key}`, at: null, text: <StockJobText job={job} />, href: job.href });
  }
  if (share.data?.referralsToDecide) {
    jobs.push({ key: "referrals", at: null, text: referralsText(share.data.referralsToDecide, share.data.referralsCapped), href: `${adminMarketingPath("affiliates")}?tab=review` as AppHref });
  }
  if (share.data?.couponsEnding) {
    jobs.push({ key: "coupons", at: null, text: couponsEndingText(share.data.couponsEnding, share.data.couponsCapped), href: adminMarketingPath("coupons") });
  }

  const sources: [string, Pick<Read<unknown>, "failed" | "pending" | "again">[]][] = [
    ["who did not arrive", [stays]],
    ["transfers", [transfers]], ["refunds", [refunds]], ["customers to chase", [chase]], ["messages", [problems, emails]],
    ["Stripe payments", [stripe, stayCaptures, spaCaptures]], ["other booking sites", [sites]], ["stock", [stock, lowRead]], ["marketing", [share]], ["visits not closed", [unclosed]], ["who needs cover", [away]],
  ];
  const failed: Waiting["failed"] = sources.flatMap(([what, reads]) => reads.some((read) => read.failed)
    ? [{ what, again: () => reads.forEach((read) => { if (read.failed) read.again(); }) }] : []);
  if (queue === null) failed.push({ what: "chats", again: () => setChatsAsked((asked) => asked + 1) });

  return {
    // The same moment keeps the order above: transfers before what has no time of its own.
    jobs: jobs.sort((a, b) => Number(b.urgent ?? false) - Number(a.urgent ?? false) || (a.at ?? NO_DATE) - (b.at ?? NO_DATE)),
    failed,
    pending: sources.some(([, reads]) => reads.some((read) => read.pending)) || (chats && queue === undefined),
    watched: hotel || chats || spa || checkout || marketing || customers || Boolean(branch),
    notice,
  };
}
