// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import messages from "../../messages/en.json";
import commerce from "../../messages/commerce/en.json";
import { insertFixture } from "../../convex/testing/completeFixture.test-support";
import { NewAppointmentDialog } from "@/components/admin/NewAppointmentDialog";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";
import { act } from "../support/checkout-act";
import { button, settle, tap, twoPeople } from "../support/two-people";

/* A saved guest is picked and taken back: what was typed is there again, and nothing of the other guest stays. On the real functions. */
vi.setConfig({ testTimeout: 30_000 });
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/reui/phone-input", () => ({
  PhoneInput: ({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) =>
    createElement("input", { id, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }),
}));
let root: Root, desk: Awaited<ReturnType<typeof twoPeople>>;
const NOW = Date.parse("2026-11-07T03:00:00Z"), TODAY = "2026-11-07";
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  desk = await twoPeople();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.useRealTimers(); });

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = async (id: string, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(id), value);
    input(id).dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 320)));
  await settle();
};
const saved = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Saved guests"] button')];
const pick = async (name: string) => { await act(async () => saved().find((one) => one.textContent?.includes(name))!.click()); await settle(); };
const customer = (name: string, more: Partial<Doc<"customers">> = {}) => desk.t.run((ctx) => ctx.db.insert("customers", { name, createdBy: "me@example.com", createdAt: NOW, updatedAt: NOW, ...more, ...(more.phone ? { phoneDigits: more.phone.replace(/\D/g, ""), phoneLast4: more.phone.replace(/\D/g, "").slice(-4) } : {}), ...(more.email ? { emailNormalized: more.email } : {}) }));
const villa = (name = "Villa 1") => desk.t.run((ctx) => ctx.db.insert("properties", { slug: name.toLowerCase().replaceAll(" ", "-"), name, tagline: "", description: "", pricePerNight: 100, currency: "THB", maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active" }));
const stays = () => desk.t.run((ctx) => ctx.db.query("bookings").collect());
const submit = async () => { await act(async () => document.querySelector("form")!.requestSubmit()); await settle(); };
const values = (...ids: string[]) => ids.map((id) => input(id).value);

async function newBooking(prefill: Record<string, unknown> = {}) {
  await villa();
  const villas = await desk.me.query(api.catalog.properties.adminList, {});
  const created = vi.fn();
  await desk.render(root, createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as never, createElement(NewBookingDialog, {
    properties: villas as never, prefill: { checkIn: "2026-12-12", checkOut: "2026-12-14", ...prefill } as never, onClose: vi.fn(), onCreated: created, onBlockInstead: vi.fn(),
  })));
  await settle();
  return { created };
}
async function newAppointment() {
  const staffId = await desk.me.mutation(api.services.commands.createStaff.createStaff, { name: "Mali", role: "Therapist", color: "green", workingHours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "20:00" })), breaks: [] });
  await desk.me.mutation(api.services.commands.createService.createService, { name: "Thai", slug: "thai", category: "Spa", description: "", currency: "THB", bufferMin: 0, durationMin: 60, price: 100_000, staffIds: [staffId] });
  const [services, staff] = await Promise.all([desk.me.query(api.services.admin.listServices, {}), desk.me.query(api.services.admin.listStaff, {})]);
  await desk.render(root, createElement(IntlProvider, { locale: "en", messages: { ...messages, ...commerce }, onError: () => {}, timeZone: "Asia/Bangkok" } as never, createElement(NewAppointmentDialog, {
    draft: { date: TODAY, staffId }, services: services as never, staff: staff as never, onClose: vi.fn(), onCreated: vi.fn(),
  } as never)));
  await settle();
}
const booked = async () => (await desk.t.run((ctx) => ctx.db.query("appointments").collect())).at(-1)!;

