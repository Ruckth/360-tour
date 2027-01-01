// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import messages from "../../messages/en.json";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";
import ChatBooking from "@/components/admin/ChatBooking";
import { todayBookingArgs } from "@/components/admin/calendar-days";
import { todayGroups, TodayStrip } from "@/components/admin/TodayStrip";
import { serverTodayIso } from "@/components/admin/admin-bookings-shared";
import { MoveBookingDialog, type Move } from "@/components/admin/AdminBookingsView";
import { addDaysIso } from "@/lib/booking/dates";

const mutations = vi.hoisted(() => ({ createBooking: vi.fn(), editBooking: vi.fn(), openStayCheckout: vi.fn(), recordStayStatus: vi.fn(), updateAppointmentStatus: vi.fn(), stillComing: vi.fn(), undoStayStatus: vi.fn(), undoAppointmentStep: vi.fn() }));
const queries = vi.hoisted(() => ({ getForAdmin: vi.fn(), findGuests: vi.fn(), quoteBookingEdit: vi.fn(), listForAdmin: vi.fn(), stayAppointments: vi.fn(), adminList: vi.fn(), chatBooking: vi.fn() }));
// Availability months: loaded, nothing blocked. One stable client, like ConvexProvider's.
const client = vi.hoisted(() => ({ watchQuery: () => ({ localQueryResult: () => [], onUpdate: () => () => undefined }), query: vi.fn() }));
vi.mock("convex/react", () => ({
  useMutation: (ref: FunctionReference<"mutation">) => {
    if (getFunctionName(ref) === "marketing/report:noteCouponRefusal") return async () => null;
    const name = getFunctionName(ref).split(":").pop() as keyof typeof mutations;
    if (!mutations[name]) throw new Error(`Unexpected mutation ${name}`);
    return mutations[name];
  },
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    if (getFunctionName(ref) === "marketing/report:noteCouponRefusal") return async () => null;
    const name = getFunctionName(ref).split(":").pop() as keyof typeof queries;
    return queries[name]?.(args);
  },
  useConvex: () => client,
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(
    Object.entries(requests).map(([key, request]) => {
      const name = getFunctionName(request.query).split(":").pop() as keyof typeof queries;
      return [key, queries[name]?.(request.args)];
    }),
  ),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), latestLocation: () => ({ pathname: "/admin/hotel", search: "" }) }),
  useSearchParams: () => new URLSearchParams(),
}));
// The real phone widget is a country combobox; a plain input keeps these tests about the booking rules.
vi.mock("@/components/reui/phone-input", () => ({
  PhoneInput: ({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) =>
    createElement("input", { id, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }),
}));

vi.mock("@/components/booking/BookingDatePicker", () => ({
  BookingRangePicker: ({ checkIn, checkOut, onChange }: { checkIn: string; checkOut: string; onChange: (range: { checkIn: string; checkOut: string }) => void }) => createElement("div", null,
    createElement("input", { id: "test-check-in", type: "date", value: checkIn, onChange: (event: { target: { value: string } }) => onChange({ checkIn: event.target.value, checkOut }) }),
    createElement("input", { id: "test-check-out", type: "date", value: checkOut, onChange: (event: { target: { value: string } }) => onChange({ checkIn, checkOut: event.target.value }) }),
  ),
}));

vi.mock("@/components/admin/DeskBookingRangePicker", () => ({
  DeskBookingRangePicker: ({ checkIn, checkOut, onChange }: { checkIn: string; checkOut: string; onChange: (range: { checkIn: string; checkOut: string }) => void }) => createElement("div", null,
    createElement("input", { id: "test-check-in", type: "date", value: checkIn, onChange: (event: { target: { value: string } }) => onChange({ checkIn: event.target.value, checkOut }) }),
    createElement("input", { id: "test-check-out", type: "date", value: checkOut, onChange: (event: { target: { value: string } }) => onChange({ checkIn, checkOut: event.target.value }) }),
  ),
}));

const NOW = Date.parse("2026-10-28T03:00:00Z");
const villa: import("@/components/admin/admin-bookings-shared").AdminProperty = { _id: "p1" as import("convex/_generated/dataModel").Id<"properties">, slug: "pool-villa", name: "Pool Villa", maxGuests: 4, status: "active", pricePerNight: 1000000, directDiscountPercent: 0, currency: "THB" };
const oldVilla: import("@/components/admin/admin-bookings-shared").AdminProperty = { ...villa, _id: "p2" as import("convex/_generated/dataModel").Id<"properties">, slug: "old-villa", name: "Old Villa", status: "archived" };

const intl = { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
let root: Root;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const button = (text: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === text) as HTMLButtonElement | undefined;
const type = (id: string, value: string) => act(async () => {
  const el = document.getElementById(id) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const text = () => document.body.textContent ?? "";
const alertText = () => [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent).join(" ");
const submit = () => act(async () => {
  (document.querySelector("form") as HTMLFormElement).requestSubmit();
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const mutation of Object.values(mutations)) mutation.mockReset().mockResolvedValue(null);
  for (const query of Object.values(queries)) query.mockReset();
  queries.findGuests.mockReturnValue([]);
  queries.quoteBookingEdit.mockReturnValue({ subtotal: 3000000, discountAmount: 0, total: 3000000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function fillGuest() {
  await type("nb-phone", "+66812345678");
  await type("nb-email", "mia@example.com");
  await type("nb-name", "Mia");
}

describe("new booking from a chat (A04: 448)", () => {
  it("opens with what the chat knows, saves the chat on the stay, and hands the summary back", async () => {
    queries.adminList.mockReturnValue([villa, { ...villa, _id: "p3", slug: "garden-villa", name: "Garden Villa" }]);
    queries.chatBooking.mockReturnValue({ locale: "th", summary: null });
    client.query.mockResolvedValue({ locale: "th", summary: "Stay booked" });
    const onBooked = vi.fn();
    const session = { _id: "c1", channel: "whatsapp", propertySlug: "garden-villa", visitorName: "Mia", visitorContactHandle: "+66812345678" } as unknown as ComponentProps<typeof ChatBooking>["session"];
    await render(createElement(ChatBooking, { session, onClose: vi.fn(), onBooked }));
    expect((document.getElementById("nb-name") as HTMLInputElement).value).toBe("Mia");
    expect((document.getElementById("nb-phone") as HTMLInputElement).value).toBe("+66812345678");
    await type("test-check-in", "2026-11-20");
    await type("test-check-out", "2026-11-22");
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ propertySlug: "garden-villa", guestName: "Mia", guestPhone: "+66812345678", guestLocale: "th", chatSessionId: "c1" }));
    expect(onBooked).toHaveBeenCalledExactlyOnceWith("Stay booked");
    // The form is gone once the stay is made, so it cannot be sent twice.
    expect(document.querySelector("form")).toBeNull();
  });
});

describe("new booking", () => {
  const props = (prefill: { propertyId?: string; checkIn: string; checkOut: string }, onCreated = vi.fn()) => ({
    properties: [villa, oldVilla], prefill, onClose: vi.fn(), onCreated, onBlockInstead: vi.fn(),
  });

  it("does not email the guest about a past stay unless staff tick it, and sends the choice explicitly", async () => {
    await render(createElement(NewBookingDialog, props({ propertyId: "p1", checkIn: "2026-10-20", checkOut: "2026-10-22" })));
    await fillGuest();
    expect(document.querySelector("[role=dialog] h2")?.textContent).toBe("Record past stay");
    expect(text()).toContain("Email guest about this booking");
    expect(text()).toContain("mia@example.com");
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(false);
    expect(text()).toContain("Past stay · Email off by default");
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ checkIn: "2026-10-20", notifyGuest: false, confirmed: true }));
    expect(mutations.createBooking.mock.calls[0][0]).not.toHaveProperty("priceOverride");
    expect(mutations.createBooking.mock.calls[0][0]).not.toHaveProperty("archivedVillaReason");

    await click(document.getElementById("nb-notify"));
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(true);
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ notifyGuest: true }));
  });

  it("saves a guest who left no phone, and refuses half a number", async () => {
    await render(createElement(NewBookingDialog, props({ propertyId: "p1", checkIn: "2026-11-20", checkOut: "2026-11-22" })));
    await type("nb-name", "Walk-in");
    expect(button("Create booking")?.disabled).toBe(false);
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ guestName: "Walk-in", guestPhone: "" }));
    mutations.createBooking.mockClear();
    await type("nb-phone", "+668");
    await submit();
    expect(mutations.createBooking).not.toHaveBeenCalled();
    expect(alertText()).toContain("complete phone number");
  });

  it("emails the guest about a future stay by default, and says so", async () => {
    await render(createElement(NewBookingDialog, props({ propertyId: "p1", checkIn: "2026-11-20", checkOut: "2026-11-22" })));
    await fillGuest();
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(true);
    expect(text()).not.toContain("Past stay · Email off by default");
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ notifyGuest: true }));
  });

  it("follows edited stay dates until staff explicitly chooses the notification outcome", async () => {
    await render(createElement(NewBookingDialog, props({ propertyId: "p1", checkIn: "2026-10-20", checkOut: "2026-10-22" })));
    await fillGuest();
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(false);
    await type("test-check-in", "2026-11-20");
    await type("test-check-out", "2026-11-22");
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(true);
    await click(document.getElementById("nb-notify"));
    await type("test-check-in", "2026-10-20");
    await type("test-check-out", "2026-10-22");
    await type("test-check-in", "2026-11-20");
    await type("test-check-out", "2026-11-22");
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(false);
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ checkIn: "2026-11-20", notifyGuest: false }));

    await click(document.getElementById("nb-notify"));
    await type("test-check-in", "2026-10-20");
    await type("test-check-out", "2026-10-22");
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(true);
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ checkIn: "2026-10-20", notifyGuest: true }));
  });

  it("takes an optional custom price only with a valid amount and a reason", async () => {
    await render(createElement(NewBookingDialog, props({ propertyId: "p1", checkIn: "2026-11-20", checkOut: "2026-11-22" })));
    await fillGuest();
    await click(document.getElementById("nb-custom"));
    await type("nb-custom-total", "15000.555");
    expect(text()).toContain("Enter the stay total, at most 2 decimals.");
    expect(button("Create booking")?.disabled).toBe(true);
    await type("nb-custom-total", "15000");
    expect(text()).toContain("Add the reason for the custom price.");
    expect(button("Create booking")?.disabled).toBe(true);
    await type("nb-custom-reason", "  Returning guest rate ");
    expect(button("Create booking")?.disabled).toBe(false);
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ priceOverride: { total: 1500000, reason: "Returning guest rate" } }));
  });

  it("records a past stay in an archived villa only with a reason, and refuses it for a current stay", async () => {
    await render(createElement(NewBookingDialog, props({ propertyId: "p2", checkIn: "2026-10-20", checkOut: "2026-10-22" })));
    await fillGuest();
    expect(text()).toContain("Old Villa");
    expect(text()).toContain("This villa is archived. Why record this past stay in it? (required)");
    expect(button("Create booking")?.disabled).toBe(true);
    await type("nb-villa-reason", "Villa closed after this stay");
    await submit();
    expect(mutations.createBooking).toHaveBeenLastCalledWith(expect.objectContaining({ propertySlug: "old-villa", archivedVillaReason: "Villa closed after this stay" }));

    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    // A current stay never starts in an archived villa, even if one is prefilled.
    await render(createElement(NewBookingDialog, props({ propertyId: "p2", checkIn: "2026-11-20", checkOut: "2026-11-22" })));
    expect(text()).toContain("Pool Villa");
    expect(text()).not.toContain("This villa is archived");
  });

  it("blocks closing and a second submit while saving, and keeps everything for a retry after a failure", async () => {
    let fail!: (error: Error) => void;
    mutations.createBooking.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const onCreated = vi.fn();
    await render(createElement(NewBookingDialog, props({ propertyId: "p1", checkIn: "2026-10-20", checkOut: "2026-10-22" }, onCreated)));
    await fillGuest();
    await click(document.getElementById("nb-notify"));
    await submit();
    expect(button("Create booking")?.disabled).toBe(true);
    // No way out while saving: the corner ✕ is hidden (there is no footer Close).
    expect(button("Close")).toBeUndefined();
    await submit();
    expect(mutations.createBooking).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error("[CONVEX M(bookings/commands/createBooking:createBooking)] Uncaught Error: These dates are no longer available.\n at x")));
    expect(alertText()).toContain("These dates are no longer available.");
    expect((document.getElementById("nb-name") as HTMLInputElement).value).toBe("Mia");
    expect((document.getElementById("nb-notify") as HTMLInputElement).checked).toBe(true);
    mutations.createBooking.mockResolvedValueOnce("b9");
    await submit();
    expect(mutations.createBooking).toHaveBeenCalledTimes(2);
    expect(mutations.createBooking.mock.calls[1][0]).toEqual(mutations.createBooking.mock.calls[0][0]);
    expect(onCreated).toHaveBeenCalledWith("b9");
  });
});

