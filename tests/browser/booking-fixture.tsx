import { AdminBookingsView } from "@/components/admin/AdminBookingsView";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { BookingRangePicker } from "@/components/booking/BookingDatePicker";
import { BookingSheet } from "@/components/admin/BookingSheet";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useState } from "react";
import { NewAppointmentDialog } from "@/components/admin/NewAppointmentDialog";
import { VillaPicker } from "@/components/admin/VillaPicker";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import commerceEn from "../../messages/commerce/en.json";
import commerceTh from "../../messages/commerce/th.json";
import { addDaysIso, dateToIso } from "@/lib/booking/dates";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";
import type { AdminProperty } from "@/components/admin/admin-bookings-shared";
import type { Doc, Id } from "convex/_generated/dataModel";
import "@/app.css";

const params = new URLSearchParams(location.search);
const photo = params.has("broken")
  ? "/missing-photo.jpg"
  : 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="100" height="100"%3E%3Crect width="100" height="100" fill="teal"/%3E%3C/svg%3E';

const properties: AdminProperty[] = [
  {
    _id: "pool-id" as Id<"properties">,
    slug: "pool-villa",
    name: "Tideglass Pool Residence",
    imageUrl: photo,
    maxGuests: 6,
    status: "active",
    pricePerNight: 850000,
    currency: "THB",
    directDiscountPercent: 1500,
  },
  {
    _id: "garden-id" as Id<"properties">,
    slug: "garden-villa",
    name: "Garden Villa",
    maxGuests: 4,
    status: "active",
    pricePerNight: 420000,
    currency: "THB",
    directDiscountPercent: 0,
  },
];
const services: Doc<"services">[] = Array.from({ length: 30 }, (_, index) => ({
  _id: `service-${index}` as Id<"services">,
  _creationTime: 0,
  createdAt: 0,
  updatedAt: 0,
  slug: `service-${index}`,
  description: "",
  name: index === 0 ? "Thai Massage" : `Yoga ${String(index).padStart(2, "0")}`,
  category: index === 0 ? "Massage" : "Wellness",
  durationMin: 60,
  bufferMin: 0,
  price: 100000,
  currency: "THB",
  staffIds: [],
  status: "active",
  imageUrl: index === 0 ? photo : undefined,
}));

if (params.get("mode") === "service") registerFixtureFunctions({
  queries: {
    "services/admin:findOpenSlots": () => [],
    "services/admin:findNextOpenSlot": ({ afterDate }: { afterDate: string }) => ({
      slot: null,
      from: addDaysIso(afterDate, 1),
      through: addDaysIso(afterDate, 14),
    }),
  },
});

// ?mode=edit&whatsappUpdates: a guest who said yes to WhatsApp on the booking page; staff can remove it and record a new one.
let whatsappSaid = { is: "yes", at: Date.UTC(2025, 0, 8, 5), byGuest: true, ofStay: false };
if (params.has("whatsappUpdates")) registerFixtureFunctions({
  queries: { "notifications/booking:whatsappSaid": () => whatsappSaid },
  mutations: { "bookings/commands/setWhatsappUpdates:setWhatsappUpdates": ({ on }: { on: boolean }) => { whatsappSaid = { is: on ? "yes" : "no", at: Date.UTC(2025, 0, 9, 5), byGuest: false, ofStay: false }; } },
});

/*
 * ?mode=edit&stay=<scenario>: a stay of four nights, 30 Jan to 3 Feb 2025, that is changing or leaving.
 *   rate    booked at ฿8,500 a night, the villa now costs ฿9,500
 *   custom  a price of ฿42,000 agreed for the whole stay
 *   owing   checked in, ฿27,000 of the villa and ฿2,400 of spa still to pay
 *   unmarked  checked in and paid, a massage of the day before still marked booked, one today for later
 *   ahead   as owing, with ฿900 of the spa still booked for today and a facial of tomorrow on the open bill
 *   held    booked on the website and not paid, the dates are held until 12:32
 *   paying  the same with a payment the guest started
 *   final   a price range with its deposit paid and a code, waiting for the final nightly rate; above ฿10,500 the direct price beats the code
 *   extras  breakfast on the stay's bill not paid yet, a pick-up already paid, dinner a company pays, and an extra this stay owes for another
 *   many    leaving with nothing known to be owed, but more open bills than are counted
 * window.fixtureNote("text") saves a note from another device.
 */
