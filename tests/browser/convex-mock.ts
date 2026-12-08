// Browser-only fixtures: no backend connection or writes.
import { getFunctionName } from "convex/server";
import { useCallback, useSyncExternalStore } from "react";
import { appointmentBaseline, arrivalBaseline, arrivalQuestionCatalog, baselineAppointmentPlacements, commonAppointmentQuestions, defaultPropertyIntakePolicy, intakeCatalogVersion } from "convex/shared/intakeCatalog";

/*
 * A fixture can answer named functions itself (auth/staffAccess:listPeople, ...) from its own in-memory
 * store; its mutations then re-render every query. Functions it doesn't register keep the
 * defaults below.
 */
type Handler = { invoke(args: unknown): unknown }["invoke"];
const queryHandlers = new Map<string, Handler>();
const mutationHandlers = new Map<string, Handler>();
const actionHandlers = new Map<string, Handler>();
let storeVersion = 0;
const storeListeners = new Set<() => void>();
const subscribeStore = (listener: () => void) => { storeListeners.add(listener); return () => { storeListeners.delete(listener); }; };
const readStoreVersion = () => storeVersion;
export function registerFixtureFunctions(handlers: { queries?: Record<string, Handler>; mutations?: Record<string, Handler>; actions?: Record<string, Handler> }) {
  for (const [name, handler] of Object.entries(handlers.queries ?? {})) queryHandlers.set(name, handler);
  for (const [name, handler] of Object.entries(handlers.mutations ?? {})) mutationHandlers.set(name, handler);
  for (const [name, handler] of Object.entries(handlers.actions ?? {})) actionHandlers.set(name, handler);
}
export function notifyFixtureStore() {
  storeVersion += 1;
  storeListeners.forEach((listener) => listener());
}

const params = new URLSearchParams(location.search);
const attempts = new Map<string, number>();
let liveBlocked = params.get("blocked");
window.addEventListener("fixture-availability", ((event: CustomEvent<string | null>) => {
  liveBlocked = event.detail;
}) as EventListener);
const availabilityQueries = new Set([
  "bookings/calendar/availability:getBlockedDates",
  "bookings/calendar/availability:getAdminBlockedDates",
]);
const client = {
  watchQuery(_query: unknown, args: { propertyId: string; startDate: string; endDate: string; excludeBookingId?: string }) {
    let result: string[] | undefined;
    let error: unknown;
    return {
      localQueryResult() { if (error) throw error; return result; },
      onUpdate(callback: () => void) {
        let active = true;
        const update = () => {
          result = liveBlocked && liveBlocked >= args.startDate && liveBlocked <= args.endDate ? [liveBlocked] : [];
          error = undefined;
          callback();
        };
        window.addEventListener("fixture-availability", update);
        client.query(_query, args).then(
          (value) => { if (active) { result = value; callback(); } },
          (reason) => { if (active) { error = reason; callback(); } },
        );
        return () => { active = false; window.removeEventListener("fixture-availability", update); };
      },
    };
  },
  async query(_query: unknown, args: { propertyId: string; startDate: string; endDate: string; excludeBookingId?: string }) {
    const name = getFunctionName(_query as Parameters<typeof getFunctionName>[0]);
    // A fixture that registers a function answers one-shot client queries too.
    const registered = queryHandlers.get(name);
    if (registered) return registered(args) as never;
    // Without registration only the calendar availability reads have a default answer.
    if (!availabilityQueries.has(name)) throw new Error(`Fixture query ${name} is not registered`);
    const requests = JSON.parse(document.body.dataset.availabilityRequests ?? "[]");
    document.body.dataset.availabilityRequests = JSON.stringify([...requests, args]);
    const key = `${args.propertyId}:${args.startDate}`;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    if (params.has("delay")) await new Promise(resolve => setTimeout(resolve, 1500));
    if (params.has("fail") && attempt === 1) throw new Error("Fixture availability unavailable");
    const blocked = params.get("blocked");
    return blocked && blocked >= args.startDate && blocked <= args.endDate ? [blocked] : [];
  },
  /** One-shot client writes: only registered mutations answer; each accepted write is counted on the page. */
  async mutation(_mutation: unknown, args: unknown) {
    const name = getFunctionName(_mutation as Parameters<typeof getFunctionName>[0]);
    const handler = mutationHandlers.get(name);
    if (!handler) throw new Error(`Fixture mutation ${name} is not registered`);
    // This endpoint uses a mutation for fresh server time and performs no write.
    if (name === "bookings/bookings:resumeGuestBooking") return await handler(args);
    document.body.dataset.submission = JSON.stringify(args);
    try {
      const result = await handler(args);
      // Only a write the handler accepted counts; a refused write booked nothing.
      document.body.dataset.writes = String(Number(document.body.dataset.writes ?? 0) + 1);
      return result;
    } finally {
      notifyFixtureStore();
    }
  },
};

