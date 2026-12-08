"use client";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { calculateStayRange } from "convex/shared/stayRange";
import { api } from 'convex/_generated/api';

import dynamic from "@/platform/dynamic";
import { useRouter } from "@/platform/navigation";
import { ArrowLeft, CreditCard } from "lucide-react";
import { useLocale, useTranslations } from "@/platform/intl";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { BookingPriceSummary, PriceLines } from "@/components/booking/BookingPriceSummary";
import { CouponField, type CouponNotice, type CouponSource } from "@/components/booking/CouponField";
import { useCouponCopy } from "@/components/booking/coupon-copy";
import { useCouponPreview } from "@/components/booking/useCouponPreview";
import {
  DateStatus,
  GuestDetailsPanel,
  GuestCountsPanel,
  ReviewPanel,
} from "@/components/booking/BookingPanels";
import { BookingStepNav } from "@/components/booking/BookingStepNav";
import { BookingTermsAgreement } from "@/components/booking/BookingTermsAgreement";
import { RememberMeChoice, useRememberMe } from "@/components/booking/RememberMeChoice";
import { VillaSelector } from "@/components/booking/VillaSelector";
import { AnalyticsConsentChoice } from "@/components/global/AnalyticsConsent";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  bookingSteps,
  getHighestAllowedStepIndex,
  initialGuestCounts,
  isValidGuestInfo,
  stayRefusal,
  type BookingProperty,
  type BookingStep,
} from "@/lib/booking/booking";
import { emptyGuestPhone, guestPhoneE164, type GuestPhoneDraft } from "@/lib/booking/guest-phone";
import { useGuestFacts } from "@/lib/booking/use-guest-facts";
import { addDaysIso, dateToIso, isDateInIsoList, nightsBetweenIso, rangeIntersectsDates } from '@/lib/booking/dates';
import { isCalendarDate, MAX_STAY_NIGHTS } from 'convex/shared/dates';
import { BOOKING_RULE_DEFAULTS, type BookingRules } from 'convex/shared/siteSettings';
import { resortTodayIso as todayIsoResort } from 'convex/shared/time';
import { calendarMonths, monthOf, stayMonths } from "convex/shared/calendar";
import {
  couponCodeToSend,
  couponFromParam,
  couponPhase,
  couponCoversWholeStay,
  couponUnavailableError,
  stayPrice,
  summaryNote,
} from "@/lib/booking/coupon";
import { normalizeCouponCode } from "convex/shared/offers";
import { useStayBlockedDates, useVillaBlockedMonths } from "@/lib/booking/use-blocked-dates";
import { randomSecret } from "convex/shared/displayTokens";
import { calculateDirectQuote } from "convex/shared/pricing";
import {
  localizePropertyLike,
} from "@/lib/i18n/public-content";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";

import { useConvex, useQuery } from 'convex/react';
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from 'convex/server';
import { localizeHref } from "@/i18n/routing";
import { arrivalCoupon, captureForBooking } from "@/lib/marketing/capture";
import { finishGuestPerformanceClock, startGuestPerformanceClock } from "@/lib/marketing/analytics";

const BookingDatePicker = dynamic(
  () => import("@/components/booking/LazyBookingRangePicker"),
  {
    ssr: false,
    loading: () => <BookingDatePickerSkeleton />,
  },
);

function BookingDatePickerSkeleton() {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        <div className="h-12 animate-pulse rounded-lg bg-muted" />
        <div className="h-12 animate-pulse rounded-lg bg-muted" />
      </div>
      <div className="h-4 w-48 animate-pulse rounded bg-muted" />
    </div>
  );
}

/**
 * Keeps keyboard focus clear of the sticky action bar. Browsers treat a control under a sticky bar
 * as already in view, so a focused control the bar covers is scrolled up above it.
 */
function useFocusClearOfStickyBar(root: RefObject<HTMLElement | null>, bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    function reveal(event: FocusEvent) {
      const target = event.target;
      // Only the funnel's own controls; anything else on the page keeps the browser's behaviour.
      if (!(target instanceof HTMLElement) || !root.current?.contains(target)) return;
      // After the browser's own focus scroll, lift a control the bar still covers above it.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = bar.current;
        if (!element || element.contains(target) || document.activeElement !== target) return;
        const barRect = element.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        const besideBar = rect.right <= barRect.left || rect.left >= barRect.right;
        if (besideBar) return;
        const underBar = rect.top < barRect.bottom && rect.bottom > barRect.top;
        const belowStuckBar = rect.top >= window.innerHeight && barRect.bottom >= window.innerHeight - 1;
        if (underBar || belowStuckBar) window.scrollBy({ top: rect.bottom - barRect.top + 8, behavior: "instant" });
      });
    }
    document.addEventListener("focusin", reveal);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", reveal);
    };
  }, [root, bar]);
}

/** A message written for guests (already localized), safe to show as is. */
class GuestFacingError extends Error {}

/** How long a completed booking waits for the pay page before offering its link directly. */
const PAY_LINK_DELAY_MS = 2500;

