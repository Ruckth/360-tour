// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppointmentSheet } from "@/components/admin/AppointmentSheet";
import { NewAppointmentDialog, type AppointmentDraft } from "@/components/admin/NewAppointmentDialog";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";
import { act } from "../support/checkout-act";
import { button, settle, submit, tap, twoPeople, type } from "../support/two-people";

/* A family books massages side by side: each has the person's own name, and the bill stays with the booker. */

vi.setConfig({ testTimeout: 30_000 });
vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePageSearchParams: () => new URLSearchParams(), usePathname: () => "/admin",
}));

// The picker is a popover of photos; here its choices are plain buttons.
vi.mock("@/components/admin/VillaPicker", () => ({
  VillaPicker: ({ properties, onChange }: { properties: { _id: string; name: string }[]; onChange: (id: string) => void }) =>
    createElement("div", { "data-villas": "" }, properties.map((property) => createElement("button", { key: property._id, type: "button", onClick: () => onChange(property._id) }, property.name))),
}));

const at = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const DAY = "2027-02-01";
const PHONE = "0812345678";
let root: Root;
let desk: Awaited<ReturnType<typeof twoPeople>>;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(DAY, "09:00"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desk = await twoPeople();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function villa(therapists = ["Mali", "Nok"]) {
  const staffIds: Id<"staff">[] = [];
  for (const name of therapists) staffIds.push(await desk.me.mutation(api.services.commands.createStaff.createStaff, {
    name, role: "Therapist", color: "green", workingHours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "20:00" })), breaks: [],
  }));
  const serviceId = await desk.me.mutation(api.services.commands.createService.createService, {
    name: "Thai", slug: "thai", category: "Spa", description: "", currency: "THB", bufferMin: 0, durationMin: 60, price: 100_000, staffIds,
  });
  const bookingId = await desk.t.run(async (ctx) => {
    const propertyId = await ctx.db.insert("properties", {
      slug: "pool-villa", name: "Pool Villa", tagline: "", description: "", currency: "THB", pricePerNight: 100_000, maxGuests: 4,
      bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active",
    });
    return await ctx.db.insert("bookings", {
      propertyId, guestName: "Anna", guestPhone: PHONE, guestPhoneDigits: PHONE, checkIn: DAY, checkOut: "2027-02-05", guests: 2, nights: 4,
      subtotal: 400_000, discountAmount: 0, total: 400_000, amountPaid: 400_000, amountRefunded: 0, currency: "THB", paymentStatus: "paid",
      confirmationCode: "STAY", accessToken: "test-only", status: "confirmed", createdAt: Date.now(),
    });
  });
  const stay = { bookingId, guestName: "Anna", guestPhone: PHONE, villaName: "Pool Villa" };
  const appointments = () => desk.t.run((ctx) => ctx.db.query("appointments").take(10));
  return { serviceId, staffIds, stay, appointments };
}

const onCreated = vi.fn();
const bookSpa = async (draft: AppointmentDraft) => {
  onCreated.mockReset();
  await desk.render(root, createElement(NewAppointmentDialog, { key: Math.random(), draft, services: [], staff: [], onClose: vi.fn(), onCreated }));
  await settle();
};
const bookButton = () => button(/^Book Thai · /)!;

it("Book spa asks who it is for, offers who is already on the stay, and keeps the phone with the booker", async () => {
  const { stay, appointments } = await villa();
  await bookSpa({ date: DAY, start: at(DAY, "15:00"), stay });
  expect(document.querySelector<HTMLInputElement>("#na-who")!.value).toBe("Anna");
  await type("Who is it for?", "Ben");
  await submit();
  expect(await appointments()).toMatchObject([{ guestName: "Ben", guestPhone: PHONE, bookingId: stay.bookingId }]);
  expect(onCreated.mock.calls[0][2]).toMatchObject({ guestName: "Ben", someoneElseFree: true });

  await bookSpa({ date: DAY, start: at(DAY, "17:00"), stay });
  // The person and the therapist are named on the stay's list.
  expect(document.querySelector('[aria-label="Linked spa appointments"]')!.textContent).toMatch(/Ben · Thai · .* · (Mali|Nok) · booked/);
  await tap("Ben", document.querySelector('[aria-label="Already on this stay"]')!);
  expect(document.querySelector<HTMLInputElement>("#na-who")!.value).toBe("Ben");
});

