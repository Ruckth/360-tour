import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { ConnectionStrip } from "@/components/global/ConnectionStrip";
import { SiteHeader } from "@/components/global/SiteHeader";
import { resort } from "@/lib/data/resort-config";
import { addDaysIso } from "@/lib/booking/dates";
import { resortTodayIso } from "convex/shared/time";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";
import { ConvexError } from "convex/values";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import "@/app.css";

// The guest booking funnel against an in-memory villa list; availability comes from convex-mock.
const params = new URLSearchParams(location.search);
const villas = [
  { _id: "pool-id", slug: "pool-villa", name: "Tideglass Pool Residence", maxGuests: 4, pricePerNight: 850000, directDiscountPercent: 1500 },
  { _id: "garden-id", slug: "garden-suite", name: "Mossbell Garden Suite", maxGuests: 2, pricePerNight: 450000, directDiscountPercent: 1500 },
].map((villa) => ({
  ...villa, tagline: "", description: "", bedrooms: 1, bathrooms: 1, area: 60, amenities: [], tourRoomIds: [], currency: "THB",
  images: ['data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="4" height="3"%3E%3Crect width="4" height="3" fill="teal"/%3E%3C/svg%3E'],
}));
// `?ranged`: Mossbell has a price range, so its price is set by staff after the deposit.
let catalog = params.has("ranged") ? villas.map((villa) => villa.slug === "garden-suite" ? { ...villa, rangedPrice: { minimum: 450000, maximum: 600000, deposit: 100000, conditions: "Pool access changes the nightly rate." } } : villa) : villas;
const ACCOUNTS: Record<string, { name: string; email: string; phone: string }> = {
  nok: { name: "Nok Dee", email: "nok@example.com", phone: "+66812345678" }, ada: { name: "Ada Lind", email: "ada@example.com", phone: "+66899999999" },
};
window.addEventListener("fixture-sign-in", ((event: CustomEvent<string>) => {
  sessionStorage.setItem("fixture-account", event.detail);
  notifyFixtureStore();
}) as EventListener);
// Live catalog changes a spec can dispatch: `fixture-archive` removes the villa in `detail` (or every
// villa with "*"); `fixture-reprice` changes Tideglass's nightly rate.
const setCatalog = (next: typeof villas) => { catalog = next; notifyFixtureStore(); };
window.addEventListener("fixture-archive", ((event: CustomEvent<string>) => {
  setCatalog(event.detail === "*" ? [] : catalog.filter((villa) => villa.slug !== event.detail));
}) as EventListener);
window.addEventListener("fixture-reprice", () => {
  setCatalog(catalog.map((villa) => villa.slug === "pool-villa" ? { ...villa, pricePerNight: 900000 } : villa));
});
// The submit-time availability check: `?unavailable` refuses the stay, `?holdAvailability` answers
// only after the spec dispatches `fixture-release-availability`.
const released = new Promise<void>((resolve) => window.addEventListener("fixture-release-availability", () => resolve(), { once: true }));
let live = !params.has("opening");
window.addEventListener("fixture-villas-live", () => { live = true; notifyFixtureStore(); });
registerFixtureFunctions({
  queries: {
    // `?trip`: Find my trip can email a link.
    "bookings/tripRecovery:status": () => ({ available: params.has("trip") }),
    // `?opening`: the page has the server's villas, and the live list comes when the spec dispatches `fixture-villas-live`.
    "catalog/properties:list": () => live ? catalog : undefined,
    // `?compare`: the owner entered what another site asks for the same night.
    "catalog/properties:getOtaComparison": () => params.has("compare") ? { currency: "THB", pricePerNight: 850000, directDiscountPercent: 1500, rates: [{ platform: "airbnb", nightlyRate: 950000, updatedAt: Date.now() }] } : null,
    // `?allIn`: the owner confirmed that villa rates include VAT and service charge.
    "settings/settings:publicProfile": () => ({ businessName: "Auralis Cove", bookingRules: BOOKING_RULE_DEFAULTS, guestPolicy: { checkInLocal: "15:00", checkOutLocal: "11:00", cancellationText: null, newStayHoldMinutes: 30, policyRevision: 1 }, ...(params.has("allIn") ? { allInRates: true } : {}) }),
    // `?blocked=DATE`: that night is taken in Tideglass.
    "bookings/calendar/availability:getBlockedDatesByProperty": () => params.has("blocked") ? { "pool-id": [params.get("blocked")!] } : {},
    // `?signedIn`: a guest with an account; a spec changes who is signed in with `fixture-sign-in`, also over a refresh.
    "pos/guestAccount:profile": () => ACCOUNTS[sessionStorage.getItem("fixture-account") ?? (params.has("signedIn") ? "nok" : "")] ?? null,
  },
  mutations: {
    "bookings/bookings:resumeGuestBooking": ({ credential }: { credential: string }) =>
      sessionStorage.getItem("fixture-held-credential") === credential ? { bookingId: "fixture-booking", accessToken: "fixture-token" } : null,
    "bookings/bookings:create": async ({ couponCode, retryCredential }: { couponCode?: string; retryCredential: string }) => {
      if (params.has("holdAvailability")) await released;
      if (params.has("unavailable")) throw new ConvexError({ code: "stay_refused", reason: { code: "dates_unavailable" } });
      // `?couponSoldOut`: the attached code ran out between the quote and the write (nothing booked).
      if (params.has("couponSoldOut") && couponCode) throw new ConvexError({ code: "coupon_unavailable", message: "Sold out", problem: { code: "sold_out" } });
      // `?minNightsRefusal`: the write's booking rules refuse the stay with a coded reason.
      if (params.has("minNightsRefusal")) throw new ConvexError({ code: "stay_refused", reason: { code: "min_nights", minNights: 3 }, message: "Minimum stay is 3 nights." });
      // `?createError`: an unexpected backend failure with a long, untranslated message.
      if (params.has("createError")) throw new Error(`[CONVEX M(bookings/bookings:create)] Uncaught Error: ${"internal detail ".repeat(40)}`);
      // `?shrinkAfterWrite`: a live catalog update right after the write makes the form's party too big.
      if (params.has("shrinkAfterWrite")) setTimeout(() => setCatalog(catalog.map((villa) => villa.slug === "pool-villa" ? { ...villa, maxGuests: 1 } : villa)), 0);
      // `?archiveAllAfterWrite`: staff archive every villa right after the write (empty catalog).
      if (params.has("archiveAllAfterWrite")) setTimeout(() => setCatalog([]), 0);
      sessionStorage.setItem("fixture-held-credential", retryCredential);
      return { bookingId: "fixture-booking", accessToken: "fixture-token" };
    },
  },
});
// `?coupon=SPRING` quotes a code worth ฿5,000 on the two-night Tideglass stay (total ฿12,000).
if (params.has("coupon")) registerFixtureFunctions({
  queries: {
    "marketing/public:previewCoupon": ({ checkIn, checkOut }: { checkIn: string; checkOut: string }) => {
      // `?couponProblem=expired`: the code is refused when it is typed.
      if (params.has("couponProblem")) return { subtotal: 1700000, applied: "direct", couponStatus: "invalid", problem: { code: "expired", endedOn: "2026-12-02" }, directDiscount: 255000, couponDiscount: 0, capped: false, discount: 255000, total: 1445000, allocation: [] };
      const subtotal = 850000 * Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000);
      return { subtotal, applied: "coupon", couponStatus: "applied", directDiscount: subtotal * 0.15, couponDiscount: 500000, capped: false, discount: 500000, total: subtotal - 500000, allocation: [] };
    },
  },
});