export function useConvex() { return client; }
/** A registered query handler answers the whole list at once; anything else pages empty. */
export function usePaginatedQuery(query?: Parameters<typeof getFunctionName>[0], args?: unknown) {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  const handler = query && args !== "skip" ? queryHandlers.get(getFunctionName(query)) : undefined;
  const results = handler ? (handler(args as never) as unknown[]) : [];
  return { results, status: "Exhausted", isLoading: false, loadMore: () => undefined };
}

const contactOnlyIntake = { revision: intakeCatalogVersion, fields: [] };
const appointmentIntakeProfile = {
  revision: intakeCatalogVersion,
  catalog: commonAppointmentQuestions,
  baseline: appointmentBaseline("", {}),
  baselinePlacements: baselineAppointmentPlacements(commonAppointmentQuestions),
  preferences: {},
  placements: {},
};
const propertyIntakeProfile = {
  revision: intakeCatalogVersion,
  catalog: arrivalQuestionCatalog,
  baseline: arrivalBaseline,
  preferences: {},
  policy: defaultPropertyIntakePolicy,
  qualifiedScannerDocuments: [],
};

const money = { total: 2890000, currency: "THB", gross: 2890000, refunded: 0, net: 2890000, owed: 0, credit: 0, refundable: 0, refundContext: "credit",  };

