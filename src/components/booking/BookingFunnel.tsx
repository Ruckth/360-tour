import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { calculateStayRange } from "convex/shared/stayRange";
import { api } from 'convex/_generated/api';

import { ClientOnly } from "@tanstack/react-router";
import { usePathname, useRouter, useSearchParams } from "@/platform/navigation";
import { useLocale, useTranslations } from "use-intl";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from "react";
import { BookingPriceSummary, PriceLines } from "@/components/booking/BookingPriceSummary";
import { CouponField } from "@/components/booking/CouponField";
import {
  DateStatus,
  GuestDetailsPanel,
  GuestCountsPanel,
  ReviewPanel,
} from "@/components/booking/BookingPanels";
import { BookingStepNav } from "@/components/booking/BookingStepNav";
import { BookingTermsAgreement } from "@/components/booking/BookingTermsAgreement";
import { RememberMeChoice, useRememberMe } from "@/components/booking/RememberMeChoice";
import { WhatsappUpdatesChoice } from "@/components/booking/WhatsappUpdatesChoice";
import { viewerTimeZone } from "@/shared/format/dates";
import { VillaSelector } from "@/components/booking/VillaSelector";
import { BookingOpening, useOpeningPlace, type OpeningPlace } from "@/components/booking/BookingOpening";
import { BookingActionBar, BookingDatePickerSkeleton, SavedBooking } from "@/components/booking/BookingFunnelChrome";
import {
  beginGuestRetry,
  firstMissing,
  forgetRetry,
  GuestFacingError,
  PAY_LINK_DELAY_MS,
  paymentHref,
  restorePaymentLink,
  retryFromHistory,
  showField,
  TERMS_ID,
  useFocusClearOfStickyBar,
  type BookingMetric,
  type GuestRetry,
} from "@/components/booking/booking-funnel-helpers";
import { useAccountDetails } from "@/components/booking/useAccountDetails";
import { bookingEntry, useBookingSteps } from "@/components/booking/useBookingSteps";
import { useBookingCouponState } from "@/components/booking/useBookingCouponState";
import { AnalyticsConsentChoice } from "@/components/global/AnalyticsConsent";
import { GoodToKnow } from "@/components/policies/GoodToKnow";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import {
  bookingSteps,
  getHighestAllowedStepIndex,
  initialGuestCounts,
  isValidGuestInfo,
  stayRefusal,
  type BookingProperty,
} from "@/lib/booking/booking";
import { isGuest, keepDraft, readDraft } from "@/lib/booking/booking-draft";
import { PaySteps } from "@/components/booking/PaySteps";
import { dropDraft } from "@/lib/booking/drop-draft";
import { dropNextVilla, keepNextVilla, readNextVilla } from "@/lib/booking/next-villa";
import { emptyGuestPhone, guestPhoneE164, type GuestPhoneDraft } from "@/lib/booking/guest-phone";
import { useGuestFacts } from "@/lib/booking/use-guest-facts";
import { addDaysIso, dateToIso, isDateInIsoList, nightsBetweenIso, rangeIntersectsDates } from '@/lib/booking/dates';
import { isCalendarDate, MAX_STAY_NIGHTS } from 'convex/shared/dates';
import { BOOKING_RULE_DEFAULTS, type PublicBookingRules } from 'convex/shared/siteSettings';
import { resortTodayIso as todayIsoResort } from 'convex/shared/time';
import { calendarMonths, monthOf, stayMonths } from "convex/shared/calendar";
import {
  couponCodeToSend,
  couponUnavailableError,
} from "@/lib/booking/coupon";
import { useStayBlockedDates, useVillaBlockedMonths } from "@/lib/booking/use-blocked-dates";
import { readStayDates, saveStayDates } from "@/lib/booking/stay-dates";
import { forgetLastStay, saveLastStay, useLastStay } from "@/lib/booking/last-stay";
import { staySearch } from "@/lib/booking/stay-link";
import { ContinueStay } from "@/components/booking/ContinueStay";
import { ShareStayButton } from "@/components/booking/ShareStayButton";
import { calculateDirectQuote } from "convex/shared/pricing";
import {
  localizePropertyLike,
} from "@/lib/i18n/public-content";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";