// `fixture-follow`: a link on the page names the villa in `detail` (or none), and the booking page stays mounted, as in the app.
let unit = params.get("unit") ?? "pool-villa";
const followers = new Set<() => void>();
window.addEventListener("fixture-follow", ((event: CustomEvent<string>) => { unit = event.detail; for (const follow of followers) follow(); }) as EventListener);
const useUnit = () => useSyncExternalStore((follow) => { followers.add(follow); return () => { followers.delete(follow); }; }, () => unit);

// Links render as in production: a click goes through the (stalled) fixture router.
window.__fixtureProductionLinks = true;

const checkIn = addDaysIso(resortTodayIso(), 30);
const MESSAGES = { en, th, de }, lang = params.get("lang"), locale = lang === "th" || lang === "de" ? lang : "en";

// ?layout (layout suite): a long resort name in the site header.
if (layoutMode) resort.name = LONG.brand;

function Funnel() {
  return (
    <BookingFunnel
      villas={params.has("opening") ? villas.map((villa) => ({ ...villa, id: villa.slug, source: "live" as const })) : null}
      initialProperty={useUnit()}
      // `?checkin=` and `?checkout=`: the dates a shared link names.
      initialCheckIn={params.get("checkin") ?? (params.has("noDates") ? "" : checkIn)}
      initialCheckOut={params.get("checkout") ?? (params.has("noDates") ? "" : addDaysIso(checkIn, 2))}
      initialCoupon={params.get("coupon") ?? ""}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={locale} timeZone="Asia/Bangkok" messages={MESSAGES[locale]}>
    {params.has("header") ? <SiteHeader /> : null}
    <Funnel />
    <ConnectionStrip />
    {/* `?fixedControl`: a page control fixed beside the action bar, outside the funnel (like the chat launcher). */}
    {params.has("fixedControl") ? <button type="button" className="fixed bottom-4 right-4 z-50 h-12 rounded-full bg-gold px-4">Fixed control</button> : null}
  </IntlProvider>,
);