type FunnelProps = {
  initialCheckIn?: string; initialCheckOut?: string; initialNights?: string;
  initialGuests?: string; initialAdults?: string; initialChildren?: string;
  initialProperty?: string; initialCoupon?: string;
};
type BookingMetric = "booking_villa_selected" | "booking_dates_ready";

type GuestRetry = { credential: string; quoted: number; startedAt: number };

function retryFromHistory(): GuestRetry | null {
  const value = window.history.state?.guestBookingRetry;
  return value && typeof value.credential === "string" && /^[a-zA-Z0-9_-]{43}$/.test(value.credential)
    && Number.isSafeInteger(value.quoted) && Date.now() < value.startedAt + 86_400_000 ? value : null;
}

function rememberRetry(value: GuestRetry | null) {
  // This history entry survives reload and Back, without attaching the capability to any URL or a new visit.
  window.history.replaceState({ ...window.history.state, guestBookingRetry: value }, "");
}

function beginGuestRetry(quoted: number) {
  const previous = retryFromHistory();
  if (previous) return previous;
  const retry = { credential: randomSecret(), startedAt: Date.now(), quoted };
  rememberRetry(retry);
  return retry;
}

function forgetRetry(retry: GuestRetry) {
  if (retryFromHistory()?.credential === retry.credential) rememberRetry(null);
}

async function restorePaymentLink(convex: ReturnType<typeof useConvex>, locale: string, retry = retryFromHistory()) {
  if (!retry) return null;
  const result = await convex.mutation(api.bookings.bookings.resumeGuestBooking, { credential: retry.credential });
  if (result === "closed") {
    forgetRetry(retry);
    return "closed" as const;
  }
  return result ? { href: paymentHref(result, result.quotedTotal ?? retry.quoted, locale) } : null;
}

function paymentHref(result: { bookingId: string; accessToken: string }, quote: number, locale: string) {
  const search = new URLSearchParams({ bookingId: result.bookingId, token: result.accessToken, quoted: String(quote) });
  return localizeHref(`/booking/pay?${search}`, locale);
}