const scenario = params.get("mode") === "edit" ? params.get("stay") : null;
if (scenario) {
  const base = { total: 3400000, currency: "THB", gross: 3400000, refunded: 0, net: 3400000, owed: 0, credit: 0, refundable: 0, refundContext: "credit" };
  const range = { version: "v1", propertySlug: "pool-villa", checkIn: "2025-01-30", checkOut: "2025-02-03", nights: 4, currency: "THB", minimum: 900000, maximum: 1200000, deposit: 600000,
    minimumTotal: 3240000, maximumTotal: 4320000, dueNow: 600000, conditions: "The final rate depends on the season.", termsVersion: "1", cancellationPolicy: "Free cancellation.", directDiscountPercent: 1000, couponCode: "STAY4200" };
  const fields = {
    rate: {}, custom: { total: 4200000, subtotal: 4200000, money: { ...base, total: 4200000, gross: 4200000, net: 4200000 }, priceOverride: { total: 4200000, quotedTotal: 3400000, reason: "Long stay", by: "desk@example.com", at: 0 } },
    owing: { stayStatus: "checked_in", owed: 2700000, villaDue: 2700000, spaDue: 240000, paymentStatus: "pending", money: { ...base, gross: 700000, net: 700000, owed: 2700000 } },
    ahead: { stayStatus: "checked_in", owed: 2700000, villaDue: 2700000, spaDue: 90000, spaBooked: 90000, paymentStatus: "pending", money: { ...base, gross: 700000, net: 700000, owed: 2700000 }, stillBooked: [
      { _id: "later-id", serviceName: "Thai massage 60", start: Date.parse("2025-02-03T09:00:00Z"), due: 90000, counted: true }, { _id: "tomorrow-id", serviceName: "Facial 45", start: Date.parse("2025-02-04T03:00:00Z"), due: 120000, counted: false },
    ] },
    unmarked: { stayStatus: "checked_in", spaDue: 150000, spaBooked: 150000, unmarked: [
      { _id: "appointment-id", serviceName: "Thai massage 60", start: Date.parse("2025-02-02T08:00:00Z"), revision: 0 }, { _id: "later-id", serviceName: "Facial 45", start: Date.parse("2025-02-03T09:00:00Z"), revision: 0 },
    ] },
    held: { status: "pending", paymentStatus: "pending", owed: 3400000, villaDue: 3400000, heldUntil: Date.parse("2025-02-03T05:32:00Z"), money: { ...base, gross: 0, net: 0, owed: 3400000 } },
    paying: { status: "pending", paymentStatus: "pending", owed: 3400000, villaDue: 3400000, checkoutLive: true, heldUntil: Date.parse("2025-02-03T05:32:00Z"), payingUntil: Date.parse("2025-02-03T05:32:00Z"), money: { ...base, gross: 0, net: 0, owed: 3400000 } },
    many: { stayStatus: "checked_in", dueComplete: false, spaComplete: false },
    extras: { extrasDue: 195000, extrasForOthers: [{ orderId: "bill-12", order: "Order #12", amount: 35000 }], extras: [
      { lineId: "breakfast", orderId: "bill-12", order: "Order #12", name: "Breakfast", qty: 8, amount: 140000, paid: false, note: "One guest has a nut allergy" },
      { lineId: "dinner", orderId: "bill-13", order: "Order #13", name: "Beach dinner", qty: 2, paid: false, elsewhere: "payer", payer: "Example Travel Company", date: "2025-01-31", time: "19:00", note: "Table near the water" },
      { lineId: "flowers", orderId: "bill-14", order: "Order #14", name: "Flowers", qty: 1, amount: 20000, paid: false, onBill: "Example Travel Company" },
      { lineId: "pickup", orderId: "bill-11", order: "Order #11", name: "Airport pick-up", qty: 1, amount: 90000, paid: true, date: "2025-01-30", time: "14:30", flight: "XY 208" },
    ] },
    final: { paymentStatus: "pending", rangeOffer: range, reviewableRange: range, rangedReviewComplete: true, money: { ...base, gross: 600000, net: 600000, owed: 2640000 } },
  }[scenario]!;
  let stay = {
    _id: "booking-id", createdAt: 1737000000000, propertyId: "pool-id", guestName: "Anna Schmidt", guestPhone: "+49 151 2345 6789", guestEmail: "anna@example.com",
    checkIn: "2025-01-30", checkOut: "2025-02-03", guests: 2, nights: 4, subtotal: 3400000, discountAmount: 0, total: 3400000, owed: 0, villaDue: 0, spaDue: 0, extrasDue: 0, extrasApart: 0, extras: [] as unknown[], spaApart: 0, spaBooked: 0, unmarked: [] as { _id: string }[], stillBooked: [] as unknown[], dueComplete: true, spaComplete: true, heldUntil: null as number | null, payingUntil: null as number | null,
    currency: "THB", status: "confirmed", paymentStatus: "paid", amountPaid: base.net, source: "admin", propertyName: "Tideglass Pool Residence", hasStripePayment: false, checkoutLive: false,
    revision: 1, propertyStatus: "active", priceOverride: null as unknown, money: base, historical: true, guestEmailsOff: false, confirmationEmailed: true, notifyByDefault: false, adminNotes: "Late arrival",
    ...fields, ...("money" in fields && fields.money ? { amountPaid: fields.money.net } : {}),
  };
  const change = (next: Record<string, unknown>) => { stay = { ...stay, ...next, revision: stay.revision + 1 }; notifyFixtureStore(); };
  Object.assign(window, { fixtureNote: (adminNotes: string) => change({ adminNotes }) });
  registerFixtureFunctions({
    queries: {
      "bookings/admin:getForAdmin": () => stay,
      "bookings/admin:bookingFinancials": () => ({ revision: stay.revision, money: stay.money, payments: [], refunds: [], hasStripePayment: false, complete: true }),
      "bookings/admin:quoteBookingEdit": ({ checkIn, checkOut }: { checkIn: string; checkOut: string }) => {
        const nights = Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000), booked = Math.min(nights, 4), added = nights - booked;
        const total = booked * 850000 + added * 950000;
        const same = checkIn === "2025-01-30" && added === 0 && booked === 4;
        return { subtotal: total, discountAmount: 0, total, currency: "THB", promotion: null, couponRemoved: false, repriced: scenario === "custom" || !same,
          nights: { groups: [{ nights: booked, total: booked * 850000, added: false }, ...(added ? [{ nights: added, total: added * 950000, added: true }] : [])], rateNow: 950000 } };
      },
      "bookings/admin:quoteStayFinal": ({ rate }: { rate: number }) => {
        const subtotal = rate * 4, direct = Math.round(subtotal * 0.1), coupon = 420000 > direct ? 420000 : 0, total = subtotal - Math.max(direct, coupon);
        return { nights: 4, subtotal, discount: subtotal - total, total, currency: "THB", paid: 600000, due: total - 600000, credit: 0,
          coupon: { code: "STAY4200", amount: coupon, ...(coupon ? {} : { notUsed: { code: "direct_better" } }) } };
      },
    },
    mutations: {
      "bookings/commands/updateNotes:updateNotes": ({ notes }: { notes: string }) => change({ adminNotes: notes }),
      // Done: the visit has a price to pay now. No-show: nothing.
      "services/commands/updateAppointmentStatus:updateAppointmentStatus": ({ appointmentId, status }: { appointmentId: string; status: string }) =>
        change({ unmarked: stay.unmarked.filter((visit) => visit._id !== appointmentId), ...(status === "completed" ? { spaDue: stay.spaDue + 90000 } : {}) }),
      "bookings/commands/updateBooking:recordStayStatus": ({ status }: { status: string }) => change({ stayStatus: status === "not_checked_in" ? undefined : status }),
    },
  });
}