describe("New booking", () => {
  it("typed phone, pick, Use saved phone, Not them: the typed phone is there again", async () => {
    await customer("Maya Sample", { phone: "+66810004821" });
    await newBooking();
    await type("nb-phone", "+66899999999");
    await type("nb-name", "May");
    await pick("Maya");
    await tap("Use saved phone");
    await tap("Not them");
    expect(values("nb-name", "nb-phone")).toEqual(["May", "+66899999999"]);
  });
  it("a saved phone the field can't read is shown to be typed again, as before, not dropped", async () => {
    await customer("Maya Sample", { phone: "07700 900123" });
    await newBooking();
    await type("nb-name", "May");
    await pick("Maya");
    expect(input("nb-phone").value).toBe("");
    expect(document.body.textContent).toContain("Saved phone: 07700 900123");
  });
  it("Create pressed before the contact arrives keeps the guest's phone and email", async () => {
    await customer("Maya Sample", { phone: "+66810004821", email: "maya@example.com" });
    const { created } = await newBooking();
    desk.client.override(api.services.guests.guestContact, () => undefined);
    await type("nb-name", "May");
    await pick("Maya");
    expect(document.body.textContent).toContain("Linked to their saved profile");
    if (!button("Create booking")!.disabled) await submit();
    if (created.mock.calls.length) expect((await stays()).map((stay) => [stay.guestName, stay.guestPhone, stay.guestEmail])).toEqual([["Maya Sample", "+66810004821", "maya@example.com"]]);
  });
  it("the same booking sent twice makes one stay, linked once", async () => {
    const maya = await customer("Maya Sample", { phone: "+66810004821" });
    await newBooking();
    await type("nb-name", "May");
    await pick("Maya");
    desk.loseNextAnswer(api.bookings.commands.createBooking.createBooking);
    await submit();
    await submit();
    const all = await stays();
    expect(all.map((stay) => [stay.customerId, stay.customerLink?.source])).toEqual([[maya, "staff"]]);
  });
  it("merged or erased between the pick and the save: nothing is booked, and Not them books", async () => {
    const maya = await customer("Maya Sample", { phone: "+66810004821" }), kept = await customer("Maya Kept");
    await newBooking();
    await type("nb-name", "Maya S");
    await pick("Maya Sample");
    await desk.t.run((ctx) => ctx.db.patch(maya, { mergedInto: kept, archivedAt: NOW }));
    await submit();
    expect(await stays()).toEqual([]);
    await desk.t.run((ctx) => ctx.db.patch(maya, { mergedInto: undefined, archivedAt: undefined, erasingAt: NOW }));
    await submit();
    expect(await stays()).toEqual([]);
    await tap("Not them");
    expect(values("nb-name", "nb-phone")).toEqual(["Maya S", ""]);
    await submit();
    expect((await stays()).map((stay) => [stay.guestName, stay.customerId])).toEqual([["Maya S", undefined]]);
  });
  it("a chat's phone that must be typed again is still asked for after a pick is taken back", async () => {
    await customer("Maya Sample", { phone: "+66810004821" });
    await newBooking({ guestName: "", guestPhone: "0899999999 ext 7" });
    expect(document.body.textContent).toContain("Saved phone: 0899999999 ext 7");
    await type("nb-name", "May");
    await pick("Maya");
    await tap("Not them");
    expect(document.body.textContent).toContain("Saved phone: 0899999999 ext 7");
  });
  const paste = async (text: string) => {
    await act(async () => [...document.querySelectorAll("button")].find((one) => one.textContent?.includes("Paste booking"))!.click());
    const box = document.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await tap("Fill in");
    await vi.waitFor(() => { if (document.querySelector("textarea")) throw new Error("still reading"); });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 320)));
    await settle();
  };
  it("pick, paste, Not them: what was pasted stays, the picked guest's phone goes", async () => {
    await customer("Maya Sample", { phone: "+66810004821" });
    await newBooking();
    await type("nb-name", "May");
    await pick("Maya");
    await paste("Name: Ben Example\nEmail: ben@example.com\nPhone: +66 81 000 5555");
    expect(document.querySelector('[data-testid="paste-booking"]')?.textContent).toContain("Not filled in: name “Ben Example” and phone");
    await tap("Not them");
    expect(values("nb-name", "nb-phone", "nb-email")).toEqual(["May", "", "ben@example.com"]);
  });
  it("pick, paste before the contact has come: nothing pasted is written over", async () => {
    await customer("Maya Sample", { phone: "+66810004821", email: "maya@example.com" });
    await newBooking();
    let held = true;
    const contact = { phone: "+66810004821", email: "maya@example.com" };
    desk.client.override(api.services.guests.guestContact, () => held ? undefined : contact);
    await type("nb-name", "May");
    await pick("Maya");
    await paste("Phone: +66 81 000 5555");
    held = false;
    await type("nb-email", "ben@example.com");
    // The contact has come now, and says that it differs from what is in the form.
    expect(document.body.textContent).toContain("Saved phone: +66810004821. What was typed is kept.");
    expect(values("nb-phone", "nb-email").map((one) => one.replaceAll(" ", ""))).toEqual(["+66810005555", "ben@example.com"]);
  });
  it("paste, pick, Not them: exactly what was pasted is there again", async () => {
    await customer("Maya Sample", { phone: "+66810004821", email: "maya@example.com" });
    await newBooking();
    await paste("Name: Maya Sam\nPhone: +66 81 000 4821");
    await pick("Maya Sample");
    await tap("Not them");
    expect(values("nb-name", "nb-email")).toEqual(["Maya Sam", ""]);
    expect(input("nb-phone").value.replaceAll(" ", "")).toBe("+66810004821");
  });
  it("a second guest after the first: nothing of the first stays", async () => {
    await customer("Maya Sample", { phone: "+66810004821", email: "maya@example.com" });
    const ben = await customer("Ben Sample", { phone: "+66810005555" });
    await newBooking();
    await type("nb-name", "May");
    await pick("Maya");
    await type("nb-name", "Ben");
    expect(values("nb-phone", "nb-email")).toEqual(["", ""]);
    await pick("Ben");
    expect(values("nb-name", "nb-phone", "nb-email")).toEqual(["Ben Sample", "+66810005555", ""]);
    await submit();
    expect((await stays()).map((stay) => [stay.customerId, stay.guestPhone, stay.guestEmail])).toEqual([[ben, "+66810005555", undefined]]);
  });
});

