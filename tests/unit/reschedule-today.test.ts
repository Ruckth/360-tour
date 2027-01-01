// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RescheduleDialog } from "@/components/admin/RescheduleDialog";
import { act } from "../support/checkout-act";
import { button, buttons, settle, tap, twoPeople } from "../support/two-people";

vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePageSearchParams: () => new URLSearchParams(), usePathname: () => "/admin",
}));

/* Moving today's massage: only times still to come, with people who do it, unless it is past work. */
vi.setConfig({ testTimeout: 30_000 });

const at = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const TODAY = "2027-02-01";
let root: Root;
let desk: Awaited<ReturnType<typeof twoPeople>>;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(TODAY, "09:30"));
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

/** Mali does Aromatherapy, Nok does not. Mali works 09:00 to `until`; the massage is booked at `start`. */
async function booked(start = at(TODAY, "14:00"), until = "18:00", nokDoesIt = false) {
  const person = (name: string) => desk.me.mutation(api.services.commands.createStaff.createStaff, {
    name, role: "Therapist", color: "green", workingHours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: until })), breaks: [],
  });
  const mali = await person("Mali");
  const nok = await person("Nok");
  const serviceId = await desk.me.mutation(api.services.commands.createService.createService, {
    name: "Aromatherapy", slug: "aroma", category: "Spa", description: "", currency: "THB", bufferMin: 0, durationMin: 60, price: 100_000, staffIds: nokDoesIt ? [mali, nok] : [mali],
  });
  const { appointmentId } = await desk.me.mutation(api.services.commands.createAppointment.createAppointment, { serviceId, staffId: mali, start, guestName: "Ann", guestPhone: "0812345678" });
  const appointment = (await desk.t.run((ctx) => ctx.db.get(appointmentId)))!;
  return { mali, nok, appointmentId, appointment, staff: await desk.me.query(api.services.admin.listStaff, {}) };
}

const open = async (seeded: Awaited<ReturnType<typeof booked>>, initial?: { start: number; staffId: Awaited<ReturnType<typeof booked>>["mali"] }) => {
  await desk.render(root, createElement(RescheduleDialog, { initial, appointment: seeded.appointment, serviceName: "Aromatherapy", staffById: new Map(seeded.staff.map((person) => [person._id, person])), onClose: vi.fn() }));
  await settle();
};
const people = () => [...document.querySelectorAll("#rs-staff [role='radio']")].map((option) => option.getAttribute("aria-label"));
const times = () => buttons().map((item) => item.textContent!.trim()).filter((text) => /^\d\d:\d\d$/.test(text));

it("offers only times from now and the people who do it, until Record past work", async () => {
  const seeded = await booked();
  const options = await desk.me.query(api.services.admin.rescheduleOptions, { appointmentId: seeded.appointmentId, date: TODAY });
  expect(options.staff.map((person) => person.name)).toEqual(["Mali"]);
  expect(options.slots.filter((slot) => slot.start < Date.now())).toEqual([]);

  await open(seeded);
  expect(people()).toEqual([expect.stringMatching(/^Mali, \d+ open$/)]);
  expect(times()[0]).toBe("09:30");

  await tap("Record past work");
  expect(times()[0]).toBe("00:00");
  expect(people().map((label) => label!.split(",")[0])).toEqual(["Mali", "Nok"]);
});

it("a day gone by is past work: everyone and every time, without pressing anything", async () => {
  const seeded = await booked();
  const options = await desk.me.query(api.services.admin.rescheduleOptions, { appointmentId: seeded.appointmentId, date: "2027-01-31" });
  expect(options.staff.map((person) => person.name)).toEqual(["Mali", "Nok"]);
  expect(options.slots).toHaveLength(96);
});

it("opens a massage that is already over as past work", async () => {
  const seeded = await booked(at(TODAY, "10:00"));
  vi.setSystemTime(at(TODAY, "13:00"));
  await open(seeded);
  expect(button("Record past work")!.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector<HTMLInputElement>("#rs-time")!.value).toBe("10:00");
});

it("a full day offers the next free time as one button", async () => {
  // Mali's shift ends at 10:30: once the massage at 09:30 is booked, today has no other start for it.
  const seeded = await booked(at(TODAY, "09:30"), "10:30");
  await open(seeded);
  expect(document.body.textContent).toContain("No other open times on this day.");
  const next = button(/^Next open: /)!;
  expect(next.textContent).toContain("09:00");
  expect(button("Confirm reschedule")!.disabled).toBe(true);
  await act(async () => next.click());
  await settle();
  expect(button("Confirm reschedule")!.disabled).toBe(false);
  await tap("Confirm reschedule");
  expect((await desk.t.run((ctx) => ctx.db.get(seeded.appointmentId)))!.start).toBe(at("2027-02-02", "09:00"));
});