// Static server answers; the real hotel calendar owns selection and resort-day policy.
const nobody = { stays: [], before: [] };
const hotelData = { properties, bookings: [], dateBlocks: [], blocks: [], complete: true };
if (params.get("mode") === "hotel-calendar") registerFixtureFunctions({
  queries: {
    "bookings/admin:listCalendarProperties": () => properties,
    "settings/settings:publicProfile": () => ({ guestPolicy: { newStayHoldMinutes: 30 } }),
    // Which nights are free is the desk fixture's to answer; here a press only has to open the bar.
    "bookings/calendar/openStays:openStays": () => undefined,
    "services/guests:guestsToBook": () => nobody,
    "bookings/admin:listForAdmin": ({ propertyId }: { propertyId?: string }) => ({
      ...hotelData, properties: properties.filter((property) => !propertyId || property._id === propertyId),
    }),
  },
});

function PublicCalendarFixture() {
  const crossMonth = params.has("crossMonth");
  const [range, setRange] = useState(crossMonth
    ? { checkIn: "2025-02-27", checkOut: "2025-03-03" }
    : { checkIn: "2025-02-14", checkOut: "2025-02-17" });
  const [requestedMonth, setRequestedMonth] = useState("");
  return (
    <div data-testid="public-calendar" data-requested-month={requestedMonth}>
      <BookingRangePicker {...range} onChange={setRange}
        unavailableDates={["2025-02-15"]} isDateDisabled={() => !crossMonth}
        onMonthChange={(month) => setRequestedMonth(dateToIso(month))} />
    </div>
  );
}