export function BookingFunnel(props: FunnelProps) {
  const firstVisit = useRef<ReturnType<typeof startGuestPerformanceClock>>(null);
  const reported = useRef(new Set<BookingMetric>());
  useEffect(() => { firstVisit.current = startGuestPerformanceClock(); }, []);
  const record = useCallback((metric: BookingMetric) => {
    if (reported.current.has(metric)) return;
    reported.current.add(metric);
    finishGuestPerformanceClock(firstVisit.current, { metric });
  }, []);
  const initialProperty = props.initialProperty;
  const rows = useQuery(api.catalog.properties.list, initialProperty ? { includeSlug: initialProperty } : {});
  const t = useTranslations("Booking");
  // The pay page of a booking already written. It lives here, above the catalog guard, so no catalog
  // change (even an empty one) can discard it; it is offered directly if navigation does not arrive.
  const [savedHref, setSavedHref] = useState<string | null>(null);
  const [savedShown, setSavedShown] = useState(false);
  useEffect(() => {
    if (!savedHref) return;
    const timer = setTimeout(() => setSavedShown(true), PAY_LINK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [savedHref]);
  const convex = useConvex();
  const [bookingRules, setBookingRules] = useState<BookingRules>();
  useEffect(() => {
    let active = true;
    void convex.query(api.settings.settings.publicProfile, {}).then(profile => {
      if (active) setBookingRules(profile.bookingRules);
    }).catch(() => {
      // The server still enforces the resort rules when its public profile is unavailable.
      if (active) setBookingRules(BOOKING_RULE_DEFAULTS);
    });
    return () => { active = false; };
  }, [convex]);
  const locale = useLocale();
  const [restoreRun, setRestoreRun] = useState(0);
  const [restoring, setRestoring] = useState<"checking" | "ready" | "failed" | "closed">("checking");
  const [preserveDraft, setPreserveDraft] = useState(false);
  useEffect(() => {
    let active = true;
    void restorePaymentLink(convex, locale).then(result => {
      if (!active) return;
      if (result && result !== "closed") {
        setSavedHref(result.href);
        setSavedShown(true);
      }
      setRestoring(result === "closed" ? "closed" : "ready");
    }).catch(() => { if (active) setRestoring("failed"); });
    return () => { active = false; };
  }, [convex, locale, restoreRun]);
  if (savedHref && savedShown) return <SavedBooking href={savedHref} />;
  const recoveryNotice = restoring === "failed" ? <div className="mx-auto grid max-w-xl gap-3 p-6">
    <p role="alert">{t("unableToVerify")}</p>
    <Button onClick={() => { setRestoring("checking"); setRestoreRun(n => n + 1); }}>{t("checkAgain")}</Button>
  </div> : restoring === "closed" ? <p role="status" className="mx-auto max-w-xl p-6">{t("payClosed")}</p> : null;
  if (!preserveDraft && restoring === "failed") return recoveryNotice;
  if (!preserveDraft && restoring === "checking") return <p role="status">{t("loadingInventory")}</p>;
  return <>
    {recoveryNotice}
    {!rows?.length || !bookingRules ? <div className="mx-auto max-w-6xl px-4 pb-12 pt-20 md:px-6 md:py-24">
      <p role={rows?.length === 0 ? "alert" : "status"}>{t(rows?.length === 0 ? "liveBookingUnavailable" : "loadingInventory")}</p>
      <AnalyticsConsentChoice inline className="mt-4 max-w-lg" />
    </div> : <LiveBookingFunnel key={initialProperty} {...props} rows={rows} bookingRules={bookingRules} record={record} savedHref={savedHref}
      onRecoveryState={state => { setPreserveDraft(true); setRestoring(state); }}
      onSaved={(href, recovered) => { setSavedHref(href); if (recovered) setSavedShown(true); }} />}
  </>;
}

/** The booking is written but its pay page never arrived: only the saved booking and its pay link remain. */
function SavedBooking({ href }: { href: string }) {
  const t = useTranslations("Booking");
  return (
    <div className="mx-auto max-w-6xl px-4 pb-12 pt-20 md:px-6 md:py-24">
      <div className="mb-4 md:mb-8">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">{t("directBooking")}</p>
        <h1 className="mt-2 font-serif text-4xl font-semibold text-foreground md:mt-3">{t("reserveTitle")}</h1>
      </div>
      <Card data-testid="booking-saved" className="max-w-xl space-y-4 p-5 md:p-7">
        <p role="status" data-testid="booking-pay-link-status" className="text-base text-foreground">{t("payLinkReady")}</p>
        {/* A plain anchor loads the pay page as a full document, not through the client router that stalled. */}
        <a href={href} data-testid="booking-pay-link" className={cn(buttonVariants(), "min-h-11 w-full whitespace-normal sm:w-auto")}>
          <CreditCard className="h-4 w-4" />
          {t("continueToPay")}
        </a>
      </Card>
    </div>
  );
}
function LiveBookingFunnel({
  initialCheckIn = "",
  initialCheckOut = "",
  initialNights = "",
  initialGuests = "",
  initialAdults = "",
  initialChildren = "",
  initialProperty = "garden-suite",
  initialCoupon = "",
  rows,
  bookingRules,
  record,
  savedHref,
  onSaved,
  onRecoveryState,
}: FunnelProps & {
  rows: FunctionReturnType<typeof api.catalog.properties.list>;
  bookingRules: BookingRules;
  record: (metric: BookingMetric) => void;
  /** Set once this booking is written; a second write is never sent. */
  savedHref: string | null;
  onSaved: (href: string, recovered?: boolean) => void;
  onRecoveryState: (state: "ready" | "failed" | "closed") => void;
}) {
  const router = useRouter();
  const locale = useLocale();
  const messages = usePublicMessages();
  const t = useTranslations("Booking");
  const couponT = useTranslations("Coupon");
  const villaT = useTranslations("Villa");
  const convex = useConvex();
  const todayIso = todayIsoResort();
  const maxCheckIn = addDaysIso(todayIso, bookingRules.maxAdvanceDays);
  const validArrival = isCalendarDate(initialCheckIn) && initialCheckIn >= todayIso && initialCheckIn <= maxCheckIn;
  const startingCheckIn = validArrival ? initialCheckIn : "";
  const parsedInitialNights = Number(initialNights);
  const checkoutFromLink =
    initialCheckOut ||
    (Number.isInteger(parsedInitialNights) && parsedInitialNights >= bookingRules.minNights && parsedInitialNights <= MAX_STAY_NIGHTS
      ? addDaysIso(startingCheckIn, parsedInitialNights)
      : "");
  const startingNights = nightsBetweenIso(startingCheckIn, checkoutFromLink);
  const startingCheckOut = startingNights >= bookingRules.minNights && startingNights <= MAX_STAY_NIGHTS ? checkoutFromLink : "";
  const { adults: startingAdults, children: startingChildren } = initialGuestCounts({
    guests: initialGuests,
    adults: initialAdults,
    children: initialChildren,
    maxGuests: (rows.find(row => row.slug === initialProperty) ?? rows[0]).maxGuests,
  });

  const [step, setStep] = useState<BookingStep>("select");
  const actionsRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusClearOfStickyBar(rootRef, actionsRef);
  const [datePickerMounted, setDatePickerMounted] = useState(false);
  const handleDatePickerReady = useCallback(() => setDatePickerMounted(true), []);
  const propertyList = useMemo(() => rows.map(row => localizePropertyLike({ ...row, id: row.slug, source: "live" as const }, messages, locale)), [rows, messages, locale]);
  const [selectedId, setSelectedId] = useState(() => rows.some(row => row.slug === initialProperty) ? initialProperty : rows[0].slug);
  const selectionPending = useRef(false);
  useEffect(() => {
    if (!selectionPending.current) return;
    selectionPending.current = false;
    record("booking_villa_selected");
  }, [record, selectedId]);
  const [checkIn, setCheckIn] = useState(startingCheckIn);
  const [checkOut, setCheckOut] = useState(startingCheckOut);
  const [adults, setAdults] = useState(startingAdults);
  const [children, setChildren] = useState(startingChildren);
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPhone, setGuestPhone] = useState<GuestPhoneDraft>(emptyGuestPhone);
  const guestPhoneValue = guestPhoneE164(guestPhone);
  const rememberMe = useRememberMe({ name: guestName, email: guestEmail, phone: guestPhone, setName: setGuestName, setEmail: setGuestEmail, setPhone: setGuestPhone });
  const [visibleMonth, setVisibleMonth] = useState(() =>
    monthOf(startingCheckOut || startingCheckIn || todayIso),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  // The guest agrees to one terms version and policy revision (hold and times, from Settings); if
  // either changes while the page is open, the box clears and the new hold and times are shown.
  const terms = useQuery(api.bookings.bookings.getBookingTerms, {});
  const policy = useGuestFacts()?.policy;
  const [agreed, setAgreed] = useState<{ version: string; revision?: number } | null>(null);
  const policyMoved = agreed?.revision !== undefined && policy !== undefined && agreed.revision !== policy.policyRevision;
  const termsAgreed = Boolean(terms) && agreed?.version === terms?.version && !policyMoved;
  const [policyReview, setPolicyReview] = useState(false);
  if (policyMoved && !policyReview) setPolicyReview(true);
  // A refused coupon raised the price at submit: shown beside Pay until the guest pays the new total.
  const [priceRaise, setPriceRaise] = useState<{ code: string; detail: string } | null>(null);
  const [dateWarning, setDateWarning] = useState("");
  // The attached coupon code (null = none), where it came from, and the entry under "Have a code?".
  const [couponCode, setCouponCode] = useState<string | null>(() => couponFromParam(initialCoupon) || null);
  const [couponSource, setCouponSource] = useState<CouponSource>(() => (couponFromParam(initialCoupon) ? "link" : "typed"));
  const [couponDraft, setCouponDraft] = useState(() => couponFromParam(initialCoupon));
  const [couponOpen, setCouponOpen] = useState(false);
  const [couponEntryError, setCouponEntryError] = useState<string | null>(null);
  const [couponNotice, setCouponNotice] = useState<CouponNotice | null>(null);

  // Release 3a: with no `?coupon=` here, the coupon of the link this tab arrived through still counts as a link coupon.
  useEffect(() => {
    if (couponFromParam(initialCoupon)) return;
    const carried = couponFromParam(arrivalCoupon());
    if (!carried) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- tab storage is client-only, so the carried coupon seeds editable state after hydration
    setCouponCode(carried);
    setCouponSource("link");
    setCouponDraft(carried);
  }, [initialCoupon]);

  // The guest's villa. If staff remove it while the guest books, nothing else is ever booked in its
  // place: the selection is invalid until the guest picks a villa (the first one only stands in for
  // the page's calculations and is never shown as chosen or sent).
  const chosen = propertyList.find((item) => item.slug === selectedId);
  const villaMissing = !chosen;
  const property = chosen ?? propertyList[0];
  const liveClient = convex;
  const livePropertyIds = useMemo(
    () => propertyList.flatMap((item) => (item.source === "live" && item._id ? [item._id] : [])),
    [propertyList],
  );
  const requestedMonths = calendarMonths({ visibleMonth, checkIn, checkOut, today: todayIso });
  const {
    blockedDates: propertyBlockedDates,
    pendingMonths,
    failedMonths,
    retry: retryBlockedMonths,
  } = useVillaBlockedMonths(
    liveClient,
    property.source === "live" ? property._id : undefined,
    requestedMonths,
  );
  const stayBlockedByProperty = useStayBlockedDates(liveClient, livePropertyIds, checkIn, checkOut);
  // Months still loading or that failed to load are unknown, so their days can't be picked.
  const unknownMonths = useMemo(() => new Set([...pendingMonths, ...failedMonths]), [pendingMonths, failedMonths]);
  const dateCalendarReady = datePickerMounted && Boolean(property._id) && requestedMonths.length > 0 && unknownMonths.size === 0;
  useEffect(() => {
    if (dateCalendarReady) record("booking_dates_ready");
  }, [dateCalendarReady, record]);
  const stayDatesUnknown = stayMonths(checkIn, checkOut).some((month) => unknownMonths.has(month));
  const blockedDateSet = useMemo(() => new Set(propertyBlockedDates), [propertyBlockedDates]);
  const nights = nightsBetweenIso(checkIn, checkOut);
  const guests = adults + children;
  const range = property.rangedPrice && { ...calculateStayRange(property.rangedPrice, property, nights), currency: property.currency, conditions: property.rangedPrice.conditions };
  const quote = calculateDirectQuote({ pricePerNight: property.pricePerNight, directDiscountPercent: property.directDiscountPercent, currency: property.currency }, nights);
  const conflicts = rangeIntersectsDates(propertyBlockedDates, checkIn, checkOut);
  const activeCouponCode = couponCode;
  const couponStay =
    property.source === "live" && nights > 0 && !range
      ? { propertySlug: property.slug, checkIn, checkOut }
      : null;
  const { preview: couponPreview, retry: retryCoupon, reportRefusal } = useCouponPreview(liveClient, activeCouponCode, couponStay);
  const phase = couponPhase(activeCouponCode, couponPreview);
  const price = stayPrice({
    subtotal: quote.subtotal,
    directDiscount: quote.discountAmount,
    code: activeCouponCode,
    offer: phase.kind === "applied" ? phase.result : null,
  });
  const couponCopy = useCouponCopy(property.currency);
  const couponNoteMessage = summaryNote(activeCouponCode, phase, couponCopy.problemText);
  const couponNote = couponNoteMessage ? couponCopy.text(couponNoteMessage) : null;
  const couponChecking = !range && phase.kind === "checking";
  // A raised price stays explained beside Pay, always with the current total (a live rate change
  // re-quotes it), until the booking succeeds or the stay or code changes, even through a failed retry.
  const priceNotice = priceRaise && step === "info"
    ? {
        code: priceRaise.code,
        text: `${priceRaise.detail ? `${priceRaise.detail}. ` : ""}${couponT("totalChanged", { total: couponCopy.format.money(price.total) })}`,
      }
    : null;
  const infoValid = isValidGuestInfo(guestName, guestEmail, guestPhoneValue ?? "");
  const invalidRange = Boolean(checkIn && checkOut && nights <= 0);
  const selectedStepIndex = bookingSteps.findIndex((item) => item.key === step);
  const selectValid = Boolean(
    !villaMissing && checkIn && checkOut && nights > 0 && !invalidRange && !conflicts && !stayDatesUnknown,
  );
  const guestsValid = adults >= 1 && children >= 0 && guests >= 1 && guests <= property.maxGuests;
  const highestAllowedStepIndex = getHighestAllowedStepIndex({ selectValid, guestsValid });
  const nightHelperText =
    !checkIn
      ? t("chooseDates")
      : !checkOut
        ? t("selectCheckout")
        : nights > 0
          ? t("nightsSelected", { count: nights })
          : t("checkoutAfterCheckin");

  // A step whose earlier answers became invalid falls back to the furthest step still allowed.
  if (selectedStepIndex > highestAllowedStepIndex) {
    setStep(bookingSteps[highestAllowedStepIndex].key);
  }

  const availablePropertyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of propertyList) {
      // Unknown (still loading or failed) counts as available; the booking is re-checked on the server.
      const blocked = item._id ? stayBlockedByProperty?.[item._id] ?? [] : [];
      if (!checkIn || !checkOut || !rangeIntersectsDates(blocked, checkIn, checkOut)) {
        ids.add(item.slug);
      }
    }
    return ids;
  }, [stayBlockedByProperty, checkIn, checkOut, propertyList]);

  function isStayDateDisabled(date: Date) {
    const iso = dateToIso(date);
    return iso < todayIso || unknownMonths.has(monthOf(iso)) || isDateInIsoList(date, blockedDateSet);
  }

  function selectProperty(item: BookingProperty) {
    setError("");
    if (!availablePropertyIds.has(item.slug)) {
      setDateWarning(t("notAvailableShort", { propertyName: item.name }));
      return;
    }
    // The price warning ends only with a real change to the stay.
    if (item.slug !== selectedId) setPriceRaise(null);
    if (item.slug !== selectedId) selectionPending.current = true;
    setSelectedId(item.slug);
    const nextTotal = Math.min(Math.max(1, guests), item.maxGuests);
    const nextChildren = Math.min(children, Math.max(0, nextTotal - 1));
    setChildren(nextChildren);
    setAdults(Math.max(1, nextTotal - nextChildren));
    setDateWarning("");
  }

  function updateDateRange(range: { checkIn: string; checkOut: string }) {
    if (range.checkIn !== checkIn || range.checkOut !== checkOut) setPriceRaise(null);
    setError("");
    setCheckIn(range.checkIn);
    setCheckOut(range.checkOut);
    setDateWarning("");
  }

  function applyCoupon() {
    const code = normalizeCouponCode(couponDraft);
    setCouponDraft(code);
    setCouponNotice(null);
    setError("");
    if (!code) {
      setCouponEntryError(couponT("enterCode"));
      return;
    }
    setCouponEntryError(null);
    // A newly applied code re-prices the stay, which ends the price warning; a blank Apply does not.
    if (code !== couponCode) setPriceRaise(null);
    setCouponCode(code);
    setCouponSource("typed");
    setCouponOpen(false);
  }

  function changeCouponDraft(value: string) {
    setCouponDraft(value);
    setCouponEntryError(null);
    // Editing a refused code starts a new entry.
    if (phase.kind === "rejected") {
      setCouponCode(null);
      setCouponOpen(true);
    }
  }

  function removeCoupon() {
    if (!couponCode) return;
    setCouponNotice({ kind: "removed", code: couponCode, source: couponSource });
    setCouponCode(null);
    setCouponDraft("");
    setCouponOpen(false);
    setCouponEntryError(null);
  }

  function undoRemoveCoupon() {
    if (couponNotice?.kind !== "removed") return;
    setCouponCode(couponNotice.code);
    setCouponSource(couponNotice.source);
    setCouponDraft(couponNotice.code);
    setCouponNotice(null);
  }

  /** Extends checkout by `extra` nights when every added night is loaded and free. */
  function extendedCheckOut(extra: number) {
    if (!checkIn || !checkOut) return null;
    const next = addDaysIso(checkOut, extra);
    const months = stayMonths(checkIn, next);
    const known = months.every((month) => requestedMonths.includes(month) && !unknownMonths.has(month));
    return known && !rangeIntersectsDates(propertyBlockedDates, checkIn, next) ? next : null;
  }

  function currentStepValid() {
    return selectValid && guestsValid && (step === "select" || infoValid);
  }

  function next() {
    if (!currentStepValid()) return;
    setError("");
    setStep(bookingSteps[Math.min(bookingSteps.length - 1, selectedStepIndex + 1)].key);
  }

  function previous() {
    setError("");
    setStep(bookingSteps[Math.max(0, selectedStepIndex - 1)].key);
  }

  // Keep the credential across uncertain writes. The recovery button also works when the hold itself makes the dates unavailable.
  async function checkPreviousSubmission(retry: GuestRetry) {
    try {
      const result = await restorePaymentLink(convex, locale, retry);
      if (!result) return false;
      if (result === "closed") onRecoveryState("closed");
      else onSaved(result.href, true);
    } catch {
      onRecoveryState("failed");
    }
    return true;
  }

  async function submitBooking() {
    // A written booking is never written twice; its pay page is the only way on.
    if (savedHref || submitting) return;
    setError("");
    onRecoveryState("ready");
    if (!selectValid || !guestsValid || !infoValid || !terms || !termsAgreed) {
      setError(t("completeBeforePayment"));
      return;
    }

    setSubmitting(true);
    let couponSent: string | undefined;
    let retry: GuestRetry | undefined;
    try {
      if (!property._id || property.source !== "live") {
        throw new GuestFacingError(t("liveBookingUnavailable"));
      }

      const previous = retryFromHistory();
      if (previous && await checkPreviousSubmission(previous)) {
        setSubmitting(false);
        return;
      }
      retry = beginGuestRetry(range?.dueNow ?? price.total);
      couponSent = range ? activeCouponCode || undefined : couponCodeToSend(activeCouponCode, phase);
      const result = await convex.mutation(api.bookings.bookings.create, {
        retryCredential: retry.credential, quotedTotal: range?.dueNow ?? price.total,
        propertySlug: property.slug,
        guestName: guestName.trim(),
        guestEmail: guestEmail.trim(),
        // Normalized E.164 only; the step gate keeps an invalid draft from reaching here.
        guestPhone: guestPhoneValue ?? guestPhone.text.trim(),
        checkIn,
        checkOut,
        guests,
        couponCode: couponSent,
        marketing: captureForBooking(),
        acceptedTerms: { version: terms.version, locale },
        policyRevision: agreed?.revision,
      });
      rememberMe.save({ name: guestName.trim(), email: guestEmail.trim(), phone: guestPhoneValue ?? "" });

      // `quoted` lets the pay page say so if the booked total isn't the one shown here. The step stays
      // locked (no `setSubmitting(false)`) until the pay page replaces it.
      const href = paymentHref(result, result.quotedTotal ?? price.total, locale);
      setPriceRaise(null);
      onSaved(href);
      router.push(href);
    } catch (err) {
      const code = err instanceof ConvexError ? (err.data as { code?: string } | undefined)?.code : undefined;
      const termsCode = code === "terms_changed" || code === "policy_changed" ? code : undefined;
      const refused = couponSent ? couponUnavailableError(err) : null;
      const refusal = stayRefusal(err);
      if (retry) {
        // These coded refusals abort before a booking is written. Other failures may have lost a committed response.
        if (termsCode || refused || refusal) forgetRetry(retry);
        else if (await checkPreviousSubmission(retry)) {
          setSubmitting(false);
          return;
        }
      }
      setSubmitting(false);
      if (termsCode) {
        // The live queries show the new wording, hold and times; the guest agrees to them again.
        setAgreed(null);
        setPolicyReview(true);
        setError(t("termsChanged"));
        return;
      }
      if (refused && couponSent) {
        reportRefusal(couponSent, refused.problem?.code);
        // Nothing was booked. Drop the code so the summary re-quotes at the direct price, and
        // let the guest see the new total before continuing.
        const detail = couponCoversWholeStay(refused)
          ? couponT("coversWholeStay")
          : refused.problem
            ? couponCopy.problemText(refused.problem)
            : refused.message ?? couponT("unavailableFallback");
        const shortDetail = detail.replace(/[.。]\s*$/, "");
        setCouponNotice({ kind: "ran_out", code: couponSent, detail: shortDetail });
        setPriceRaise({ code: couponSent, detail: shortDetail });
        setCouponCode(null);
        setCouponDraft("");
        setCouponOpen(false);
        return;
      }
      // Only messages written for guests are shown: our own checks, then the write's coded refusals
      // (what to change); anything unexpected gets short localized copy.
      setError(
        err instanceof GuestFacingError ? err.message
          : refusal?.code === "dates_unavailable" ? t("datesNoLongerAvailable")
            : refusal?.code === "min_nights" ? t("minStayRefused", { count: refusal.minNights })
              : refusal?.code === "too_far_ahead" ? t("tooFarAheadRefused", { days: refusal.maxAdvanceDays })
                : refusal?.code === "same_day_closed" ? t("sameDayClosedRefused")
                  : refusal?.code === "villa_unavailable" ? t("villaUnavailableRefused")
                  : t("unableToCreate"),
      );
    }
  }

  return (
    <div ref={rootRef} className="mx-auto max-w-6xl px-4 pb-12 pt-20 md:px-6 md:py-24">
      <div className="mb-4 md:mb-8">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">
          {t("directBooking")}
        </p>
        <h1 className="mt-2 font-serif text-4xl font-semibold text-foreground md:mt-3">
          {t("reserveTitle")}
        </h1>

      </div>

      <div className="grid gap-5 md:gap-8 lg:grid-cols-[1fr_360px]">
        <Card className="min-w-0 p-4 pb-0 md:p-7 md:pb-0">
          <BookingStepNav
            currentStep={step}
            highestAllowedStepIndex={highestAllowedStepIndex}
            onSelectStep={setStep}
            disabled={submitting}
          />

          {step === "select" ? (
            <div className="space-y-4 md:space-y-5">
              <VillaSelector
                properties={propertyList}
                selectedId={villaMissing ? "" : property.slug}
                availablePropertyIds={availablePropertyIds}
                onSelect={selectProperty}
              />

              <div className="grid gap-4">
                <BookingDatePicker
                  joined
                  minNights={bookingRules.minNights}
                  maxCheckIn={maxCheckIn}
                  checkIn={checkIn}
                  checkOut={checkOut}
                  onChange={updateDateRange}
                  isDateDisabled={isStayDateDisabled}
                  unavailableDates={propertyBlockedDates}
                  helperText={invalidRange ? t("checkoutAfterCheckin") : nightHelperText}
                  onMonthChange={(month) => setVisibleMonth(monthOf(dateToIso(month)))}
                  onReady={handleDatePickerReady}
                />
                {failedMonths.length > 0 ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                    <span>{t("availabilityLoadFailed")}</span>
                    <Button type="button" size="sm" variant="outline" onClick={retryBlockedMonths}>
                      {t("retryAvailability")}
                    </Button>
                  </div>
                ) : null}
              </div>

              <DateStatus
                dateWarning={dateWarning}
                conflicts={conflicts}
                propertyName={property.name}
              />

              <GuestCountsPanel
                property={property}
                adults={adults}
                childCount={children}
                onChangeAdults={setAdults}
                onChangeChildren={setChildren}
              />
            </div>
          ) : null}

          {step === "info" ? (
            // While the booking is written, nothing here can change what is being sent.
            <fieldset disabled={submitting} data-testid="booking-details" className="min-w-0 space-y-6">
              <GuestDetailsPanel
                guestName={guestName}
                guestEmail={guestEmail}
                guestPhone={guestPhone}
                onGuestNameChange={setGuestName}
                onGuestEmailChange={setGuestEmail}
                onGuestPhoneChange={setGuestPhone}
              >
                <RememberMeChoice memory={rememberMe} />
              </GuestDetailsPanel>
              <ReviewPanel
                property={property}
                guests={guests}
                nights={nights}
                checkIn={checkIn}
                checkOut={checkOut}
                onChangeStay={() => setStep("select")}
                price={
                  range ? <StayRangeSummary offer={{ ...range, couponCode: activeCouponCode, cancellationPolicy: terms?.cancellationPolicy }} /> : <PriceLines
                    currency={property.currency}
                    priceLabel={`${couponCopy.format.money(property.pricePerNight)} ${villaT("perNight")} x ${nights || 0}`}
                    subtotal={price.subtotal}
                    note={couponNote}
                    lines={price.lines}
                    total={price.total}
                  />
                }
                coupon={
                  <CouponField
                    code={activeCouponCode}
                    source={couponSource}
                    phase={range ? { kind: "none" } : phase}
                    draft={couponDraft}
                    open={couponOpen}
                    entryError={couponEntryError}
                    notice={couponNotice}
                    currency={property.currency}
                    disabled={submitting}
                    onDraftChange={changeCouponDraft}
                    onOpenChange={setCouponOpen}
                    onApply={applyCoupon}
                    onRemove={removeCoupon}
                    onUndo={undoRemoveCoupon}
                    onRetry={retryCoupon}
                    onAddNights={
                      phase.kind === "not_used" && phase.problem.code === "min_nights" && extendedCheckOut(Math.max(1, phase.problem.missingNights))
                        ? (extra) => {
                            const next = extendedCheckOut(extra);
                            if (next) updateDateRange({ checkIn, checkOut: next });
                          }
                        : undefined
                    }
                    onChangeStay={() => setStep("select")}
                  />
                }
              />
              {terms && agreed && !termsAgreed ? <p role="status">{t("termsChanged")}</p> : null}
              {terms ? (
                <BookingTermsAgreement
                  id="booking-terms-agree"
                  cancellationPolicy={terms.cancellationPolicy}
                  changedPolicy={policyReview ? policy : undefined}
                  checked={termsAgreed}
                  onChange={(ok) => setAgreed(ok ? { version: terms.version, revision: policy?.policyRevision } : null)}
                />
              ) : <p role="status">{t("loadingTerms")}</p>}
            </fieldset>
          ) : null}

          <AnalyticsConsentChoice
            inline
            className="mt-4"
            onDecision={() => {
              const actions = actionsRef.current;
              (actions?.querySelector<HTMLElement>("button[data-booking-continue]:not([disabled])") ?? actions)?.focus({ preventScroll: true });
            }}
          />

          <div
            ref={actionsRef}
            tabIndex={-1}
            data-testid="booking-actions"
            // One sticky action bar at every size: Pay/Continue stays in the same thumb-reachable place.
            className="sticky bottom-0 z-30 -mx-4 mt-5 rounded-b-xl border-t border-border bg-card px-4 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] pt-3 md:-mx-7 md:mt-8 md:px-7 md:pb-7"
          >
            {villaMissing ? (
              <Alert variant="destructive" data-testid="booking-villa-missing" className="mb-3 text-foreground">
                <AlertDescription>{t("villaNoLongerAvailable")}</AlertDescription>
              </Alert>
            ) : null}
            {error || priceNotice ? (
              // Beside the action it concerns, so a refused stay or a raised price never hides down the page.
              // Foreground text keeps AA contrast on the tint; a long message scrolls inside a capped box.
              <Alert
                variant={error ? "destructive" : "warning"}
                data-testid="booking-actions-error"
                className="mb-3 max-h-[min(7rem,30vh)] space-y-2 overflow-y-auto text-foreground"
              >
                {error ? <AlertDescription>{error}</AlertDescription> : null}
                {priceNotice ? (
                  <div data-testid="booking-price-notice">
                    <AlertTitle className="leading-snug">{couponT("ranOutTitle", { code: priceNotice.code })}</AlertTitle>
                    <AlertDescription>{priceNotice.text}</AlertDescription>
                  </div>
                ) : null}
              </Alert>
            ) : null}
            {nights > 0 && !villaMissing ? (
              // The total already includes discounts, so no undiscounted nightly rate sits beside it.
              <div data-testid="booking-actions-total" className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground md:text-sm">
                <span>{t("nightsSelected", { count: nights })}</span>
                <span className="font-semibold tabular-nums text-foreground">
                  {range ? t("stayDeposit", { amount: couponCopy.format.money(range.dueNow) }) : `${t("total")} ${couponCopy.format.money(price.total)}`}
                </span>
              </div>
            ) : null}
            <div className="flex justify-between gap-2 md:gap-3">
              {step === "select" ? null : (
                <Button variant="outline" onClick={previous} disabled={submitting} className="min-h-11 max-w-full whitespace-normal">
                  <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
                  {t("back")}
                </Button>
              )}
              {step === "info" ? (
                <Button data-booking-continue onClick={submitBooking} disabled={submitting || couponChecking || !currentStepValid() || !terms || !termsAgreed} className="min-h-11 min-w-0 flex-1 whitespace-normal md:ml-auto md:flex-none">
                  <CreditCard className="h-4 w-4" />
                  {submitting || couponChecking
                    ? t("checking")
                    : priceNotice
                      // After a price rise, Pay names the new total so it is seen before paying.
                      ? `${t("continueToPay")} · ${couponCopy.format.money(range?.dueNow ?? price.total)}`
                      : t("continueToPay")}
                </Button>
              ) : (
                <Button data-booking-continue onClick={next} disabled={!currentStepValid()} className="min-h-11 min-w-0 flex-1 whitespace-normal md:ml-auto md:flex-none">
                  {t("continue")}
                </Button>
              )}
            </div>
          </div>
        </Card>

        {villaMissing ? null : <BookingPriceSummary
          hasInlinePrice={step === "info"}
          property={property}
          nights={nights}
          subtotal={price.subtotal}
          lines={price.lines}
          total={price.total}
          note={couponNote}
        />}
      </div>
    </div>
  );
}