import { useConvex, useQuery } from 'convex/react';
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from 'convex/server';
import { captureForBooking } from "@/lib/marketing/capture";
import { finishGuestPerformanceClock, startGuestPerformanceClock } from "@/lib/marketing/analytics";
import { InviteBanner } from "@/components/invite/InviteBanner";

const LazyBookingRangePicker = lazy(() => import("@/components/booking/BookingDatePicker").then((module) => ({ default: module.BookingRangePicker })));

function BookingDatePicker(props: ComponentProps<typeof LazyBookingRangePicker>) {
  const fallback = <BookingDatePickerSkeleton />;
  return (
    <ClientOnly fallback={fallback}>
      <Suspense fallback={fallback}>
        <LazyBookingRangePicker {...props} />
      </Suspense>
    </ClientOnly>
  );
}

type FunnelProps = {
  initialCheckIn?: string; initialCheckOut?: string; initialNights?: string;
  initialGuests?: string; initialAdults?: string; initialChildren?: string;
  initialProperty?: string; initialCoupon?: string;
};
/** Villas read on the server when it made the page, drawn until the live read answers. */
type OpeningProps = { villas?: BookingProperty[] | null };

export function BookingFunnel({ villas, ...props }: FunnelProps & OpeningProps) {
  // A villa tapped before the live page is there (it takes it once), and where its cards were.
  const [picked, setPicked] = useState("");
  const returning = useSyncExternalStore(neverChanges, returningTo, () => "");
  const place = useRef<OpeningPlace>({ left: 0, focused: false });
  const firstVisit = useRef<ReturnType<typeof startGuestPerformanceClock>>(null);
  const reported = useRef(new Set<BookingMetric>());
  useEffect(() => { firstVisit.current = startGuestPerformanceClock(); }, []);
  const record = useCallback((metric: BookingMetric) => {
    if (reported.current.has(metric)) return;
    reported.current.add(metric);
    finishGuestPerformanceClock(firstVisit.current, { metric });
  }, []);
  // The villa a link asked for. The page writes the guest's choice back into its address, which must not
  // start the form again, so its own last write doesn't count as a new link.
  const [link, setLink] = useState({ unit: props.initialProperty, written: undefined as string | undefined });
  if (props.initialProperty !== link.unit && props.initialProperty !== link.written) setLink({ unit: props.initialProperty, written: undefined });
  const initialProperty = link.unit;
  const onWritten = useCallback((written: string) => setLink((current) => current.written === written ? current : { ...current, written }), []);
  const rows = useQuery(api.catalog.properties.list, initialProperty ? { includeSlug: initialProperty } : {});
  const t = useTranslations("Booking");
  // The pay page of a booking already written. It lives here, above the catalog guard, so no catalog
  // change (even an empty one) can discard it; it is offered directly if navigation does not arrive.
  const [savedHref, setSavedHref] = useState<string | null>(null);
  const [savedShown, setSavedShown] = useState(false);
  useEffect(() => {
    if (!savedHref) return;
    // Written: what the guest typed has done its work in this tab.
    dropDraft();
    const timer = setTimeout(() => setSavedShown(true), PAY_LINK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [savedHref]);
  const convex = useConvex();
  const [bookingRules, setBookingRules] = useState<PublicBookingRules>();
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
  const marked = picked || returning || initialProperty || "";
  // Not for a guest who goes back to their details: a tap on a card would change the villa they are booking.
  const opening = villas?.length && rows?.length !== 0 && returning !== DETAILS
    ? <BookingOpening villas={villas} selected={villas.some(villa => villa.slug === marked) ? marked : ""} named={picked ? undefined : initialProperty} onSelect={setPicked} place={place} />
    : null;
  if (!preserveDraft && restoring === "checking") return opening ?? <p role="status">{t("loadingInventory")}</p>;
  return <>
    {recoveryNotice}
    {!rows?.length || !bookingRules ? opening ?? <div className="mx-auto max-w-6xl px-4 pb-12 pt-20 md:px-6 md:py-24">
      <p role={rows?.length === 0 ? "alert" : "status"}>{t(rows?.length === 0 ? "liveBookingUnavailable" : "loadingInventory")}</p>
      <AnalyticsConsentChoice inline className="mt-4 max-w-lg" />
    </div> : <LiveBookingFunnel key={initialProperty} {...props} initialProperty={initialProperty} onWritten={onWritten} rows={rows} bookingRules={bookingRules} record={record} savedHref={savedHref} picked={picked} onPickedTaken={setPicked} place={place}
      onRecoveryState={state => { setPreserveDraft(true); setRestoring(state); }}
      onSaved={(href, recovered) => { setSavedHref(href); if (recovered) setSavedShown(true); }} />}
  </>;
}

const DETAILS = "/details";
const neverChanges = () => () => {};
/** After a refresh or Back: `DETAILS` when the guest was filling those in, else the villa kept for this visit, or "". */
function returningTo() {
  const here = bookingEntry(), stay = here && readDraft(here.visit).stay;
  return !stay ? "" : here.step === "select" ? stay.property : DETAILS;
}

/** The same party in a villa that may sleep fewer: at least one adult, children first. */
function fitParty({ adults, children }: { adults: number; children: number }, maxGuests: number) {
  const total = Math.min(Math.max(1, adults + children), maxGuests);
  const fitting = Math.min(children, Math.max(0, total - 1));
  return { children: fitting, adults: Math.max(1, total - fitting) };
}

function LiveBookingFunnel({
  initialCheckIn = "",
  initialCheckOut = "",
  initialNights = "",
  initialGuests = "",
  initialAdults = "",
  initialChildren = "",
  initialProperty = "",
  initialCoupon = "",
  onWritten,
  rows,
  bookingRules,
  record,
  savedHref,
  onSaved,
  onRecoveryState,
  picked: pickedVilla,
  onPickedTaken,
  place,
}: FunnelProps & {
  /** Tapped on the opening page. Used once: afterwards the guest's own choice and the link count again. */
  picked: string;
  onPickedTaken: (none: "") => void;
  place: RefObject<OpeningPlace>;
  /** The villa the page has just written into its address. */
  onWritten: (unit: string) => void;
  rows: FunctionReturnType<typeof api.catalog.properties.list>;
  bookingRules: PublicBookingRules;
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
  const [submitting, setSubmitting] = useState(false);
  const { step, visit, goTo, setStep, keepVisit } = useBookingSteps(submitting);
  // A refresh, or Back from another page: what was chosen on this visit goes before the link's own stay.
  const [{ stay: keptStay, contact: keptContact }] = useState(() => readDraft(visit));
  // Asked from the confirmation page, for a second villa on the same nights: the contact typed for the first.
  const [carried] = useState(() => {
    const next = readNextVilla();
    return next?.armed && next.checkIn === initialCheckIn && next.checkOut === initialCheckOut && isGuest(next.contact.guest) ? next.contact : undefined;
  });
  useEffect(() => { if (carried) dropNextVilla(); }, [carried]);
  const typedBefore = keptContact ?? carried;
  // Typed next to an account: it waits for that account (useAccountDetails).
  const keptGuest = typedBefore?.account ? undefined : typedBefore?.guest;
  const todayIso = todayIsoResort();
  const maxCheckIn = addDaysIso(todayIso, bookingRules.maxAdvanceDays);
  // A link without dates (the header's Book button) takes the ones picked earlier on this tab. This
  // component only mounts in the browser.
  const [picked] = useState(() => (keptStay || initialCheckIn || initialCheckOut ? null : readStayDates()));
  const arrival = keptStay ? keptStay.checkIn : initialCheckIn || picked?.checkIn || "";
  const validArrival = isCalendarDate(arrival) && arrival >= todayIso && arrival <= maxCheckIn;
  const startingCheckIn = validArrival ? arrival : "";
  // A link whose arrival can't be booked any more says so, and keeps its villa.
  const [linkDates] = useState<"past" | "far" | null>(() => keptStay || !isCalendarDate(initialCheckIn) || validArrival ? null : initialCheckIn < todayIso ? "past" : "far");
  const parsedInitialNights = Number(initialNights);
  const checkoutFromLink = keptStay ? keptStay.checkOut :
    initialCheckOut || picked?.checkOut ||
    (Number.isInteger(parsedInitialNights) && parsedInitialNights >= bookingRules.minNights && parsedInitialNights <= MAX_STAY_NIGHTS
      ? addDaysIso(startingCheckIn, parsedInitialNights)
      : "");
  const startingNights = nightsBetweenIso(startingCheckIn, checkoutFromLink);
  const startingCheckOut = startingNights >= bookingRules.minNights && startingNights <= MAX_STAY_NIGHTS ? checkoutFromLink : "";
  const pickedRow = rows.find(row => row.slug === pickedVilla);
  const party = keptStay ?? initialGuestCounts({
    guests: initialGuests,
    adults: initialAdults,
    children: initialChildren,
    maxGuests: (pickedRow ?? rows.find(row => row.slug === initialProperty) ?? rows[0]).maxGuests,
  });
  const { adults: startingAdults, children: startingChildren } = pickedRow ? fitParty(party, pickedRow.maxGuests) : party;

  const actionsRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusClearOfStickyBar(rootRef, actionsRef);
  useOpeningPlace(rootRef, place);
  const [datePickerMounted, setDatePickerMounted] = useState(false);
  const handleDatePickerReady = useCallback(() => setDatePickerMounted(true), []);
  const propertyList = useMemo(() => rows.map(row => localizePropertyLike({ ...row, id: row.slug, source: "live" as const }, messages, locale)), [rows, messages, locale]);
  const namedVilla = rows.some(row => row.slug === initialProperty);
  // A villa tapped early that staff have just taken off sale stays the choice, so the page says it is gone (villaMissing).
  const [selectedId, setSelectedId] = useState(() => pickedVilla || (keptStay?.property ?? (namedVilla ? initialProperty : rows[0].slug)));
  useEffect(() => { onPickedTaken(""); }, [onPickedTaken]);
  // With no villa in the link or from before a refresh, and none tapped yet, a taken first villa gives way to a free one, once.
  const [maySuggest, setMaySuggest] = useState(!namedVilla && !keptStay && !pickedVilla);
  const selectionPending = useRef(Boolean(pickedVilla));
  useEffect(() => {
    if (!selectionPending.current) return;
    selectionPending.current = false;
    record("booking_villa_selected");
  }, [record, selectedId]);
  const [checkIn, setCheckIn] = useState(startingCheckIn);
  const [checkOut, setCheckOut] = useState(startingCheckOut);
  const [adults, setAdults] = useState(startingAdults);
  const [children, setChildren] = useState(startingChildren);
  const [guestName, setGuestName] = useState(keptGuest?.name ?? "");
  const [guestEmail, setGuestEmail] = useState(keptGuest?.email ?? "");
  const [guestPhone, setGuestPhone] = useState<GuestPhoneDraft>(keptGuest?.phone ?? emptyGuestPhone);
  const guestPhoneValue = guestPhoneE164(guestPhone);
  const [whatsappUpdates, setWhatsappUpdates] = useState(false);
  // Set once the guest has chosen a villa, dates or party: from then the address and this device keep it.
  const [chose, setChose] = useState(false);
  const contact = { name: guestName, email: guestEmail, phone: guestPhone, setName: setGuestName, setEmail: setGuestEmail, setPhone: setGuestPhone };
  const { reading: readingAccount, keep: contactToKeep } = useAccountDetails(contact, typedBefore);
  const rememberMe = useRememberMe(contact, readingAccount);
  const opened = useRef(Boolean(pickedVilla));
  useEffect(() => {
    // Nothing is kept until something changes (a villa tapped early did), nor once the booking is written.
    if (opened.current && !savedHref && contactToKeep) {
      keepVisit();
      keepDraft(visit, { property: selectedId, checkIn, checkOut, adults, children }, contactToKeep);
    }
    opened.current = true;
  }, [visit, keepVisit, savedHref, selectedId, checkIn, checkOut, adults, children, contactToKeep]);
  const [visibleMonth, setVisibleMonth] = useState(() =>
    monthOf(startingCheckOut || startingCheckIn || todayIso),
  );
  const [error, setError] = useState("");
  // The guest agrees to one terms version and policy revision (hold and times, from Settings); if
  // either changes while the page is open, the box clears and the new hold and times are shown.
  const terms = useQuery(api.bookings.bookings.getBookingTerms, {});
  const facts = useGuestFacts();
  const policy = facts?.policy;
  const [agreed, setAgreed] = useState<{ version: string; revision?: number } | null>(null);
  const policyMoved = agreed?.revision !== undefined && policy !== undefined && agreed.revision !== policy.policyRevision;
  const termsAgreed = Boolean(terms) && agreed?.version === terms?.version && !policyMoved;
  const [showMissing, setShowMissing] = useState(false);
  const [policyReview, setPolicyReview] = useState(false);
  if (policyMoved && !policyReview) setPolicyReview(true);
  // A refused coupon raised the price at submit: shown beside Pay until the guest pays the new total.
  const [priceRaise, setPriceRaise] = useState<{ code: string; detail: string } | null>(null);
  const [dateWarning, setDateWarning] = useState("");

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
  const {
    activeCouponCode,
    couponSource,
    couponVia,
    couponDraft,
    couponOpen,
    setCouponOpen,
    couponEntryError,
    couponNotice,
    phase,
    price,
    couponCopy,
    couponNote,
    couponChecking,
    applyCoupon,
    changeCouponDraft,
    removeCoupon,
    undoRemoveCoupon,
    retryCoupon,
    handleCouponRefusal,
  } = useBookingCouponState({
    initialCoupon,
    liveClient,
    property,
    checkIn,
    checkOut,
    nights,
    quote,
    setError,
    setPriceRaise,
  });
  // A raised price stays explained beside Pay, always with the current total (a live rate change
  // re-quotes it), until the booking succeeds or the stay or code changes, even through a failed retry.
  const priceNotice = priceRaise && step === "info"
    ? {
        code: priceRaise.code,
        text: [priceRaise.detail && `${priceRaise.detail}.`, !range && couponT("totalChanged", { total: couponCopy.format.money(price.total) })].filter(Boolean).join(" "),
      }
    : null;
  const infoValid = isValidGuestInfo(guestName, guestEmail, guestPhoneValue ?? "");
  const invalidRange = Boolean(checkIn && checkOut && nights <= 0);
  const selectedStepIndex = bookingSteps.findIndex((item) => item.key === step);
  const stayChosen = Boolean(!villaMissing && checkIn && checkOut && nights > 0 && !invalidRange && !conflicts);
  const selectValid = stayChosen && !stayDatesUnknown;
  // After a refresh the stay's months are read again: the guest keeps their step, and Pay waits.
  const checkingDates = step === "info" && stayChosen && stayDatesUnknown && !stayMonths(checkIn, checkOut).some((month) => failedMonths.includes(month));
  const guestsValid = adults >= 1 && children >= 0 && guests >= 1 && guests <= property.maxGuests;
  const highestAllowedStepIndex = getHighestAllowedStepIndex({ selectValid: selectValid || checkingDates, guestsValid });
  const nightHelperText =
    !checkIn
      ? t("chooseDates")
      : !checkOut
        ? t("selectCheckout")
        // With a stay chosen the bar at the bottom says how many nights: once is enough.
        : nights > 0
          ? (villaMissing ? t("nightsSelected", { count: nights }) : "")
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

  if (maySuggest && step === "select" && stayBlockedByProperty) {
    setMaySuggest(false);
    const free = propertyList.filter((item) => availablePropertyIds.has(item.slug));
    const suggestion = free.find((item) => item.maxGuests >= guests);
    if (!availablePropertyIds.has(selectedId) && suggestion) setSelectedId(suggestion.slug);
  }

  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    if (!chose || villaMissing || savedHref) return;
    const next = staySearch({ unit: selectedId, checkIn, checkOut, adults, children }, search);
    if (next === new URLSearchParams(search).toString()) return;
    onWritten(selectedId);
    router.replaceSearch(next);
  }, [chose, villaMissing, savedHref, selectedId, checkIn, checkOut, adults, children, search, pathname, router, onWritten]);
  useEffect(() => {
    if (chose && !villaMissing && !savedHref) saveLastStay({ unit: selectedId, checkIn, checkOut });
  }, [chose, villaMissing, savedHref, selectedId, checkIn, checkOut]);
  const lastStay = useLastStay();
  const lastVilla = lastStay && propertyList.find((item) => item.slug === lastStay.unit);
  function continueLastStay() {
    if (!lastStay || !lastVilla) return;
    setMaySuggest(false);
    setSelectedId(lastStay.unit);
    updateDateRange(lastStay);
    const next = fitParty({ adults, children }, lastVilla.maxGuests);
    setAdults(next.adults);
    setChildren(next.children);
  }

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
    setMaySuggest(false);
    setChose(true);
    if (item.slug !== selectedId) setPriceRaise(null);
    if (item.slug !== selectedId) selectionPending.current = true;
    setSelectedId(item.slug);
    const next = fitParty({ adults, children }, item.maxGuests);
    setChildren(next.children);
    setAdults(next.adults);
    setDateWarning("");
  }

  function updateDateRange(nextRange: { checkIn: string; checkOut: string }) {
    setChose(true);
    if (nextRange.checkIn !== checkIn || nextRange.checkOut !== checkOut) setPriceRaise(null);
    setError("");
    setCheckIn(nextRange.checkIn);
    setCheckOut(nextRange.checkOut);
    saveStayDates(nextRange);
    setDateWarning("");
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
    goTo(bookingSteps[Math.min(bookingSteps.length - 1, selectedStepIndex + 1)].key);
  }

  function previous() {
    setError("");
    goTo(bookingSteps[Math.max(0, selectedStepIndex - 1)].key);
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

  /** Pay with something missing goes to the first of it and marks it. */
  function pay() {
    const missing = firstMissing({ name: guestName, email: guestEmail, phone: guestPhoneValue, agreed: termsAgreed });
    if (!missing) return void submitBooking();
    setShowMissing(true);
    showField(missing);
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
      couponSent = couponCodeToSend(activeCouponCode, phase);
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
        ...(couponSent && couponVia ? { couponVia } : {}),
        marketing: captureForBooking(),
        acceptedTerms: { version: terms.version, locale },
        guestTimeZone: viewerTimeZone(),
        ...(whatsappUpdates ? { whatsappUpdates } : {}),
        policyRevision: agreed?.revision,
      });
      rememberMe.save({ name: guestName.trim(), email: guestEmail.trim(), phone: guestPhoneValue ?? "" });

      // `quoted` lets the pay page say so if the booked total isn't the one shown here. The step stays
      // locked (no `setSubmitting(false)`) until the pay page replaces it.
      const href = paymentHref(result, result.quotedTotal ?? price.total, locale);
      forgetLastStay();
      if (contactToKeep) keepNextVilla({ bookingId: result.bookingId, property: property.slug, checkIn, checkOut, contact: contactToKeep });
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
        handleCouponRefusal(couponSent, refused);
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
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold-text">
          {t("directBooking")}
        </p>
        <h1 className="mt-2 font-serif text-4xl font-semibold text-foreground md:mt-3">
          {t("reserveTitle")}
        </h1>
        <InviteBanner variant="slim" className="mt-3" />
      </div>

      <div className="grid gap-5 md:gap-8 lg:grid-cols-[1fr_360px]">
        <Card className="min-w-0 p-4 pb-0 md:p-7 md:pb-0">
          <BookingStepNav
            currentStep={step}
            highestAllowedStepIndex={highestAllowedStepIndex}
            onSelectStep={goTo}
            disabled={submitting}
          />

          {step === "select" ? (
            <div className="space-y-4 md:space-y-5">
              {lastStay && lastVilla && !checkIn && !checkOut ? <ContinueStay stay={lastStay} villa={lastVilla.name} onContinue={continueLastStay} /> : null}
              {linkDates && !checkIn ? <Alert variant="warning"><AlertDescription>{t(linkDates === "past" ? "linkDatesPast" : "linkDatesFar")}</AlertDescription></Alert> : null}
              <VillaSelector
                properties={propertyList}
                selectedId={villaMissing ? "" : property.slug}
                availablePropertyIds={availablePropertyIds}
                onSelect={selectProperty}
                nights={checkOut ? nightsBetweenIso(checkIn, checkOut) : 0}
                named={pickedVilla ? undefined : initialProperty}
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
                  isMonthLoading={(month) => unknownMonths.has(monthOf(dateToIso(month)))}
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
                onChangeAdults={(count) => { setChose(true); setAdults(count); }}
                onChangeChildren={(count) => { setChose(true); setChildren(count); }}
                otherVillas={propertyList.length < 2 ? undefined : propertyList.some((item) => item.slug !== property.slug && availablePropertyIds.has(item.slug)) ? "free" : "taken"}
              />
              {villaMissing || !checkIn || !checkOut ? null : <ShareStayButton title={property.name} className="-mt-2" path={`/booking?${staySearch({ unit: property.slug, checkIn, checkOut, adults, children })}`} />}

              {/* Select step only: the details step already shows the policy in BookingTermsAgreement. Flat inside the Card. */}
              <GoodToKnow className="rounded-xl bg-muted/40 shadow-none" />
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
                showErrors={showMissing}
              >
                <WhatsappUpdatesChoice label={(resort) => t("whatsappUpdates", { resort })} checked={whatsappUpdates} onChange={setWhatsappUpdates} />
                <RememberMeChoice memory={rememberMe} />
              </GuestDetailsPanel>
              <ReviewPanel
                property={property}
                guests={guests}
                nights={nights}
                checkIn={checkIn}
                checkOut={checkOut}
                onChangeStay={() => goTo("select")}
                steps={policy && (range?.dueNow ?? price.total) > 0 ? <PaySteps holdMinutes={policy.newStayHoldMinutes} amount={couponCopy.format.money(range?.dueNow ?? price.total)} /> : null}
                price={
                  range ? <StayRangeSummary offer={{ ...range, cancellationPolicy: terms?.cancellationPolicy }} /> : <PriceLines
                    currency={property.currency}
                    priceLabel={`${couponCopy.format.money(property.pricePerNight)} ${villaT("perNight")} x ${nights || 0}`}
                    subtotal={price.subtotal}
                    note={couponNote}
                    lines={price.lines}
                    total={price.total}
                    taxIncluded={facts?.allInRates}
                  />
                }
                coupon={
                  <CouponField
                    code={activeCouponCode}
                    source={couponSource}
                    phase={phase}
                    priceLater={Boolean(range)}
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
                    onChangeStay={() => goTo("select")}
                  />
                }
              />
              {terms && agreed && !termsAgreed ? <p role="status">{t("termsChanged")}</p> : null}
              {terms ? (
                <BookingTermsAgreement
                  id={TERMS_ID}
                  missing={showMissing && !termsAgreed}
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

          <BookingActionBar
            actionsRef={actionsRef}
            villaMissing={villaMissing}
            error={error}
            priceNotice={priceNotice}
            nights={nights}
            dueNow={range?.dueNow ?? price.total}
            isRange={Boolean(range)}
            formatMoney={couponCopy.format.money}
            step={step}
            submitting={submitting}
            checking={couponChecking || checkingDates || !terms}
            canContinue={currentStepValid()}
            onPrevious={previous}
            onNext={next}
            onSubmit={pay}
          />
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
