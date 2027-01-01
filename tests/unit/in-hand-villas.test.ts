import { addDays, nightsBetween, stayDates } from "convex/shared/dates";
import type { Id } from "convex/_generated/dataModel";
import { describe, expect, it } from "vitest";
import { datesWords, firstStay, furtherToAsk, MOST_ASKED, nearestDays, nearestStay, nightsToAsk, planVillas, priceWords, stayAt, stayPrice, stayTiles, stepStay, whyNotStay, type HandVilla, type OpenVilla, type Standing, type StayAsked } from "@/lib/admin/in-hand/villas";

const id = (name: string) => name as Id<"properties">;
const villa = (name: string, price: number, sleeps: number, more: Partial<HandVilla> = {}): HandVilla => ({ _id: id(name), name, slug: name.toLowerCase(), status: "active", pricePerNight: price * 100, directDiscountPercent: 0, currency: "THB", maxGuests: sleeps, ...more });
const [ocean, garden, lagoon] = [villa("Ocean", 15_000, 2), villa("Garden", 12_000, 4), villa("Lagoon", 13_000, 2, { deskExtraGuests: 1 })];
const N = (day: number) => addDays("2026-11-01", day - 1), nov = (from: number, to: number) => stayDates(N(from), N(to));
const open = (villaId: string, taken: string[] | null, asks: OpenVilla["asks"] = []) => ({ propertyId: id(villaId), taken, asks }) as OpenVilla;
/** Ocean has the 14th to 16th and the 20th taken, Garden the 5th to 11th, Lagoon the first ten days. */
const FREE = [open("Ocean", [...nov(14, 17), N(20)]), open("Garden", nov(5, 12)), open("Lagoon", nov(1, 11))];
const plan = (more: Partial<StayAsked> = {}) => planVillas({ villas: [ocean, garden, lagoon], open: FREE, from: N(1), to: N(31), since: N(10), nights: 3, guests: 2, ...more });
const said = (places: readonly { villaId: string; from: string; to: string }[]) => places.map((one) => `${one.villaId} ${datesWords(one)}`);

describe("the empty places for a stay", () => {
  it("are as long as the stay, one after the other from the first day on screen", () => {
    const { tiles, short } = stayTiles(plan(), { shownFrom: N(10) });
    expect(said(tiles)).toEqual(["Ocean 10 to 13 Nov", "Ocean 17 to 20 Nov", "Ocean 21 to 24 Nov", "Ocean 24 to 27 Nov", "Ocean 27 to 30 Nov", "Garden 12 to 15 Nov", "Garden 15 to 18 Nov", "Garden 18 to 21 Nov", "Garden 21 to 24 Nov", "Garden 24 to 27 Nov", "Garden 27 to 30 Nov", "Lagoon 11 to 14 Nov", "Lagoon 14 to 17 Nov", "Lagoon 17 to 20 Nov", "Lagoon 20 to 23 Nov", "Lagoon 23 to 26 Nov", "Lagoon 26 to 29 Nov"]);
    expect(short).toEqual([]);
  });

  it("regroup around the chosen one, which is drawn by itself, and around where a stay that moves is now", () => {
    const now = plan({ nights: 4 }), held = stayAt(now, "Garden", N(18))!;
    expect(said(stayTiles(now, { held, shownFrom: N(10) }).tiles).filter((one) => one.startsWith("Garden"))).toEqual(["Garden 14 to 18 Nov", "Garden 22 to 26 Nov", "Garden 26 to 30 Nov"]);
    expect(said(stayTiles(now, { own: { villaId: "Garden", from: N(13) }, shownFrom: N(10) }).tiles).filter((one) => one.startsWith("Garden"))).toEqual(["Garden 13 to 17 Nov", "Garden 17 to 21 Nov", "Garden 21 to 25 Nov", "Garden 25 to 29 Nov"]);
  });

  it("leave a gap that is too short grey, with its nights; one that goes on past what was read says nothing", () => {
    const { tiles, short } = stayTiles(plan({ nights: 5 }), { shownFrom: N(10) });
    expect(short).toEqual([{ villaId: "Ocean", from: N(10), to: N(14), nights: 4 }, { villaId: "Ocean", from: N(17), to: N(20), nights: 3 }]);
    expect(said(tiles).filter((one) => one.startsWith("Ocean"))).toEqual(["Ocean 21 to 26 Nov", "Ocean 26 Nov to 1 Dec"]);
  });

  it("need enough beds, with what the desk may add, and the villa that was asked for", () => {
    const villas = (more: Partial<StayAsked>) => [...new Set(stayTiles(plan(more), { shownFrom: N(10) }).tiles.map((one) => one.villaId))];
    expect(villas({ guests: 3 })).toEqual(["Garden", "Lagoon"]);
    expect(villas({ guests: 4 })).toEqual(["Garden"]);
    expect(villas({ guests: 5 })).toEqual([]);
    expect(villas({ wish: id("Ocean") })).toEqual(["Ocean"]);
  });

  it("are only those that begin on a fixed day", () => {
    expect(said(stayTiles(plan({ arrival: N(12) }), { shownFrom: N(10) }).tiles)).toEqual(["Garden 12 to 15 Nov", "Lagoon 12 to 15 Nov"]);
  });

  it("are none where too much stands to check, and in a villa nobody can book", () => {
    const now = plan({ open: [open("Ocean", null), open("Garden", [])] });
    expect(stayTiles(now, { shownFrom: N(10) }).tiles.every((one) => one.villaId === "Garden")).toBe(true);
    expect(stayAt(now, "Ocean", N(12))).toBeNull();
    expect(whyNotStay(now, "Ocean", N(12), [])).toBe("Too much is booked in Ocean to check. Look at fewer days.");
    expect(whyNotStay(now, "Lagoon", N(12), [])).toBe("This villa can’t be booked.");
  });
});