describe("moving a booking on the calendar", () => {
  const booking = {
    _id: "b1", propertyId: "p1", guestName: "Mia", guestPhone: "+66 81", guestEmail: "mia@example.com", checkIn: "2026-11-20", checkOut: "2026-11-22",
    guests: 2, nights: 2, total: 2000000, currency: "THB", status: "confirmed", paymentStatus: "pending", amountPaid: undefined, source: "admin", createdAt: 0, revision: 4,
  };
  const move = { booking, propertyId: "p1", checkIn: "2026-11-21", checkOut: "2026-11-24" } as unknown as Move;
  const detail = (overrides: Record<string, unknown> = {}) => ({ ...booking, revision: 4, priceOverride: null, guestEmailsOff: false, ...overrides });
  const props = (overrides: Partial<ComponentProps<typeof MoveBookingDialog>> = {}) => ({
    move, properties: [villa], onClose: vi.fn(), onMoved: vi.fn(), onOpenBooking: vi.fn(), ...overrides,
  });

  it("sends the revision captured at the drop and an explicit email choice, with pending and retry", async () => {
    queries.getForAdmin.mockReturnValue(detail());
    let fail!: (error: Error) => void;
    mutations.editBooking.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const onMoved = vi.fn();
    const onClose = vi.fn();
    await render(createElement(MoveBookingDialog, props({ onMoved, onClose })));
    expect(text()).toContain("New total ฿30,000");
    expect((document.getElementById("move-notify") as HTMLInputElement).checked).toBe(true);
    await click(document.getElementById("move-notify"));
    expect((document.getElementById("move-notify") as HTMLInputElement).checked).toBe(false);
    await click(button("Move booking"));
    expect(button("Move booking")?.disabled).toBe(true);
    expect(button("Keep dates")?.disabled).toBe(true);
    await act(async () => fail(new Error("[CONVEX M(bookings/commands/editBooking:editBooking)] Uncaught Error: Network glitch\n at x")));
    expect(alertText()).toContain("Network glitch");
    expect(onClose).not.toHaveBeenCalled();
    await click(button("Try again"));
    expect(mutations.editBooking).toHaveBeenCalledTimes(2);
    expect(mutations.editBooking.mock.calls[1][0]).toEqual(mutations.editBooking.mock.calls[0][0]);
    expect(mutations.editBooking.mock.calls[0][0]).toMatchObject({
      bookingId: "b1", expectedRevision: 4, propertyId: "p1", checkIn: "2026-11-21", checkOut: "2026-11-24", notifyGuest: false,
      expectedPrice: { total: 3000000, currency: "THB" },
    });
    expect(onMoved).toHaveBeenCalledWith(expect.stringContaining("Mia: moved to"));
  });

  it("takes the registered guests to another villa unless staff say no, and then keeps the villa", async () => {
    const other = { ...oldVilla, slug: "garden", name: "Garden Villa", status: "active" as const };
    queries.getForAdmin.mockReturnValue(detail());
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3000000, discountAmount: 0, total: 3000000, currency: "THB", promotion: null, couponRemoved: false, repriced: true, movingGuests: { count: 2, registered: 2, allowed: true, registerThere: false } });
    const onMoved = vi.fn();
    await render(createElement(MoveBookingDialog, props({ move: { ...move, propertyId: "p2", checkIn: booking.checkIn, checkOut: booking.checkOut } as unknown as Move, properties: [villa, other], onMoved })));
    expect(text()).toContain("Pool Villa → Garden Villa");
    expect(text()).toContain("2 guests go to Garden Villa. Their details and document numbers stay as they are. Garden Villa keeps no guest register");
    expect(text()).toContain("Email guest about the new villa");
    const along = document.getElementById("move-guests");
    await click(along);
    expect(text()).toContain("Then remove them from the guest register first.");
    expect(button("Move booking")?.disabled).toBe(true);
    await click(along);
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenCalledTimes(1);
    expect(mutations.editBooking.mock.calls[0][0]).toMatchObject({ propertyId: "p2", moveGuests: true });
    expect(onMoved).toHaveBeenCalledWith(expect.stringContaining("Mia: moved to Garden Villa, "));
  });

  it("keeps the villa when its guest register is closed to this person", async () => {
    const other = { ...oldVilla, slug: "garden", name: "Garden Villa", status: "active" as const };
    queries.getForAdmin.mockReturnValue(detail());
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3000000, discountAmount: 0, total: 3000000, currency: "THB", promotion: null, couponRemoved: false, repriced: true, movingGuests: { count: 2, registered: 2, allowed: false, registerThere: true } });
    await render(createElement(MoveBookingDialog, props({ move: { ...move, propertyId: "p2", checkIn: booking.checkIn, checkOut: booking.checkOut } as unknown as Move, properties: [villa, other] })));
    expect(text()).toContain("on the guest register of a villa you can’t open. Ask somebody who can to move it.");
    expect(document.getElementById("move-guests")).toBeNull();
    expect(button("Move booking")?.disabled).toBe(true);
  });

  it("does not email a guest who was entered silently unless staff tick it", async () => {
    queries.getForAdmin.mockReturnValue(detail({ guestEmailsOff: true }));
    await render(createElement(MoveBookingDialog, props()));
    expect((document.getElementById("move-notify") as HTMLInputElement).checked).toBe(false);
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({ notifyGuest: false }));
  });

  it("does not move a custom-priced stay at the villa rate, and offers to open the booking", async () => {
    queries.getForAdmin.mockReturnValue(detail({ priceOverride: { total: 1500000, quotedTotal: 2000000, reason: "Friends rate", by: "a", at: 0 } }));
    const onOpenBooking = vi.fn();
    await render(createElement(MoveBookingDialog, props({ onOpenBooking })));
    expect(text()).toContain("This stay has a custom price of ฿15,000: Friends rate");
    expect(button("Move booking")).toBeUndefined();
    await click(button("Open booking"));
    expect(onOpenBooking).toHaveBeenCalledWith("b1");
    expect(mutations.editBooking).not.toHaveBeenCalled();
  });

  it("explains a custom-price refusal from the server and offers the booking", async () => {
    queries.getForAdmin.mockReturnValue(detail());
    mutations.editBooking.mockRejectedValueOnce(new Error("[CONVEX M(bookings/commands/editBooking:editBooking)] Uncaught Error: This booking has a custom price. Enter the price for the new stay, or go back to the villa rate.\n at x"));
    const onOpenBooking = vi.fn();
    await render(createElement(MoveBookingDialog, props({ onOpenBooking })));
    await click(button("Move booking"));
    expect(alertText()).toContain("This booking has a custom price.");
    await click(button("Open booking"));
    expect(onOpenBooking).toHaveBeenCalledWith("b1");
  });

  it("keeps the target through a stale review and requires another review after a second conflict", async () => {
    const view = props();
    queries.getForAdmin.mockReturnValue(detail({ revision: 5, checkIn: "2026-11-19" }));
    await render(createElement(MoveBookingDialog, view));
    expect(alertText()).toContain("Current dates");
    expect(button("Move booking")).toBeUndefined();
    await click(button("Review latest booking"));
    expect(mutations.editBooking).not.toHaveBeenCalled();
    mutations.editBooking.mockRejectedValueOnce(new Error("This booking changed since you opened it."));
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({
      expectedRevision: 5, checkIn: move.checkIn, checkOut: move.checkOut,
    }));
    expect(button("Try again")?.disabled).toBe(true);

    queries.getForAdmin.mockReturnValue(detail({ revision: 6 }));
    await render(createElement(MoveBookingDialog, view));
    await click(button("Review latest booking"));
    expect(mutations.editBooking).toHaveBeenCalledTimes(1);
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedRevision: 6, checkIn: move.checkIn, checkOut: move.checkOut,
    }));
  });

  it("waits for the booking to load before it can move", async () => {
    queries.getForAdmin.mockReturnValue(undefined);
    await render(createElement(MoveBookingDialog, props()));
    expect(button("Move booking")?.disabled).toBe(true);
  });

  it("reviews the server's coupon price and submits it instead of a direct-rate estimate", async () => {
    queries.getForAdmin.mockReturnValue(detail());
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3000000, discountAmount: 600000, total: 2400000, currency: "THB", promotion: { code: "DCNT-F1-20", couponVersion: 1, discount: 600000 }, couponRemoved: false, repriced: true });
    await render(createElement(MoveBookingDialog, props()));
    expect(text()).toContain("New total ฿24,000");
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({ expectedPrice: { total: 2400000, currency: "THB" } }));
    expect(queries.quoteBookingEdit).toHaveBeenCalledWith({ bookingId: "b1", propertySlug: "pool-villa", checkIn: "2026-11-21", checkOut: "2026-11-24", guests: 2, revision: 4 });
  });

  it("cannot move until the quote is ready, including a refused quote", async () => {
    queries.getForAdmin.mockReturnValue(detail());
    queries.quoteBookingEdit.mockReturnValue(undefined);
    await render(createElement(MoveBookingDialog, props()));
    expect(button("Move booking")?.disabled).toBe(true);
    queries.quoteBookingEdit.mockReturnValue(new Error("Those dates are no longer available."));
    await render(createElement(MoveBookingDialog, props()));
    expect(alertText()).toContain("Those dates are no longer available.");
    expect(button("Move booking")?.disabled).toBe(true);
    expect(mutations.editBooking).not.toHaveBeenCalled();
  });

  it.each(["The price changed since you reviewed it.", "These dates are no longer available."])(
    "requires a fresh quote and confirmation after a same-revision refusal (%s)", async (refusal) => {
    const oldQuote = { subtotal: 2400000, discountAmount: 0, total: 2400000, currency: "THB", promotion: null, couponRemoved: false, repriced: true };
    queries.getForAdmin.mockReturnValue(detail());
    queries.quoteBookingEdit.mockImplementation(({ refreshKey }) => refreshKey ? undefined : oldQuote);
    mutations.editBooking.mockRejectedValueOnce(new Error(refusal));
    await render(createElement(MoveBookingDialog, props()));
    await click(button("Move booking"));
    expect(button("Move booking")).toBeUndefined();
    await click(button("Refresh quote"));
    expect(button("Move booking")?.disabled).toBe(true);
    expect(mutations.editBooking).toHaveBeenCalledTimes(1);
    queries.quoteBookingEdit.mockReturnValue({ ...oldQuote, subtotal: 2700000, total: 2700000 });
    await render(createElement(MoveBookingDialog, props()));
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedRevision: detail().revision, checkIn: "2026-11-21", checkOut: "2026-11-24", expectedPrice: { total: 2700000, currency: "THB" },
    }));
  });

  it("shows the quoted currency and sends it for the server to check", async () => {
    queries.getForAdmin.mockReturnValue(detail());
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 30000, discountAmount: 0, total: 30000, currency: "USD", promotion: null, couponRemoved: false, repriced: true });
    await render(createElement(MoveBookingDialog, props()));
    expect(text()).toContain("New total $300");
    await click(button("Move booking"));
    expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({ expectedPrice: { total: 30000, currency: "USD" } }));
  });
});

