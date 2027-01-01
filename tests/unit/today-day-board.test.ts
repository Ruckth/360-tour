import { addDaysIso } from "@/lib/booking/dates";
import { balanceTotals, stayBalance } from "@/components/admin/admin-bookings-shared";
import { clockOf, hoursOf, spaDay, villaLanes, type Appointment, type Stay, type Villa } from "@/components/admin/today/day-board";
import { todayGroups } from "@/components/admin/TodayStrip";
import { resortMidnight } from "convex/shared/time";
import { describe, expect, it } from "vitest";

const TODAY = "2026-11-12", at = (days: number) => addDaysIso(TODAY, days);
const villas: Villa[] = Array.from({ length: 15 }, (_, n) => ({ _id: `villa${n}`, name: `Villa ${String.fromCharCode(65 + n)}`, status: n === 14 ? "archived" : "active" }));
const stay = (guestName: string, villa: number, checkIn: number, checkOut: number, more: Partial<Stay> = {}) => ({
  _id: guestName, guestName, propertyId: `villa${villa}`, checkIn: at(checkIn), checkOut: at(checkOut), status: "confirmed", paymentStatus: "pending", villaDue: 0, spaDue: 0, currency: "THB", ...more,
}) as Stay;
const drawn = (stays: Stay[], of = villas) => {
  const groups = todayGroups(stays, TODAY), { lanes, quiet } = villaLanes(groups, of);
  const bars = lanes.flatMap((lane) => lane.stays);
  return { groups, lanes, quiet, bars, names: (phase: string) => bars.filter((bar) => bar.phase === phase).map((bar) => bar.stay.guestName).sort() };
};

describe("the villas' lines on Today's day board", () => {
  const day = drawn([
    stay("Leaves", 0, -2, 0, { stayStatus: "checked_in", villaDue: 420_050 }),
    stay("Arrives", 0, 0, 2, { villaDue: 1_250_025, spaDue: 90_000 }),
    stay("Stays", 1, -1, 3, { stayStatus: "checked_in", extrasDue: 7_777 }),
    stay("Already in", 2, 0, 1, { stayStatus: "checked_in" }),
    stay("Dollars", 3, 0, 1, { currency: "USD", villaDue: 30_033 }),
    // Nobody said where they are, in the middle of their nights.
    stay("Missing", 4, -1, 2, { villaDue: 50_000 }),
    stay("Gone", 5, -3, 0, { stayStatus: "checked_out" }),
    stay("Cancelled", 6, 0, 2, { status: "cancelled", villaDue: 99 }),
    stay("Next week", 7, 7, 9, { villaDue: 99 }),
  ]);

  it("draws each guest of today's lists once, in the villa and the part of the day they are there", () => {
    expect(day.lanes.map(({ name, stays }) => [name, ...stays.map(({ stay: { guestName }, phase }) => `${guestName}: ${phase}`)])).toEqual([
      ["Villa A", "Leaves: leaving", "Arrives: arriving"], ["Villa B", "Stays: here"], ["Villa C", "Already in: here"], ["Villa D", "Dollars: arriving"], ["Villa E", "Missing: missing"], ["Villa F", "Gone: leaving"],
    ]);
  });

  it("adds up to the numbers beside it: the same guests, and the same money to the satang, each currency apart", () => {
    const { groups, bars, names } = day, of = (list: Stay[]) => list.map((one) => one.guestName).sort();
    expect(names("leaving")).toEqual(of(groups.leaving));
    expect(names("arriving")).toEqual(of(groups.arriving));
    expect(names("missing")).toEqual(of(groups.notArrived));
    expect(bars.filter((bar) => bar.stay.stayStatus === "checked_in")).toHaveLength(groups.inHouse.length);
    const owing = bars.map((bar) => bar.stay).filter((one) => stayBalance(one) > 0);
    expect(of(owing)).toEqual(of(groups.balanceDue));
    expect(balanceTotals(owing)).toEqual(balanceTotals(groups.balanceDue));
    expect(owing.filter((one) => one.currency === "THB").reduce((sum, one) => sum + stayBalance(one), 0)).toBe(420_050 + 1_340_025 + 7_777 + 50_000);
    expect(owing.filter((one) => one.currency === "USD").reduce((sum, one) => sum + stayBalance(one), 0)).toBe(30_033);
  });

  it("counts the villas in use with nobody on the lists as quiet, and never one with a guest who didn't come", () => {
    expect(day.quiet.map((villa) => villa.name)).toEqual(["G", "H", "I", "J", "K", "L", "M", "N"].map((letter) => `Villa ${letter}`));
  });

  it("keeps a guest whose villa isn't among the answer's, and one who should have left and owes", () => {
    const { lanes, groups } = drawn([stay("Elsewhere", 99, 0, 1), stay("Late to leave", 0, -4, -1, { villaDue: 12_345 })]);
    expect(lanes.map((lane) => [lane.name, lane.stays[0].phase])).toEqual([["Villa A", "leaving"], ["Villa", "arriving"]]);
    // Hotel's own rule: an old departure nobody recorded isn't in Balance due. Its bar still says what it owes.
    expect(groups.balanceDue).toEqual([]);
    expect(stayBalance(lanes[0].stays[0].stay)).toBe(12_345);
  });

  it("draws nothing on a day without guests", () => expect(drawn([])).toMatchObject({ lanes: [], quiet: villas.slice(0, 14) }));
});

