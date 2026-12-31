import { ConvexError } from "convex/values";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { BookingSuccessClient } from "@/components/booking/BookingSuccessClient";
import { TripPage } from "@/components/trip/TripPage";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import "@/app.css";

// The two guest pages that offer "Get updates on LINE": `?page=trip` or the success page. `?offer=none`
// is a booking that offers nothing, `?offer=broken` a server that fails to say, `?fail` a code that
// can't be made, `?limit` no more today,
// `?slow` one that waits for `fixture-release`, `?linked` a booking that has a LINE already.
// `fixture-linked`: their code arrived.
const params = new URLSearchParams(location.search);
const offer = params.get("offer");
let linkedAt: number | null = params.has("linked") ? 1 : null;
window.addEventListener("fixture-linked", () => { linkedAt = (linkedAt ?? 0) + 1; notifyFixtureStore(); });
const released = new Promise<void>((resolve) => window.addEventListener("fixture-release", () => resolve(), { once: true }));
const receipts = { records: [], more: false };
const stay = { reference: "SAMPLE-1", propertyName: "Tideglass Pool Residence", checkIn: "2030-01-10", checkOut: "2030-01-12" };

registerFixtureFunctions({
  queries: {
    // `?services`: the resort has a service to offer.
    "services/publicServices:list": () => ({ page: params.has("services") ? [{ slug: "massage" }] : [], isDone: true, continueCursor: "" }),
    "notifications/lineGuest:offer": () => {
      if (offer === "broken") throw new Error("Fixture offer unavailable");
      return offer === "none" ? null : { linked: linkedAt !== null, linkedAt };
    },
    "bookings/bookings:getById": () => ({
      _id: "b1", ...stay, guests: 2, nights: 2, subtotal: 2000000, discountAmount: 0, customPrice: false, total: 2000000, currency: "THB",
      paymentStatus: "paid", status: "confirmed", payState: "paid", amountDue: 0, terms: { saved: false },
    }),
    "bookings/trip:view": () => ({
      state: "trip", ...stay, stage: "before", nights: 2, guests: 2, checkInLocal: "14:00", checkOutLocal: "12:00", awaitingPayment: false,
      money: { currency: "THB", total: 2000000, paid: 2000000, refunded: 0, net: 2000000, owed: 0, refundPending: 0 },
      terms: { saved: false }, receipts, calendarId: "sample", receiptsUntil: Date.parse("2031-01-01"),
    }),
  },
  mutations: {
    "notifications/lineGuest:makeCode": async () => {
      if (params.has("slow")) await released;
      if (params.has("limit")) throw new ConvexError({ code: "line_codes_day", message: "No more codes today." });
      if (params.has("fail")) throw new Error("Fixture code unavailable");
      return { url: "https://line.me/R/oaMessage/%40sample-resort/?LINK-SAMPLE2345", code: "LINK-SAMPLE2345" };
    },
  },
});

const locale = params.get("lang") === "th" ? "th" : "en";
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={locale} timeZone="Asia/Bangkok" messages={locale === "th" ? th : en}>
    {params.get("page") === "trip" ? <TripPage token="fixture-token" /> : <BookingSuccessClient bookingId="b1" accessToken="fixture-token" />}
  </IntlProvider>,
);