function Fixture() {
  const [filter, setFilter] = useState("all");
  if (params.get("mode") === "hotel-calendar") return <ConfirmProvider><AdminBookingsView /></ConfirmProvider>;
  if (params.get("mode") === "public-calendar") return <PublicCalendarFixture />;
  if (params.get("mode") === "filter")
    return (
      <div className="p-8">
        <VillaPicker
          properties={params.has("empty") ? [] : properties}
          value={filter}
          onChange={setFilter}
          includeAll={!params.has("empty")}
          disabled={params.has("disabled")}
          compact
          className="flex-1 sm:w-48 sm:flex-none"
        />
      </div>
    );
  if (params.get("mode") === "service")
    return (
      <NewAppointmentDialog
        services={services}
        staff={[]}
        draft={{ date: "2027-11-27" }}
        onClose={() => {}}
        onCreated={() => {}}
      />
    );
  if (params.get("mode") === "edit") return <TooltipProvider><ConfirmProvider>
    <BookingSheet bookingId={"booking-id" as Id<"bookings">} properties={properties} onClose={() => {}} />
  </ConfirmProvider></TooltipProvider>;
  return (
    <NewBookingDialog
      properties={params.has("empty") ? [] : properties}
      prefill={{ checkIn: params.get("checkIn") ?? "2027-11-27", checkOut: params.get("checkOut") ?? "2027-11-30" }}
      onClose={() => {}}
      onCreated={() => {}}
      onBlockInstead={() => {}}
    />
  );
}

const locale = params.get("lang") === "th" ? "th" : "en";

createRoot(document.getElementById("root")!).render(
  <IntlProvider
    locale={locale}
    timeZone="Asia/Bangkok"
    messages={{ Booking: (locale === "th" ? th : en).Booking, ...(locale === "th" ? commerceTh : commerceEn) }}
  >
    <ConfirmProvider><Fixture /></ConfirmProvider>
  </IntlProvider>,
);