describe("the chosen place", () => {
  it("is first the soonest, then one nobody has to be asked about, then the cheapest", () => {
    expect(firstStay(plan(), N(10))).toMatchObject({ villaId: "Ocean", from: N(10) });
    expect(firstStay(plan({ nights: 1 }), N(12))).toMatchObject({ villaId: "Garden", from: N(12) });
    const asks = [FREE[0], open("Garden", nov(5, 12), [{ name: "Maya Lin", from: N(13), to: N(15) }]), FREE[2]];
    expect(firstStay(plan({ open: asks }), N(12))).toEqual({ villaId: "Lagoon", from: N(12), to: N(15), asks: null });
    expect(firstStay(plan({ open: asks, wish: id("Garden") }), N(12))).toMatchObject({ villaId: "Garden", asks: "Maya Lin" });
    expect(firstStay(plan({ guests: 9 }), N(10))).toBeNull();
  });

  it("is the closest one with a tapped night in it, in that villa", () => {
    // Nobody can arrive on the 12th or 13th for three nights in Ocean, but both nights are in a place.
    expect(nearestStay(plan(), { villaId: id("Ocean"), from: N(13) }, "villa")).toMatchObject({ villaId: "Ocean", from: N(11) });
    expect(nearestStay(plan(), { villaId: id("Ocean"), from: N(15) }, "villa")).toMatchObject({ villaId: "Ocean", from: N(17) });
    expect(nearestStay(plan({ guests: 3 }), { villaId: id("Ocean"), from: N(12) }, "villa")).toMatchObject({ villaId: "Garden", from: N(12) });
  });

  it("keeps the arrival when the nights change, in another villa when need be", () => {
    expect(nearestStay(plan({ nights: 4 }), { villaId: id("Ocean"), from: N(11) }, "days")).toMatchObject({ villaId: "Lagoon", from: N(11) });
    // Asked for Ocean only: then its closest days.
    expect(nearestStay(plan({ nights: 4, wish: id("Ocean") }), { villaId: id("Ocean"), from: N(12) }, "days")).toMatchObject({ villaId: "Ocean", from: N(10) });
  });

  it("goes a day on in the same villa, then to any other, and on a fixed day to the next villa", () => {
    const now = plan();
    expect(stepStay(now, { villaId: id("Ocean"), from: N(10) }, 1)).toMatchObject({ villaId: "Ocean", from: N(11) });
    expect(stepStay(now, { villaId: id("Ocean"), from: N(11) }, 1)).toMatchObject({ villaId: "Ocean", from: N(17) });
    expect(stepStay(now, { villaId: id("Ocean"), from: N(10) }, -1)).toBeNull();
    expect(stepStay(now, { villaId: id("Lagoon"), from: N(11) }, -1)).toMatchObject({ villaId: "Ocean", from: N(10) });
    const fixed = plan({ arrival: N(12) });
    expect(stepStay(fixed, { villaId: id("Garden"), from: N(12) }, 1)).toMatchObject({ villaId: "Lagoon" });
    expect(stepStay(fixed, { villaId: id("Garden"), from: N(12) }, -1)).toBeNull();
  });

  it("has up to three free days to offer when a fixed day is full, the closest first", () => {
    const full = plan({ open: [FREE[0], open("Garden", nov(1, 31)), open("Lagoon", nov(1, 24))], arrival: N(15) });
    expect(firstStay(full, N(10))).toBeNull();
    expect(said(nearestDays(full, N(15)))).toEqual(["Ocean 17 to 20 Nov", "Ocean 11 to 14 Nov", "Ocean 10 to 13 Nov"]);
  });
});