describe("the therapists' lines", () => {
  const START = resortMidnight(TODAY), clock = (hour: number) => START + hour * 3_600_000;
  const massage = (guestName: string, staff: string, from: number, to: number, more: Partial<Appointment> = {}) => ({
    _id: guestName, guestName, staffId: staff.toLowerCase(), staffNameSnapshot: staff, start: clock(from), end: clock(to), blockedUntil: clock(to + 0.25), status: "booked", serviceNameSnapshot: "Massage", ...more,
  }) as Appointment;
  const said = (appointments: Appointment[], now = clock(10)) => {
    const day = spaDay(appointments, START, now);
    return { ...day, hours: hoursOf(day).map((minute) => clockOf(minute, START)), lines: day.lanes.map((lane) => `${lane.name}: ${lane.massages.map((one) => `${one.who} ${clockOf(one.start, START)}–${clockOf(one.end, START)}${one.row ? ` row ${one.row}` : ""}`).join(", ")}`) };
  };

  it("has one line per therapist, by name, each massage at its time with its turnaround and the room up to the next", () => {
    const day = said([massage("Ada", "Ploy", 15, 16), massage("Bruno", "Mali", 11, 12.5), massage("Cleo", "Ploy", 10, 11)]);
    expect(day.lines).toEqual(["Mali: Bruno 11:00–12:30", "Ploy: Cleo 10:00–11:00, Ada 15:00–16:00"]);
    expect(day.lanes[1].massages.map(({ until, room }) => [clockOf(until, START), clockOf(room, START)])).toEqual([["11:15", "15:00"], ["16:15", "19:00"]]);
    expect([day.hours[0], day.hours.at(-1), day.hours.length, day.now]).toEqual(["09:00", "18:00", 10, 600]);
  });

  it("leaves the time of a cancelled massage and a no-show empty", () => {
    expect(said([massage("Off", "Mali", 11, 12, { status: "cancelled" }), massage("Away", "Ploy", 11, 12, { status: "no_show" })]).lines).toEqual([]);
  });

  it("puts two at the same time under each other, so neither is hidden", () => {
    const day = said([massage("Ada", "Mali", 11, 13), massage("Bruno", "Mali", 12, 13), massage("Cleo", "Mali", 13, 14)]);
    expect(day.lines).toEqual(["Mali: Ada 11:00–13:00, Bruno 12:00–13:00 row 1, Cleo 13:00–14:00"]);
    expect(day.lanes[0].rows).toBe(2);
    expect(day.lanes[0].massages.map(({ room }) => clockOf(room, START))).toEqual(["13:00", "19:00", "19:00"]);
  });

  it("grows with early, late and overnight massages, and ends at midnight", () => {
    expect(said([massage("Early", "Mali", 7.5, 8.5)]).hours[0]).toBe("07:00");
    const late = said([massage("Late", "Mali", 23, 25)]);
    expect([late.lines[0], clockOf(late.to, START)]).toEqual(["Mali: Late 23:00–24:00", "24:00"]);
    // Begun last night: drawn while it runs, gone when it is over, with the night's hours.
    const night = [massage("Night", "Mali", -1, 0.5), massage("Ada", "Mali", 11, 12)];
    expect(said(night, clock(0.2))).toMatchObject({ hours: expect.arrayContaining(["00:00", "18:00"]), lines: ["Mali: Night 00:00–00:30, Ada 11:00–12:00"] });
    expect(said(night, clock(0.5))).toMatchObject({ from: 540, lines: ["Mali: Ada 11:00–12:00"] });
  });

  it("keeps the time it is now on the line in the evening, and draws no night for it", () => {
    expect(clockOf(said([massage("Ada", "Mali", 11, 12)], clock(20.5)).to, START)).toBe("21:00");
    expect(said([massage("Ada", "Mali", 11, 12)], clock(2)).hours[0]).toBe("09:00");
  });
});
