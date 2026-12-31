// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import en from "../../messages/en.json";
import type { TripStay } from "@/components/trip/TripPage";

const state = vi.hoisted(() => ({ view: undefined as unknown }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (query: Parameters<typeof getFunctionName>[0]) => getFunctionName(query) === "bookings/trip:view" ? state.view : null,
    useQueries: () => ({}),
    useMutation: () => vi.fn(),
  };
});

const { TripPage } = await import("@/components/trip/TripPage");
const { stageAt } = await import("@/components/trip/trip-stage");

const startsAt = Date.parse("2026-12-24T14:00:00+07:00"), endsAt = Date.parse("2026-12-26T12:00:00+07:00");
const stay = (more: Partial<TripStay> = {}) => ({
  state: "trip", reference: "SAMPLE-1", propertyName: "Pool Villa", checkIn: "2026-12-24", checkOut: "2026-12-26", stage: "before", startsAt, endsAt,
  nights: 2, guests: 2, checkInLocal: "14:00", checkOutLocal: "12:00", awaitingPayment: false,
  money: { currency: "THB", total: 2000000, paid: 500000, refunded: 0, net: 500000, owed: 1500000, refundPending: 0 },
  terms: { saved: false }, receipts: { records: [], more: false }, calendarId: "sample", calendarSequence: 0, viewUntil: endsAt, receiptsUntil: Date.parse("2027-12-26"), ...more,
}) as TripStay;

let root: Root;
const show = async (view: TripStay) => {
  state.view = view;
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  await act(async () => root.render(createElement(IntlProvider, { locale: "en", timeZone: "Asia/Bangkok", messages: en, children: createElement(TripPage, { token: "x" }) })));
};
const title = () => document.querySelector("h1")?.textContent;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const T = en.Trip;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("My trip, left open", () => {
  it("counts the days down at Bangkok midnight, then greets the guest at check-in and thanks them at check-out", async () => {
    vi.setSystemTime(Date.parse("2026-12-22T23:59:30+07:00"));
    await show(stay());
    expect(title()).toBe("Your trip starts in 2 days");
    await wait(60_000);
    expect(title()).toBe("Your trip starts tomorrow");

    // The tablet slept: the page goes on as soon as the guest is back.
    vi.setSystemTime(startsAt - 90_000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(title()).toBe("Your trip starts today");
    await wait(120_000);
    expect(title()).toBe(T.stageDuring);
    expect(document.body.textContent).toContain(T.stageDuringCopy);
    // What is owed stays the server's answer.
    const owed = document.querySelector("[data-testid=trip-owed]")!.textContent;
    expect(owed).toContain("15,000");

    vi.setSystemTime(endsAt);
    await wait(60_000);
    expect(title()).toBe(T.stageAfter);
    expect(document.querySelector("[data-testid=trip-owed]")!.textContent).toBe(owed);
    // Directions and the calendar file are for a stay still to come.
    expect(document.querySelector("a[target=_blank]")?.textContent ?? "").not.toContain(en.Stay.directions);
  });

  it("keeps what the server said when it names no times, as an older one does", async () => {
    vi.setSystemTime(endsAt + 1);
    await show(stay({ startsAt: undefined, endsAt: undefined }));
    expect(title()).toBe("Your trip starts today");
  });
});

describe("stageAt", () => {
  it("only goes forward, and never out of a cancelled stay", () => {
    const at = (stage: TripStay["stage"], now: number) => stageAt({ stage, startsAt, endsAt }, now);
    expect([at("before", startsAt - 1), at("before", startsAt), at("before", endsAt - 1), at("before", endsAt)]).toEqual(["before", "during", "during", "after"]);
    // Checked in early, or out early; or the device's clock is behind.
    expect([at("during", startsAt - 1), at("during", endsAt), at("after", startsAt - 1)]).toEqual(["during", "after", "after"]);
    expect([startsAt - 1, startsAt, endsAt].map((now) => at("cancelled", now))).toEqual(["cancelled", "cancelled", "cancelled"]);
  });
});