it("another person, same time: only the name is left to type, and the free therapist is picked", async () => {
  const { serviceId, staffIds, stay, appointments } = await villa();
  await desk.me.mutation(api.services.commands.createAppointment.createAppointment, { serviceId, staffId: staffIds[0], start: at(DAY, "15:00"), guestName: "Anna", guestPhone: PHONE, bookingId: stay.bookingId });
  await bookSpa({ date: DAY, start: at(DAY, "15:00"), stay, another: { serviceId, guestPhone: PHONE } });
  expect((await appointments()).length).toBe(1);
  const who = document.querySelector<HTMLInputElement>("#na-who")!;
  expect(who.value).toBe("");
  expect(who.required).toBe(true);
  await type("Who is it for?", "Ben");
  expect(bookButton().textContent).toContain("15:00");
  await submit();
  expect((await appointments())[1]).toMatchObject({ guestName: "Ben", guestPhone: PHONE, staffId: staffIds[1], start: at(DAY, "15:00"), bookingId: stay.bookingId });
  expect(onCreated.mock.calls[0][2]).toMatchObject({ someoneElseFree: false });
});

async function sheet(therapists: string[]) {
  const seeded = await villa(therapists);
  const { appointmentId } = await desk.me.mutation(api.services.commands.createAppointment.createAppointment, {
    serviceId: seeded.serviceId, staffId: seeded.staffIds[0], start: at(DAY, "15:00"), guestName: "Anna", guestPhone: PHONE, bookingId: seeded.stay.bookingId,
  });
  const appointment = (await desk.t.run((ctx) => ctx.db.get(appointmentId)))!;
  const services = await desk.me.query(api.services.admin.listServices, {});
  const staff = await desk.me.query(api.services.admin.listStaff, {});
  const onAddPerson = vi.fn();
  await desk.render(root, createElement(AppointmentSheet, {
    appointment, services, staffById: new Map(staff.map((person) => [person._id, person])), serviceById: new Map(services.map((service) => [service._id, service])),
    onBookAgain: vi.fn(), onAddPerson, onClose: vi.fn(),
  }));
  await settle();
  await settle();
  return { ...seeded, appointment, onAddPerson };
}

it("the booking's sheet offers another person at the same time and books nothing by itself", async () => {
  const { serviceId, stay, onAddPerson, appointments } = await sheet(["Mali", "Nok"]);
  await tap("Add another person · 15:00");
  expect(onAddPerson).toHaveBeenCalledWith(expect.objectContaining({
    date: DAY, start: at(DAY, "15:00"), another: expect.objectContaining({ serviceId, guestPhone: PHONE }),
    stay: expect.objectContaining({ bookingId: stay.bookingId, villaName: "Pool Villa" }),
  }));
  expect((await appointments()).length).toBe(1);
});

it("greys it, with the reason, when nobody else is free then", async () => {
  await sheet(["Mali"]);
  expect(button("Add another person · 15:00")!.disabled).toBe(true);
  expect(document.body.textContent).toContain("Nobody else is free at that time.");
});

it("another villa, same dates: offers only the free ones, carries the guest and books nothing by itself", async () => {
  const insert = (slug: string, name: string) => desk.t.run((ctx) => ctx.db.insert("properties", {
    slug, name, tagline: "", description: "", currency: "THB", pricePerNight: 100_000, maxGuests: 4,
    bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active",
  }));
  await insert("garden", "Garden Villa");
  const sea = await insert("sea", "Sea Villa");
  await desk.t.run((ctx) => ctx.db.insert("availability", { propertyId: sea, date: "2027-02-02", status: "booked", source: "direct" }));
  const properties = await desk.t.run((ctx) => ctx.db.query("properties").take(5));
  await desk.render(root, createElement(NewBookingDialog, {
    properties, prefill: { another: true, checkIn: DAY, checkOut: "2027-02-05", guestName: "Anna", guestPhone: "+66812345678", guestEmail: "anna@example.com" },
    onClose: vi.fn(), onCreated: vi.fn(), onBlockInstead: vi.fn(),
  }));
  await settle();
  expect(document.querySelector("[data-villas]")!.textContent).toBe("Garden Villa");
  expect(button("Create booking")?.disabled ?? true).toBe(true);
  expect(document.querySelector<HTMLInputElement>("#nb-name")!.value).toBe("Anna");
  expect(document.querySelector<HTMLInputElement>("#nb-email")!.value).toBe("anna@example.com");
  expect(await desk.t.run((ctx) => ctx.db.query("bookings").take(5))).toEqual([]);
});