it("changes the therapist of a massage already under way", async () => {
  const seeded = await booked(at(TODAY, "10:00"), "18:00", true);
  vi.setSystemTime(at(TODAY, "10:20"));
  await open(seeded);
  await act(async () => document.querySelector<HTMLElement>("#rs-staff [role='radio'][aria-label^='Nok']")!.click());
  await settle();
  expect(document.body.textContent).not.toContain("has passed");
  expect(times()[0]).toBe("10:00");
  await tap("Confirm reschedule");
  const stored = (await desk.t.run((ctx) => ctx.db.get(seeded.appointmentId)))!;
  expect([stored.staffId, stored.start]).toEqual([seeded.nok, at(TODAY, "10:00")]);
});

it("a time that has passed, not yet over, can still be recorded as past work", async () => {
  const seeded = await booked();
  await open(seeded, { start: at(TODAY, "09:00"), staffId: seeded.mali });
  expect(document.body.textContent).toContain("09:00 has passed. Pick a later time, or record past work.");
  await tap("Record past work");
  expect(document.body.textContent).not.toContain("has passed");
  await tap("Confirm reschedule");
  expect((await desk.t.run((ctx) => ctx.db.get(seeded.appointmentId)))!.start).toBe(at(TODAY, "09:00"));
});

it.each(["", "Record past work"])("a massage that began off the quarter hour can get another therapist too %s", async (press) => {
  vi.setSystemTime(at(TODAY, "10:20"));
  const seeded = await booked(at(TODAY, "10:05"), "18:00", true);
  await open(seeded);
  if (press) await tap(press);
  await act(async () => document.querySelector<HTMLElement>("#rs-staff [role='radio'][aria-label^='Nok']")!.click());
  await settle();
  await tap("Confirm reschedule");
  const stored = (await desk.t.run((ctx) => ctx.db.get(seeded.appointmentId)))!;
  expect([stored.staffId, stored.start]).toEqual([seeded.nok, at(TODAY, "10:05")]);
});

it("does not offer that start to someone who is busy then", async () => {
  vi.setSystemTime(at(TODAY, "10:20"));
  const seeded = await booked(at(TODAY, "10:05"), "18:00", true);
  await desk.me.mutation(api.services.commands.createAppointment.createAppointment, { serviceId: seeded.appointment.serviceId, staffId: seeded.nok, start: at(TODAY, "10:45"), guestName: "Bee", guestPhone: "" });
  const options = await desk.me.query(api.services.admin.rescheduleOptions, { appointmentId: seeded.appointmentId, date: TODAY });
  expect(options.slots.find((slot) => slot.start === at(TODAY, "10:05"))!.staffIds).toEqual([seeded.mali]);
});

it("shows the therapist's day: other bookings, the old place faded, the new one with its turnaround", async () => {
  const seeded = await booked(at(TODAY, "14:00"), "18:00", true), { serviceId } = seeded.appointment;
  await desk.t.run((ctx) => ctx.db.patch(seeded.appointmentId, { blockedUntil: at(TODAY, "15:15") }));
  for (const [staffId, start] of [[seeded.mali, "11:00"], [seeded.nok, "16:00"]] as const) await desk.me.mutation(api.services.commands.createAppointment.createAppointment, { serviceId, staffId, start: at(TODAY, start), guestName: "Bee", guestPhone: "" });
  const appointment = (await desk.t.run((ctx) => ctx.db.get(seeded.appointmentId)))!;
  await open({ ...seeded, appointment });
  const where = (one: Element | null) => { const { left, width } = (one as HTMLElement | null)?.style ?? {}; return left === undefined ? null : [left, width].map((text) => Math.round(Number.parseFloat(text!) * 5.4)); };
  const rail = () => ({ busy: [...document.querySelectorAll("[data-day-rail-busy]")].map(where), was: where(document.querySelector("[data-day-rail-moved-from]")), now: where(document.querySelector("[data-day-rail-selected]")), clash: document.querySelector("[data-day-rail-selected]")!.getAttribute("data-clash") });
  // Minutes from 09:00 and how long, in a day of nine hours.
  expect(rail()).toEqual({ busy: [[120, 60]], was: null, now: [300, 75], clash: "false" });
  expect(document.body.textContent).toContain("Mali’s day");
  await tap("15:15");
  expect(rail()).toEqual({ busy: [[120, 60]], was: [300, 75], now: [375, 75], clash: "false" });
  expect(document.querySelector("[data-day-rail-summary]")!.textContent).toBe("Selected 15:15–16:15, fits");
  // With somebody else it is their day, and the old place isn't in it.
  await act(async () => document.querySelector<HTMLElement>("#rs-staff [role='radio'][aria-label^='Nok']")!.click());
  await settle();
  expect(rail()).toEqual({ busy: [[420, 60]], was: null, now: [375, 75], clash: "true" });
  expect(document.querySelector("[data-day-rail-summary]")!.textContent).toContain("15:15–16:15, The staff member is not available for the full service and turnaround");
  // The time buttons are the same as before.
  expect(times()).toContain("13:00");
});