describe("Today's balances", () => {
  it("names each currency and opens the authorized checkout from the balance list", async () => {
    const today = serverTodayIso();
    const thb = { _id: "b1", guestName: "Mia", propertyId: "p1", checkIn: today, checkOut: today,
      status: "confirmed", paymentStatus: "pending", villaDue: 20000, spaDue: 0, spaApart: 0, currency: "THB" };
    const usd = { ...thb, _id: "b2", guestName: "Ben", villaDue: 1000, spaDue: 200, currency: "USD" };
    queries.listForAdmin.mockReturnValue({ bookings: [thb, usd], complete: true });
    queries.getForAdmin.mockImplementation(({ bookingId }) => ({
      ...(bookingId === thb._id ? thb : usd), money: { owed: 1200 }, dueComplete: true, spaComplete: true, checkoutLive: bookingId === thb._id,
    }));
    mutations.openStayCheckout.mockResolvedValue({ orderId: "order1", skipped: [] });
    const onOpen = vi.fn();
    await render(createElement(TodayStrip, { villaName: () => "Pool Villa", say: () => {}, onOpen }));
    const tile = document.querySelector('button[aria-label^="Balance due"]');
    expect(tile?.getAttribute("aria-label")).toBe("Balance due ฿200 THB, $12 USD");
    await click(tile);
    const [ben, mia] = [...document.querySelectorAll("#today-list > li")];
    expect((mia.lastElementChild?.querySelector("button") as HTMLButtonElement).disabled).toBe(true);
    // Each row and its button say the amount, the unpaid spa included.
    expect(ben.textContent).toContain("Pool Villa · $12 due · Scheduled");
    expect(ben.lastElementChild?.querySelector("button")?.textContent).toBe("Take payment $12");
    await click(ben.lastElementChild?.querySelector("button"));
    expect(mutations.openStayCheckout).toHaveBeenCalledExactlyOnceWith({ bookingId: "b2" });
    const open = ben.querySelector('[data-slot="row-action"]');
    await click(open);
    expect(onOpen).toHaveBeenCalledWith(usd, open);
  });
});