function fixtureQuery(query: Parameters<typeof getFunctionName>[0], args: unknown) {
  if (args === "skip") return undefined;
  const name = getFunctionName(query);
  if (name === "bookings/bookings:getBookingTerms") return { version: "fixture-terms", cancellationPolicy: "Free cancellation." };
  // WIRE-1c: the guest switches stay off in fixtures (the footer's My trip and Google review links, My trip's Find offer).
  if (name === "bookings/tripRecovery:status") return { available: false };
  if (name === "settings/googleReviews:publicLinks") return null;
  // Picker fixtures supply their catalog through the real component's initial props.
  if (name === "services/admin:listServices" || name === "services/admin:listStaff") return undefined;
  // Unpublished intake profiles keep fixtures contact-only and the arrival register disabled.
  if (name === "services/intake:bookingFields") return contactOnlyIntake;
  if (name === "services/intake:appointmentDetails" || name === "bookings/occupantRegistration:roster") return null;
  if (name === "settings/intakeProfiles:getAppointmentDefaults") return { ...appointmentIntakeProfile, services: [], moreServices: false };
  if (name === "settings/intakeProfiles:getServiceProfile") return { ...appointmentIntakeProfile, preset: {} };
  if (name === "settings/intakeProfiles:getPropertyProfile") return propertyIntakeProfile;
  if (name === "bookings/admin:stayAppointments") return { appointments: [], complete: true };
  // Customers Phase 2: a booking with no linked guest profile.
  if (name === "bookings/guestLinks:bookingCustomer") return { customer: null, link: null, state: { customerId: null, source: null, review: false }, candidates: [], guestPhoneHint: null };
  // The signed-in person's saved calendar layout: ?calendarView= picks a saved view, else none saved.
  if (name === "settings/calendarPreferences:get") {
    const view = params.get("calendarView");
    return view ? { calendar: (args as { calendar: string }).calendar, view, updatedAt: 0 } : null;
  }
  if (name === "services/admin:listSchedule") return { staff: [], services: [], appointments: [], blocks: [], shifts: [], patternHistory: [] };
  if (name === "pos/orders:ordersForBooking") return {
    balance: { total: 28900, paid: 28900, owed: 0, refunded: 0, credit: 0 },
    activeOrder: null,
    orders: [],
    discardedOrders: [],
    refunds: [],
  };
  // W1a-2: no Stripe payment issues, so Hotel bookings shows no issues card.
  if (name === "bookings/payments/stripe:hostedPaymentIssues") return { review: [], waiting: [] };
  if (name === "bookings/admin:bookingFinancials") return {
    revision: 0, money, payments: [], refunds: [],
    hasStripePayment: false, complete: true,
  };
  if (name === "bookings/admin:findGuests" && params.has("returning")) return [{
    guestName: "Returning Guest", guestPhone: params.get("phone") ?? "0812345678",
    guestEmail: "returning@example.com", stays: 2, lastCheckIn: "2025-01-30",
  }];
  if (name === "bookings/admin:quoteBookingEdit") {
    // The stay's stored price, or 7,000 a night once its dates change.
    const { checkIn, checkOut } = args as { checkIn: string; checkOut: string };
    if (checkIn === "2025-01-30" && checkOut === "2025-02-03") return { subtotal: 3400000, discountAmount: 510000, total: 2890000, currency: "THB", promotion: null, couponRemoved: false, repriced: false };
    const total = 700000 * Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000);
    return { subtotal: total, discountAmount: 0, total, currency: "THB", promotion: null, couponRemoved: false, repriced: true };
  }
  if (name === "bookings/admin:getForAdmin") return {
    _id: "booking-id", createdAt: 1738231200000, propertyId: "pool-id", guestName: "Historical Guest", guestPhone: "0812345678",
    checkIn: "2025-01-30", checkOut: "2025-02-03", guests: 2, nights: 4,
    subtotal: 34000, discountAmount: 5100, total: 28900, owed: 0, currency: "THB",
    status: "completed", paymentStatus: "paid", amountPaid: 28900, source: "admin",
    propertyName: "Tideglass Pool Residence", hasStripePayment: false, checkoutLive: false,
    revision: 0, propertyStatus: "active", priceOverride: null, money, historical: true,
    guestEmailsOff: true, confirmationEmailed: false, notifyByDefault: false,
    // Release 3a: a tracked web booking whose first link differs from its last (marketing.html?mode=source).
    ...(params.has("marketing") ? { source: "web", marketingAttribution: {
      model: "last_touch_30d@1", evidence: "tracked", sessionId: "s2", capturedAt: 1738231200000,
      last: { linkId: "l1", slug: "f1", campaignId: "c1", campaignName: "November escape · Facebook ads", source: "facebook", medium: "paid_social", entry: "link", placement: "Beach villa carousel, second card", sessionId: "s2", touchedAt: 1738224000000 },
      first: { linkId: "l2", slug: "q1", campaignId: "c2", campaignName: "Lobby QR", source: "print", medium: "qr", entry: "qr", sessionId: "s1", touchedAt: 1737964800000 },
    } } : {}),
  };
  // WIRE-1d: the remember-me switch stays off in fixtures (the booking form's tick, the privacy page's section).
  if (name === "settings/guestPayments:publicSwitches") return { rememberGuestDetails: false };
  return [];
}
export function useConvexAuth() { return { isLoading: false, isAuthenticated: true }; }
/** Always connected: the fixture has no socket to drop. */
export function useConvexConnectionState() { return { isWebSocketConnected: true, hasEverConnected: true }; }
export function useQuery(query: Parameters<typeof getFunctionName>[0], args: unknown) {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  const handler = args === "skip" ? undefined : queryHandlers.get(getFunctionName(query));
  return handler ? handler(args) : fixtureQuery(query, args);
}
export function useQueries(requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: unknown }>) {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  return Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
    const handler = queryHandlers.get(getFunctionName(query));
    try {
      return [key, handler ? handler(args) : fixtureQuery(query, args)];
    } catch (error) {
      return [key, error];
    }
  }));
}
export function useMutation(mutation?: Parameters<typeof getFunctionName>[0]) {
  const handler = mutation ? mutationHandlers.get(getFunctionName(mutation)) : undefined;
  if (handler) return async (args: unknown) => {
    document.body.dataset.submission = JSON.stringify(args);
    try {
      return await handler(args);
    } finally {
      notifyFixtureStore();
    }
  };
  return async (args: unknown) => {
    document.body.dataset.submission = JSON.stringify(args);
    window.dispatchEvent(new CustomEvent("fixture-mutation", { detail: args }));
    return "fixture-booking";
  };
}
export function useAction(action: Parameters<typeof getFunctionName>[0]) {
  const handler = actionHandlers.get(getFunctionName(action));
  return useCallback(async (args: unknown) => handler ? handler(args) : null, [handler]);
}
