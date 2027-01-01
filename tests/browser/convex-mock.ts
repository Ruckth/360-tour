// Browser-only fixtures: no backend connection or writes.
import { getFunctionName, makeFunctionReference } from "convex/server";
import { APPS, configFrom } from "convex/shared/notifications/types";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";
import { createContext, createElement, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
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
/** `?late=300`: the first answer to each new question takes this long, as on a real line. After that it is there, as a subscription is. */
const late = Number(new URLSearchParams(location.search).get("late"));
const known = new Map<string, boolean>();
const answeredLate = (name: string, handler: Handler): Handler => !late ? handler : (args) => {
  const question = `${name} ${JSON.stringify(args)}`;
  if (known.get(question)) return handler(args);
  if (!known.has(question)) {
    known.set(question, false);
    setTimeout(() => { known.set(question, true); notifyFixtureStore(); }, late);
  }
  return undefined;
};
export function registerFixtureFunctions(handlers: { queries?: Record<string, Handler>; mutations?: Record<string, Handler>; actions?: Record<string, Handler> }) {
  for (const [name, handler] of Object.entries(handlers.queries ?? {})) queryHandlers.set(name, answeredLate(name, handler));
  for (const [name, handler] of Object.entries(handlers.mutations ?? {})) mutationHandlers.set(name, handler);
  for (const [name, handler] of Object.entries(handlers.actions ?? {})) actionHandlers.set(name, handler);
}
/**
 * A whole fixture database behind the page (checkout-transport): the functions it `handles` are read
 * from its cache (undefined while the first read loads, a failed read thrown) and written through it.
 * A function a fixture registers itself still answers first.
 */
type FixtureBackend = {
  handles: (name: string) => boolean;
  read: (name: string, args: Record<string, unknown>) => unknown;
  write: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Told of every read on screen, until the returned function is called: over a slow line (`?net=`) one nobody watches is forgotten. */
  watch?: (name: string, args: Record<string, unknown>) => () => void;
  /** A one-off question over a slow line: always asked again, unless the page has that answer on screen. */
  once?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};
let fixtureBackend: FixtureBackend | undefined;
export function registerFixtureBackend(backend: FixtureBackend) {
  fixtureBackend = backend;
}
/** A client a page provides (the checkout preview's canned one): it answers every function the fixture doesn't register. */
type ProvidedClient = {
  watchQuery(query: unknown, args: unknown): { localQueryResult(): unknown };
  mutation(mutation: unknown, args: unknown): Promise<unknown>;
};
const Provided = createContext<ProvidedClient | null>(null);
export function ConvexProvider({ client, children }: { client: ProvidedClient; children?: ReactNode }) {
  return createElement(Provided.Provider, { value: client }, children);
}
const fromClient = (client: ProvidedClient): FixtureBackend => ({
  handles: () => true,
  read: (name, args) => client.watchQuery(makeFunctionReference<"query">(name), args).localQueryResult(),
  write: (name, args) => client.mutation(makeFunctionReference<"mutation">(name), args),
});
const backendFor = (name: string, registered: Map<string, Handler>, provided?: ProvidedClient | null) =>
  registered.has(name) ? undefined : provided ? fromClient(provided) : fixtureBackend?.handles(name) ? fixtureBackend : undefined;
/** While a component is on screen its reads are watched, as the real client's subscriptions are. */
function useWatched(reads: [name: string, args: unknown][]) {
  const key = JSON.stringify(reads.filter(([, args]) => args !== "skip"));
  useEffect(() => {
    const ends = fixtureBackend?.watch ? (JSON.parse(key) as [string, Record<string, unknown>][]).map(([name, args]) => fixtureBackend!.watch!(name, args)) : [];
    return () => ends.forEach((end) => end());
  }, [key]);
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
/** The real client tells one paged list from another by an id beside the cursor; `usePaginatedQuery` below asks without. */
const withoutPageId = (args: unknown) => {
  const { paginationOpts } = args as { paginationOpts?: { numItems: number; cursor: string | null } };
  // In its own place: the fixture knows a question by its text.
  return paginationOpts ? { ...args as Record<string, unknown>, paginationOpts: { numItems: paginationOpts.numItems, cursor: paginationOpts.cursor } } : args as Record<string, unknown>;
};
/** Reads and writes as the page does. */
export const client = {
  /** As the real client: asks now, and holds the answer for five seconds (or as long as asked). */
  prewarmQuery({ query, args = {}, extendSubscriptionFor = 5_000 }: { query: Parameters<typeof getFunctionName>[0]; args?: Record<string, unknown>; extendSubscriptionFor?: number }) {
    const name = getFunctionName(query), backend = backendFor(name, queryHandlers);
    if (!backend) {
      if (late) void queryHandlers.get(name)?.(args);
      return;
    }
    try { backend.read(name, args); } catch { /* the page that asks says so */ }
    const end = backend.watch?.(name, args);
    if (end) setTimeout(end, extendSubscriptionFor);
  },
  /** Never connected, so what the 360 tour reads live stays unconfirmed. */
  connectionState: () => ({ isWebSocketConnected: false, connectionCount: 0 }),
  subscribeToConnectionState: () => () => {},
  watchQuery(_query: unknown, asked: { propertyId: string; startDate: string; endDate: string; excludeBookingId?: string }) {
    const args = withoutPageId(asked) as typeof asked;
    const named = getFunctionName(_query as Parameters<typeof getFunctionName>[0]), database = backendFor(named, queryHandlers);
    // A read of the fixture database, held while somebody listens (kept-queries.tsx).
    if (database) return {
      localQueryResult: () => database.read(named, args) as never,
      onUpdate(callback: () => void) {
        // The real client asks as it subscribes; a refusal is for who looks at the answer.
        try { database.read(named, args); } catch { /* localQueryResult throws it */ }
        const end = database.watch?.(named, args), stop = subscribeStore(callback);
        return () => { stop(); end?.(); };
      },
    };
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
    const backend = backendFor(name, queryHandlers);
    if (backend?.once) return await backend.once(name, args) as never;
    if (backend) {
      // A one-shot read: wait for the cached answer.
      for (;;) {
        const value = backend.read(name, args);
        if (value !== undefined) return value as never;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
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
    const backend = backendFor(name, mutationHandlers);
    if (backend) return await backend.write(name, args as Record<string, unknown>);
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

export function useConvex() { return useContext(Provided) ?? client; }
type Page = { page: unknown[]; isDone: boolean; continueCursor: string };
/**
 * A registered query handler answers the whole list at once; the fixture database pages as Convex
 * does (cursor by cursor, loading while a page is read); anything else pages empty.
 */
export function usePaginatedQuery(query?: Parameters<typeof getFunctionName>[0], args?: unknown, options?: { initialNumItems: number }) {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  const name = query ? getFunctionName(query) : "";
  const key = JSON.stringify([name, args]);
  const [state, setState] = useState({ key, pages: [{ cursor: null as string | null, numItems: options?.initialNumItems ?? 20 }] });
  const provided = useContext(Provided);
  const backend = query ? backendFor(name, queryHandlers, provided) : undefined;
  const asked = state.key === key ? state.pages : [{ cursor: null, numItems: options?.initialNumItems ?? 20 }];
  useWatched(!backend || args === "skip" ? [] : asked.map(({ cursor, numItems }) => [name, { ...(args as object), paginationOpts: { numItems, cursor } }]));
  if (!backend) {
    const handler = query && args !== "skip" ? queryHandlers.get(name) : undefined;
    const results = handler ? (handler(args as never) as unknown[] | undefined) : [];
    // `?late=`: not there yet.
    return results ? { results, status: "Exhausted", isLoading: false, loadMore: () => undefined } : { results: [], status: "LoadingFirstPage", isLoading: true, loadMore: () => undefined };
  }
  if (args === "skip") return { results: [], status: "LoadingFirstPage", isLoading: true, loadMore: () => undefined };
  const requested = asked;
  const pages = requested.map(({ cursor, numItems }) => backend.read(name, { ...(args as object), paginationOpts: { numItems, cursor } }) as Page | undefined);
  const loaded = pages.filter((page): page is Page => page !== undefined);
  const last = pages.at(-1);
  const status = last === undefined ? (pages.length === 1 ? "LoadingFirstPage" : "LoadingMore") : last.isDone ? "Exhausted" : "CanLoadMore";
  return {
    results: loaded.flatMap((page) => page.page),
    status,
    isLoading: last === undefined,
    loadMore: (numItems: number) => {
      if (last && !last.isDone) setState({ key, pages: [...requested, { cursor: last.continueCursor, numItems }] });
    },
  };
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
};

const money = { total: 2890000, currency: "THB", gross: 2890000, refunded: 0, net: 2890000, owed: 0, credit: 0, refundable: 0, refundContext: "credit",  };

function fixtureQuery(query: Parameters<typeof getFunctionName>[0], args: unknown) {
  if (args === "skip") return undefined;
  const name = getFunctionName(query);
  if (name === "bookings/bookings:getBookingTerms") return { version: "fixture-terms", cancellationPolicy: "Free cancellation." };
  // Guest messages are off in fixtures, so a change dialog has nobody to name, as today.
  if (name.startsWith("notifications/admin:before")) return null;
  // WIRE-1c: the guest switches stay off in fixtures (the footer's My trip and Google review links, My trip's Find offer).
  if (name === "bookings/tripRecovery:status") return { available: false };
  if (name === "settings/googleReviews:publicLinks") return null;
  // Marketing where staff are: no review link saved, nothing to share or find, nothing due on Today.
  if (name === "settings/googleReviews:reviewRequestLink") return null;
  if (name === "marketing/touchpoints:shareables") return { coupons: [], links: [] };
  if (name === "marketing/touchpoints:search") return { coupons: [], links: [], campaigns: [] };
  if (name === "marketing/touchpoints:todayLine") return { referralsToDecide: 0, referralsCapped: false, couponsEnding: 0, couponsCapped: false };
  // Picker fixtures supply their catalog through the real component's initial props.
  if (name === "services/admin:listServices" || name === "services/admin:listStaff") return undefined;
  // Unpublished intake profiles keep fixtures contact-only and the arrival register disabled.
  if (name === "services/intake:bookingFields") return contactOnlyIntake;
  if (name === "services/intake:appointmentDetails" || name === "bookings/occupantRegistration:roster") return null;
  if (name === "settings/intakeProfiles:getAppointmentDefaults") return { ...appointmentIntakeProfile, services: [], moreServices: false };
  if (name === "settings/intakeProfiles:getServiceProfile") return { ...appointmentIntakeProfile, preset: {} };
  if (name === "settings/intakeProfiles:getPropertyProfile") return propertyIntakeProfile;
  if (name === "bookings/admin:stayAppointments") return { appointments: [], spaDue: 0, complete: true };
  // Customers Phase 2: a booking with no linked guest profile.
  if (name === "bookings/guestLinks:bookingCustomer") return { customer: null, link: null, state: { customerId: null, source: null, review: false }, candidates: [], guestPhoneHint: null };
  // The signed-in person's saved calendar layout: ?calendarView= picks a saved view, else none saved.
  if (name === "settings/calendarPreferences:get") {
    const view = params.get("calendarView");
    return view ? { calendar: (args as { calendar: string }).calendar, view, updatedAt: 0 } : null;
  }
  if (name === "services/admin:listSchedule") return { staff: [], services: [], appointments: [], blocks: [], shifts: [] };
  if (name === "pos/orders:ordersForBooking") return {
    balance: { total: 28900, paid: 28900, owed: 0, refunded: 0, credit: 0 },
    activeOrder: null,
    orders: [],
    discardedOrders: [],
    refunds: [],
  };
  // W1a-2: no Stripe payment issues, so Hotel bookings shows no issues card.
  if (name === "bookings/payments/stripe:hostedPaymentIssues") return { review: [], waiting: [] };
  // WIRE-2b: no failed guest emails, so Hotel bookings shows no "Emails that did not go out" card.
  if (name === "bookings/guestEmailDelivery:failed") return [];
  if (name === "bookings/admin:bookingFinancials") return {
    revision: 0, money, payments: [], refunds: [],
    hasStripePayment: false, complete: true,
  };
  if (name === "bookings/admin:quoteStayFinal" || name === "bookings/admin:datesHeldUntil") return null;
  // ?saved-guest: one guest with a profile, phone and email, who has been here before.
  if (name === "services/guests:guestsToBook") return { stays: [], more: false, before: params.has("saved-guest") ? [{ customerId: "maya", name: "Maya Sample", contact: { kind: "phone", last4: "4821" }, last: null, sessions: [] }] : [] };
  if (name === "services/guests:guestContact") return { phone: "+66810004821", email: "maya@example.com" };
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
    subtotal: 34000, discountAmount: 5100, total: 28900, owed: 0, villaDue: 0, spaDue: 0, extrasDue: 0, extrasApart: 0, spaApart: 0, spaBooked: 0, unmarked: [], stillBooked: [], dueComplete: true, spaComplete: true, heldUntil: null, payingUntil: null, currency: "THB",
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
  // WhatsApp updates are off in fixtures; ?whatsappUpdates turns them on.
  if (name === "notifications/booking:whatsappUpdatesReady") return params.has("whatsappUpdates");
  // Guest messages were never started: the settings say so, and nothing is listed on bookings.
  if (name === "notifications/settings:get") return {
    on: false, since: null, paused: null, revision: 0, updatedAt: null, updatedBy: null,
    config: configFrom(undefined, BOOKING_RULE_DEFAULTS), apps: APPS.map((id) => ({ id, ready: id === "email", code: id === "email" ? null : "not_set_up", tells: false })), desk: true,
  };
  // No guest says a bank transfer is sent: no Today row, no count in the menu.
  if (name === "bookings/transferChecks:waiting") return { count: 0, more: false, rows: [] };
  if (name === "bookings/calendar/siteStays:today") return { clashes: [], left: [], silent: [], news: [] };
  if (name === "notifications/admin:problems") return { failed: [], unsure: [], stuck: [], held: [], more: { failed: false, unsure: false, stuck: false, held: false }, paused: false };
  // Nothing booked on the stay, no visit left open, no money to show.
  if (name === "services/admin:stayVisits") return { more: false, visits: [] };
  if (name === "services/cover:needsCover") return { rows: [], more: false };
  if (name === "services/admin:unclosedVisits") return { count: 0, more: false, since: null, days: 60 };
  if (name === "marketing/report:dayMoney") return null;
  // Nothing left of the month before.
  if (name === "marketing/monthEnd:left") return [];
  if (name === "pos/customerValue:notBackCounts") return { 3: { count: 0, more: false }, 6: { count: 0, more: false }, 12: { count: 0, more: false } };
  if (name === "notifications/whatsapp:overview") return { code: "not_set_up", keys: false, askedAt: null, readAt: null, checkedAt: null, readCode: null, missing: 0, texts: [] };
  if (name === "notifications/admin:forSubject" || name === "notifications/admin:preview") return null;
  return [];
}
export function useConvexAuth() { return { isLoading: false, isAuthenticated: true }; }
/** Connected until a spec takes the line away: `window.fixtureLine({ isWebSocketConnected: false, inflightMutations: 1 })`. */
let line = { isWebSocketConnected: true, hasEverConnected: true, hasInflightRequests: false, inflightMutations: 0, inflightActions: 0 };
Object.assign(window, { fixtureLine: (next: Partial<typeof line>) => { line = { ...line, ...next }; notifyFixtureStore(); } });
export function useConvexConnectionState() {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  return line;
}
/** As the real hook: a query called without arguments reads with `{}`. */
export function useQuery(query: Parameters<typeof getFunctionName>[0], args: unknown = {}) {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  useWatched([[getFunctionName(query), args]]);
  const backend = backendFor(getFunctionName(query), queryHandlers, useContext(Provided));
  if (backend) return args === "skip" ? undefined : backend.read(getFunctionName(query), args as Record<string, unknown>);
  const handler = args === "skip" ? undefined : queryHandlers.get(getFunctionName(query));
  return handler ? handler(args) : fixtureQuery(query, args);
}
export function useQueries(requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: unknown }>) {
  useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
  useWatched(Object.values(requests).map(({ query, args }) => [getFunctionName(query), args]));
  const provided = useContext(Provided);
  return Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
    const handler = queryHandlers.get(getFunctionName(query));
    const backend = backendFor(getFunctionName(query), queryHandlers, provided);
    try {
      return [key, backend ? backend.read(getFunctionName(query), args as Record<string, unknown>) : handler ? handler(args) : fixtureQuery(query, args)];
    } catch (error) {
      return [key, error];
    }
  }));
}
/** One function per registered mutation, as Convex's own hook returns, so an effect that depends on it runs once. */
const registeredMutations = new Map<string, (args: unknown) => Promise<unknown>>();
function registeredMutation(name: string) {
  let call = registeredMutations.get(name);
  if (!call) {
    call = async (args: unknown) => {
      document.body.dataset.submission = JSON.stringify(args);
      try {
        return await mutationHandlers.get(name)!(args);
      } finally {
        notifyFixtureStore();
      }
    };
    registeredMutations.set(name, call);
  }
  return call;
}
export function useMutation(mutation?: Parameters<typeof getFunctionName>[0]) {
  const provided = useContext(Provided);
  const name = mutation ? getFunctionName(mutation) : "";
  // One function per mutation, as Convex's own hook returns: an effect that depends on it runs once.
  const write = useCallback((args: Record<string, unknown>) => backendFor(name, mutationHandlers, provided)!.write(name, args), [name, provided]);
  if (mutation && backendFor(name, mutationHandlers, provided)) return write;
  if (mutation && mutationHandlers.has(getFunctionName(mutation))) return registeredMutation(getFunctionName(mutation));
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
