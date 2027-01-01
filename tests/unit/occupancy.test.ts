import { describe, expect, test } from "vitest";
import { addNights, occupancy, yearBefore } from "../../convex/shared/occupancy";

const week = { from: "2027-01-28", to: "2027-02-04" };
const none = { stays: [], blocks: [], imported: [] };
const stay = (start: string, end: string, status = "confirmed") => ({ start, end, status });
const nights = (...dates: string[]) => dates.map((date) => ({ date }));

describe("nights sold out of the nights that could be sold", () => {
  test("two stays back to back share a day, never a night", () => {
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-28", "2027-01-30"), stay("2027-01-30", "2027-02-01")] })).toEqual({ sold: 4, sellable: 7, blocked: 0 });
  });
  test("a stay over the end of the month, and past both ends of what is shown", () => {
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-30", "2027-02-02")] }).sold).toBe(3);
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-20", "2027-01-29"), stay("2027-02-03", "2027-02-20")] }).sold).toBe(2);
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-01", "2027-03-01")] })).toEqual({ sold: 7, sellable: 7, blocked: 0 });
    // Left on the first morning, or comes after the last night.
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-20", "2027-01-28"), stay("2027-02-04", "2027-02-06")] }).sold).toBe(0);
  });
  test("a cancelled stay sold nothing; a finished one did", () => {
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-28", "2027-01-30", "cancelled"), stay("2027-01-30", "2027-01-31", "completed")] }).sold).toBe(1);
  });
  test("a stay only held is not sold, whether its hold runs or ran out; its nights still could be", () => {
    expect(occupancy({ ...week, ...none, stays: [stay("2027-01-28", "2027-01-30", "pending")] })).toEqual({ sold: 0, sellable: 7, blocked: 0 });
  });
  test("an imported stay is sold with its guest added here or not, once", () => {
    const imported = nights("2027-01-29", "2027-01-30");
    expect(occupancy({ ...week, ...none, imported })).toEqual({ sold: 2, sellable: 7, blocked: 0 });
    expect(occupancy({ ...week, ...none, imported, stays: [stay("2027-01-29", "2027-01-31")] })).toEqual({ sold: 2, sellable: 7, blocked: 0 });
  });
  test("nights the site itself closed have no guest: they could not be sold", () => {
    expect(occupancy({ ...week, ...none, imported: [{ date: "2027-01-29", closed: true }, ...nights("2027-01-30")] })).toEqual({ sold: 1, sellable: 6, blocked: 1 });
  });
  test("owner and maintenance blocks count as neither; a night with a guest and a block is sold", () => {
    expect(occupancy({ ...week, ...none, blocks: [{ start: "2027-01-20", end: "2027-01-30" }] })).toEqual({ sold: 0, sellable: 5, blocked: 2 });
    expect(occupancy({ ...week, ...none, blocks: [{ start: "2027-01-28", end: "2027-01-30" }], stays: [stay("2027-01-29", "2027-01-31")] })).toEqual({ sold: 2, sellable: 6, blocked: 1 });
  });
  test("a villa blocked all the time has nothing to sell", () => {
    expect(occupancy({ ...week, ...none, blocks: [{ start: "2027-01-01", end: "2027-03-01" }] })).toEqual({ sold: 0, sellable: 0, blocked: 7 });
  });
  test("the whole view is its villas together", () => {
    expect(addNights([{ sold: 3, sellable: 5, blocked: 2 }, { sold: 1, sellable: 7, blocked: 0 }])).toEqual({ sold: 4, sellable: 12, blocked: 2 });
    expect(addNights([])).toEqual({ sold: 0, sellable: 0, blocked: 0 });
  });
});

test("last year has the same dates and as many nights, 29 February and the turn of the year too", () => {
  expect(yearBefore({ from: "2027-01-28", to: "2027-02-11" })).toEqual({ from: "2026-01-28", to: "2026-02-11" });
  expect(yearBefore({ from: "2028-02-29", to: "2028-03-14" })).toEqual({ from: "2027-02-28", to: "2027-03-14" });
  expect(yearBefore({ from: "2028-02-20", to: "2028-03-05" })).toEqual({ from: "2027-02-20", to: "2027-03-06" });
  expect(yearBefore({ from: "2026-12-25", to: "2027-01-08" })).toEqual({ from: "2025-12-25", to: "2026-01-08" });
});
