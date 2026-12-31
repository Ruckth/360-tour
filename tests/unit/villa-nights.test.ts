import { expect, test } from "vitest";
import { buildHotelCalendarEvents, type HotelCalendarInput } from "@/lib/admin/booking-calendar-events";
import { allNights, nightWords, villaRows } from "@/lib/admin/villa-nights";

type Data = NonNullable<HotelCalendarInput["data"]>;
const villas = [{ id: "tide", title: "Tideglass" }, { id: "lagoon", title: "Lagoon" }, { id: "old", title: "Old House" }];
const booking = (id: string, propertyId: string, checkIn: string, checkOut: string, status = "confirmed") => ({ _id: id, propertyId, checkIn, checkOut, status, paymentStatus: "pending", guestName: id });
const night = (propertyId: string, date: string, over = {}) => ({ propertyId, date, source: "airbnb", stay: "s1", ...over });
function rows(over: Record<string, unknown>, showCancelled = true) {
  const data = { properties: [{ _id: "tide", name: "Tideglass", status: "active" }, { _id: "lagoon", name: "Lagoon", status: "active" }, { _id: "old", name: "Old House", status: "archived" }], bookings: [], blocks: [], dateBlocks: [], complete: true, ...over } as unknown as Data;
  const events = buildHotelCalendarEvents({ data, villa: "all", showCancelled, checkInTime: "14:00", checkOutTime: "11:00", sourceLabel: (source) => source });
  return villaRows({ data, events, villas, first: "2027-01-30", count: 4 });
}
const items = (row: ReturnType<typeof rows>[number]) => row.items.map(({ event, start, end, lane }) => [event.id, start, end, lane]);

test("two stays back to back lie on one line, and only untouched nights are free", () => {
  const [tide, lagoon] = rows({ bookings: [booking("a", "tide", "2027-01-28", "2027-01-31"), booking("b", "tide", "2027-01-31", "2027-02-02")] });
  expect(items(tide)).toEqual([["a", "2027-01-28", "2027-01-31", 0], ["b", "2027-01-31", "2027-02-02", 0]]);
  expect(tide).toMatchObject({ lanes: 1, free: ["2027-02-02"], nights: { sold: 3, sellable: 4, blocked: 0 } });
  expect(lagoon.free).toEqual(["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"]);
});

test("who leaves on the first day is still drawn, but the night before is not counted", () => {
  const [tide] = rows({ bookings: [booking("leaves", "tide", "2027-01-27", "2027-01-30"), booking("left", "tide", "2027-01-20", "2027-01-29")] });
  expect(items(tide)).toEqual([["leaves", "2027-01-27", "2027-01-30", 0]]);
  expect(tide.nights?.sold).toBe(0);
  expect(tide.free).toHaveLength(4);
});

test("a stay still held takes its nights but is not sold; two on one night get a line each", () => {
  const [tide] = rows({ bookings: [booking("held", "tide", "2027-01-30", "2027-02-01", "pending"), booking("sure", "tide", "2027-01-31", "2027-02-01")] });
  expect(items(tide).map(([id, , , lane]) => [id, lane])).toEqual([["held", 0], ["sure", 1]]);
  expect(tide).toMatchObject({ lanes: 2, free: ["2027-02-01", "2027-02-02"], nights: { sold: 1, sellable: 4 } });
});

test("a cancelled stay lies below and leaves its nights free", () => {
  const [tide] = rows({ bookings: [booking("gone", "tide", "2027-01-30", "2027-02-01", "cancelled")] });
  expect(items(tide)).toEqual([["gone", "2027-01-30", "2027-02-01", 1]]);
  expect(tide).toMatchObject({ lanes: 2, nights: { sold: 0 } });
  expect(tide.free).toHaveLength(4);
  expect(rows({ bookings: [booking("gone", "tide", "2027-01-30", "2027-02-01", "cancelled")] }, false)[0]).toMatchObject({ items: [], lanes: 1 });
});

test("other sites, blocks, and nights a site only closed", () => {
  const [tide] = rows({
    blocks: [night("tide", "2027-01-30"), night("tide", "2027-01-31", { stay: "s2", closed: true })],
    dateBlocks: [{ _id: "block", propertyId: "tide", start: "2027-02-01", end: "2027-02-02", reason: "Paint" }],
  });
  expect(tide).toMatchObject({ free: ["2027-02-02"], nights: { sold: 1, sellable: 2, blocked: 2 } });
  expect(tide.items.map((item) => item.data.kind)).toEqual(["otaBlock", "otaBlock", "hostBlock"]);
});

test("a villa nobody can book offers no night and is in no sum", () => {
  const all = rows({ bookings: [booking("past", "old", "2027-01-30", "2027-02-01")] });
  expect(all[2]).toMatchObject({ status: "archived", free: [], nights: null });
  expect(all[2].items).toHaveLength(1);
  expect(allNights(all)).toEqual({ nights: { sold: 0, sellable: 8, blocked: 0 }, before: null });
});

test("last year is only said where something was sold then", () => {
  const all = rows({ before: [{ propertyId: "tide", sold: 3, sellable: 4, blocked: 0 }, { propertyId: "lagoon", sold: 0, sellable: 4, blocked: 0 }] });
  expect(all.map((row) => row.before?.sold ?? null)).toEqual([3, null, null]);
  expect(nightWords(all[0].nights!, all[0].before)).toEqual(["0 of 4 sold", "last year 3"]);
  expect(nightWords(all[1].nights!, all[1].before)).toEqual(["0 of 4 sold"]);
  const { nights, before } = allNights(all);
  expect(nightWords(nights, before, true)).toEqual(["0 of 8 nights sold", "last year 3"]);
  expect(nightWords({ sold: 0, sellable: 0, blocked: 4 }, null)).toEqual(["None to sell", "4 blocked"]);
});