it("offers check-out and no-show on the Leaving row of a stay nobody recorded", async () => {
  const today = serverTodayIso();
  const gone = { _id: "b9", guestName: "Gone", propertyId: "p1", checkIn: addDaysIso(today, -5), checkOut: addDaysIso(today, -3), revision: 4,
    status: "confirmed", paymentStatus: "pending", villaDue: 20000, spaDue: 0, spaApart: 0, currency: "THB" };
  queries.listForAdmin.mockReturnValue({ bookings: [gone], complete: true });
  queries.getForAdmin.mockReturnValue({ ...gone, spaBooked: 0, unmarked: [], stillBooked: [], checkoutLive: false, dueComplete: true, spaComplete: true });
  await render(createElement(TodayStrip, { villaName: () => "Pool Villa", say: () => {}, onOpen: vi.fn() }));
  await click([...document.querySelectorAll("button[aria-expanded]")].find((tile) => tile.textContent?.startsWith("Leaving")));
  expect(document.querySelector("#today-list")?.textContent).toContain(`Due out`);
  expect(button("Cancel as no-show")).toBeDefined();
  expect(button("Still coming")).toBeUndefined();
  // The details are read only when asked for.
  expect(queries.getForAdmin).not.toHaveBeenCalled();
  await click(button("Record check-out"));
  // Its code comes on the first press.
  await act(async () => { await import("@/components/admin/StayStatusPanel"); });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("still due");
});