it("says the one reason a night doesn't fit", () => {
  const standing: Standing[] = [{ villaId: "Ocean", from: N(14), to: N(17), who: "Somchai" }, { villaId: "Ocean", from: N(20), to: N(21), who: null, why: "Repairs" }];
  const why = (villaId: string, day: number, more: Partial<StayAsked> = {}) => whyNotStay(plan(more), villaId, N(day), standing);
  expect(why("Ocean", 15)).toBe("Somchai has Ocean 14 to 17 Nov.");
  expect(why("Ocean", 20)).toBe("Ocean is blocked 20 to 21 Nov: Repairs.");
  expect(why("Ocean", 18, { nights: 5 })).toBe("Only 3 nights free in Ocean here. Ocean is blocked 20 to 21 Nov: Repairs.");
  expect(why("Ocean", 13)).toBe("Somchai has Ocean 14 to 17 Nov.");
  expect(why("Garden", 6)).toBe("That night has passed.");
  expect(why("Garden", 11)).toBe("Garden is taken that night.");
  expect(why("Ocean", 11, { guests: 3 })).toBe("Ocean sleeps 2, and this is for 3.");
  expect(why("Ocean", 11, { wish: id("Garden") })).toBe("This is for Garden only.");
  expect(why("Garden", 14, { arrival: N(12) })).toBe("This is for 12 Nov.");
});

it("prices the nights by the villa's own rule, and shows both ends where the last price is set later", () => {
  expect(priceWords(stayPrice({ ...ocean, directDiscountPercent: 1000 }, 3))).toBe("฿40,500");
  const ranged = { ...ocean, rangedPrice: { minimum: 1_000_000, maximum: 2_000_000, deposit: 100_000, conditions: "", version: "1" } } as unknown as HandVilla;
  expect(priceWords(stayPrice(ranged, 2))).toBe("฿20,000–฿40,000");
});

describe("the nights that are asked for", () => {
  const shown = (from: number, to: number) => ({ from: N(from), to: N(to) });

  it("are those on screen and as many after them as the stay is long", () => {
    expect(nightsToAsk(shown(12, 26), 3, N(10))).toEqual({ from: N(10), to: N(33), reaches: true });
    expect(nightsToAsk(shown(30, 44), 8, N(10))).toEqual({ from: N(16), to: N(58), reaches: true });
    // One night more asks nothing new; days that are over ask for the ones from today.
    expect(nightsToAsk(shown(12, 26), 4, N(10))).toEqual(nightsToAsk(shown(12, 26), 7, N(10)));
    expect(nightsToAsk(shown(1, 5), 1, N(10))).toEqual({ from: N(10), to: N(17), reaches: true });
  });

  it("are never more than are served, and always cover a whole stay after the last day on screen", () => {
    for (const nights of [1, 8, 30, 90]) for (const days of [7, 14, 42]) for (const chosen of [undefined, shown(20, 20 + nights), shown(150, 150 + nights)]) {
      const asked = nightsToAsk(shown(40, 40 + days), nights, N(10), chosen);
      expect(nightsBetween(asked.from, asked.to)).toBeLessThanOrEqual(MOST_ASKED);
      expect(nightsBetween(N(40 + days), asked.to)).toBeGreaterThanOrEqual(nights);
      if (chosen && asked.reaches) expect(asked.from <= chosen.from && chosen.to <= asked.to).toBe(true);
      for (const arrival of [undefined, N(60)]) {
        const further = furtherToAsk(asked, nights, N(10), arrival);
        expect(nightsBetween(further.from, further.to)).toBeLessThanOrEqual(MOST_ASKED);
        // Nothing between the two is left out.
        if (!arrival) expect(addDays(further.from, nights - 1)).toBe(asked.to);
      }
    }
  });

  it("stay with a chosen place while the calendar is a few weeks away, and let go of one that is months off", () => {
    expect(nightsToAsk(shown(40, 54), 3, N(10), shown(12, 15))).toEqual({ from: N(10), to: N(61), reaches: true });
    expect(nightsToAsk(shown(12, 26), 3, N(10), shown(170, 173))).toMatchObject({ to: N(33), reaches: false });
  });
});

