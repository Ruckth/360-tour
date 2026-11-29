import { createRoot } from "react-dom/client";
import { IntlProvider } from "@/platform/intl";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { SiteHeader } from "@/components/global/SiteHeader";
import { addDaysIso } from "@/lib/booking/dates";
import { resortTodayIso } from "convex/shared/time";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";
import { registerFixtureFunctions } from "./convex-mock";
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
// The submit-time availability check: `?unavailable` refuses the stay, `?holdAvailability` answers
// only after the spec dispatches `fixture-release-availability`.
const released = new Promise<void>((resolve) => window.addEventListener("fixture-release-availability", () => resolve(), { once: true }));
registerFixtureFunctions({
  queries: {
    "catalog/properties:list": () => villas,
    "catalog/properties:getOtaComparison": () => null,
    "settings/settings:publicProfile": () => ({ bookingRules: BOOKING_RULE_DEFAULTS }),
    "bookings/calendar/availability:getBlockedDatesByProperty": () => ({}),
    "bookings/calendar/availability:isAvailable": async () => {
      if (params.has("holdAvailability")) await released;
      return !params.has("unavailable");
    },
  },
  mutations: {
    "bookings/bookings:create": () => ({ bookingId: "fixture-booking", accessToken: "fixture-token" }),
  },
});

const checkIn = addDaysIso(resortTodayIso(), 30);
const locale = params.get("lang") === "th" ? "th" : "en";

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={locale} timeZone="Asia/Bangkok" messages={locale === "th" ? th : en}>
    {params.has("header") ? <SiteHeader /> : null}
    <BookingFunnel
      initialProperty={params.get("unit") ?? "pool-villa"}
      initialCheckIn={params.has("noDates") ? "" : checkIn}
      initialCheckOut={params.has("noDates") ? "" : addDaysIso(checkIn, 2)}
    />
  </IntlProvider>,
);