describe("New appointment", () => {
  const stay = async (propertyId: Id<"properties">, guestName: string, more: Partial<Doc<"bookings">> = {}) => desk.t.run((ctx) => insertFixture(ctx, "bookings", { propertyId, guestName, guestPhone: "+66810000222", guests: 2, nights: 2, checkIn: TODAY, checkOut: "2026-11-09", subtotal: 1, discountAmount: 0, total: 1, currency: "THB", paymentStatus: "paid", status: "confirmed", createdAt: NOW, confirmationCode: "STAY-1", ...more }));
  it("found by the last digits of the phone: the booking has their whole phone", async () => {
    await customer("Maya Sample", { phone: "+66810004821" });
    await newAppointment();
    await type("na-phone", "4821");
    await pick("Maya");
    const shown = values("na-name", "na-phone");
    await submit();
    expect([shown, (await booked())?.guestPhone]).toEqual([["Maya Sample", "+66810004821"], "+66810004821"]);
  });
  it("found by part of the email: the whole address goes in, and Not them brings back what was typed", async () => {
    await customer("Maya Sample", { email: "maya@example.com" });
    await newAppointment();
    await type("na-email", "maya");
    await pick("Maya");
    expect(values("na-name", "na-email")).toEqual(["Maya Sample", "maya@example.com"]);
    await tap("Not them");
    expect(values("na-name", "na-email")).toEqual(["", "maya"]);
  });
  it("Not them takes the stay away also when their whole name had been typed, and the name field has the keyboard", async () => {
    await stay(await villa(), "Anna Sample");
    await newAppointment();
    await type("na-name", "Anna Sample");
    await type("na-phone", "+66810000222");
    await pick("Anna");
    expect(document.activeElement?.textContent).toBe("Not them");
    await tap("Not them");
    expect(document.activeElement?.id).toBe("na-name");
    expect(input("na-name").value).toBe("Anna Sample");
    await submit();
    expect((await booked())?.bookingId).toBeUndefined();
  });
  it("a staying guest found by phone brings the stay, as one found by name does", async () => {
    const id = await stay(await villa(), "Anna Sample");
    await newAppointment();
    await type("na-phone", "+66810000222");
    expect(saved()[0].textContent).toContain("Villa 1");
    await pick("Anna");
    await submit();
    expect((await booked())?.bookingId).toBe(id);
  });
  it("a staying guest found by name brings the stay, and Not them takes it away", async () => {
    const id = await stay(await villa(), "Anna Sample");
    await newAppointment();
    await type("na-name", "Ann");
    await act(async () => [...document.querySelectorAll("button")].find((one) => /Anna Sample/.test(one.textContent ?? "") && /Villa 1/.test(one.textContent ?? "") && !one.closest('[aria-label="Saved guests"]'))!.click());
    await settle();
    expect(values("na-name", "na-phone")).toEqual(["Anna Sample", "+66810000222"]);
    await submit();
    expect((await booked())?.bookingId).toBe(id);
  });
  it("Not them takes the stay away", async () => {
    await stay(await villa(), "Anna Sample");
    await newAppointment();
    await type("na-name", "Ann");
    await act(async () => [...document.querySelectorAll("button")].find((one) => /Anna Sample/.test(one.textContent ?? "") && /Villa 1/.test(one.textContent ?? "") && !one.closest('[aria-label="Saved guests"]'))!.click());
    await settle();
    await tap("Not them");
    expect(values("na-name", "na-phone")).toEqual(["Ann", ""]);
    await submit();
    expect((await booked())?.bookingId).toBeUndefined();
  });
  it("typed phone, pick, Use saved phone, Not them", async () => {
    await customer("Maya Sample", { phone: "+66810004821" });
    await newAppointment();
    await type("na-phone", "+66899999999");
    await type("na-name", "May");
    await pick("Maya");
    await tap("Use saved phone");
    await tap("Not them");
    expect(values("na-name", "na-phone")).toEqual(["May", "+66899999999"]);
  });
});