describe("against a second rule, written plainly", () => {
  const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

  it("shows every place that fits and none that doesn't, however it is cut", () => {
    const next = random(7), pick = (n: number) => Math.floor(next() * n);
    let checked = 0;
    for (let round = 0; round < 60; round++) {
      const from = N(1), days = 30, to = N(1 + days), since = N(1 + pick(8));
      const villas = Array.from({ length: 1 + pick(4) }, (_, i) => villa(`V${i}`, 8_000 + pick(5) * 1_000, 1 + pick(4)));
      const taken = villas.map(() => new Set(stayDates(from, to).filter(() => next() < 0.3)));
      const rows = villas.map((one, i) => open(one._id, [...taken[i]].sort()));
      const nights = 1 + pick(6), guests = 1 + pick(4), wish = next() < 0.2 ? villas[0]._id : undefined, arrival = next() < 0.2 ? N(1 + pick(days)) : undefined;
      const now = planVillas({ villas, open: rows, from, to, since, nights, guests, wish, arrival });
      /** Night by night, as somebody would check it on paper. */
      const fits = (i: number, day: string) => {
        if (villas[i].maxGuests < guests || wish && villas[i]._id !== wish || arrival && day !== arrival || day < since) return false;
        for (let n = 0; n < nights; n++) { const night = addDays(day, n); if (night >= to || taken[i].has(night)) return false; }
        return true;
      };
      const all = villas.flatMap((one, i) => stayDates(from, to).filter((day) => fits(i, day)).map((day) => ({ i, villaId: one._id, day })));
      for (const [i, one] of villas.entries()) for (const day of stayDates(from, to)) {
        expect(stayAt(now, one._id, day) !== null).toBe(fits(i, day));
        checked++;
      }
      const held = all.length && next() < 0.6 ? all[pick(all.length)] : null, heldPlace = held && stayAt(now, held.villaId, held.day);
      const { tiles } = stayTiles(now, { held: heldPlace, shownFrom: N(1 + pick(10)) }), drawn = [...tiles, ...(heldPlace ? [heldPlace] : [])];
      for (const tile of drawn) {
        expect(fits(villas.findIndex((one) => one._id === tile.villaId), tile.from)).toBe(true);
        expect(nightsBetween(tile.from, tile.to)).toBe(nights);
        // Two never lie over each other.
        expect(drawn.filter((other) => other.villaId === tile.villaId && other.from < tile.to && tile.from < other.to)).toHaveLength(1);
      }
      // Nothing that fits is hidden: every place shares a night with one that is drawn.
      for (const one of all) expect(drawn.some((tile) => tile.villaId === one.villaId && tile.from < addDays(one.day, nights) && one.day < tile.to)).toBe(true);
      const first = firstStay(now, since);
      expect(first?.from).toBe([...all].sort((a, b) => a.day.localeCompare(b.day))[0]?.day);
      if (first) expect(all.some((one) => one.villaId === first.villaId && one.day === first.from)).toBe(true);
      const wanted = { villaId: villas[pick(villas.length)]._id, from: N(1 + pick(days)) };
      for (const keep of ["villa", "days"] as const) {
        const near = nearestStay(now, wanted, keep);
        expect(near !== null).toBe(all.length > 0);
        if (near) expect(all.some((one) => one.villaId === near.villaId && one.day === near.from)).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(3_000);
  });
});