it("groups recorded and missing attendance independently of payments at today's boundaries", () => {
  const today = "2026-11-21";
  const base: Move["booking"] = {
    _id: "b1" as Move["booking"]["_id"], propertyId: villa._id, guestName: "", guestPhone: "",
    checkIn: today, checkOut: today, status: "confirmed", paymentStatus: "pending", total: 200,
    owed: 0, villaDue: 0, spaDue: 0, extrasDue: 0, extrasApart: 0, spaApart: 0, heldUntil: null, payingUntil: null, currency: "THB", guests: 2, nights: 1, source: "admin", createdAt: 0, revision: 0,
    guestEmail: undefined, promotion: undefined, paymentMethod: undefined, amountPaid: 0,
    amountRefunded: 0, chatSessionId: undefined, confirmationCode: undefined,
  };
  const groups = todayGroups([
    { ...base, guestName: "Arrival", checkIn: today, checkOut: "2026-11-23" },
    { ...base, guestName: "Due", checkIn: "2026-11-19", checkOut: today, stayStatus: "checked_in", villaDue: 200 },
    { ...base, guestName: "Overdue", checkIn: "2026-11-19", checkOut: "2026-11-20", stayStatus: "checked_in", paymentStatus: "paid", amountPaid: 200 },
    { ...base, guestName: "Early", checkIn: "2026-11-23", checkOut: "2026-11-24", stayStatus: "checked_in", villaDue: 200 },
    { ...base, guestName: "Departed", checkIn: "2026-11-19", checkOut: today, stayStatus: "checked_out", villaDue: 200 },
    { ...base, guestName: "Legacy", checkIn: "2026-11-19", checkOut: "2026-11-23" },
    { ...base, guestName: "Missed", checkIn: "2026-11-17", checkOut: "2026-11-18", stillComingOn: "2026-11-18" },
  ], today);
  expect(groups.arriving.map((row) => row.guestName)).toEqual(["Arrival"]);
  // "Missed" was due to leave and nobody recorded anything: it is a departure to settle, in that one list.
  expect(groups.leaving.map((row) => row.guestName)).toEqual(["Departed", "Due", "Missed", "Overdue"]);
  expect(groups.inHouse.map((row) => row.guestName)).toEqual(["Due", "Early", "Overdue"]);
  // Nobody checked this guest in and their first night is over: somebody has to say what happened.
  expect(groups.notArrived.map((row) => row.guestName)).toEqual(["Legacy"]);
  // Somebody has to say what happened, also after the stay itself is over: the list reads a week back.
  expect(todayBookingArgs(today)).toMatchObject({ from: "2026-11-14", to: "2026-11-22" });
  // Villa paid, spa not: still a balance due.
  const spaOnly = todayGroups([{ ...base, guestName: "Spa", paymentStatus: "paid", spaDue: 1200 }, { ...base, guestName: "Paid" }], today);
  expect(spaOnly.balanceDue.map((row) => row.guestName)).toEqual(["Spa"]);
});
