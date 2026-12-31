// @vitest-environment edge-runtime
/* Random work at the hotel desk with the real saves and the screen's own rules, beside a plain list of who is where. After
   every step: no night sold twice and none lost, no arrival moved by itself, no bill below zero, no payment lost, and what
   is taken back is exactly as it was. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { addDays, nightsBetween, stayDates } from "convex/shared/dates";
import { changeArgs, changedPrice } from "@/lib/admin/in-hand/stay-change";
import { planVillas, stayAt } from "@/lib/admin/in-hand/villas";
import { day, hotel, NOW, random, TODAY } from "../../convex/testing/stayHand.test-support";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type Stay = { id: Id<"bookings">; n: number; from: string; to: string; total: number; agreed: boolean; paid: number; here: boolean; keeps: boolean };
type Stands = { n: number; from: string; to: string };
const share = (a: Stands, b: Stands) => a.n === b.n && a.from < b.to && b.from < a.to;
const LAST = 26;

async function desk(seed: number) {
  const world = await hotel([2, 2, 4]), { admin, villas, everything } = world;
  const next = random(seed), pick = (most: number) => Math.floor(next() * most), often = (part: number) => next() < part;
  const sites = [await world.site(0), null, await world.site(2)], theirs: Record<number, Stands[]> = { 0: [], 2: [] };
  const list = await admin.query(api.bookings.admin.listCalendarProperties, {}), villaOf = (n: number) => list.find((one) => one._id === villas[n])!;
  let stays: Stay[] = [], blocks: (Stands & { id: Id<"dateBlocks"> })[] = [];
  const counts: Record<string, number> = {}, tick = (what: string) => { counts[what] = (counts[what] ?? 0) + 1; };

  const standing = (but?: Stay): Stands[] => [...stays.filter((one) => one.keeps && one !== but), ...blocks, ...Object.values(theirs).flat()];
  const fits = (one: Stands, but?: Stay) => !standing(but).some((other) => share(one, other));
  /** The screen: the empty places it would draw for a stay of that length, from the server's own answer. */
  async function looks(one: Stands, moving?: Stay) {
    const open = await admin.query(api.bookings.calendar.openStays.openStays, { from: TODAY, to: day(LAST + 9), bookingId: moving?.id });
    const plan = planVillas({ villas: list, open, from: TODAY, to: day(LAST + 9), since: TODAY, nights: nightsBetween(one.from, one.to), guests: 2 });
    return stayAt(plan, villas[one.n], one.from) !== null;
  }
  const exact = async () => {
    const all = await everything();
    return { ...all, bookings: all.bookings.map(({ revision, ...row }) => { void revision; return row; }) };
  };

  /** What must be true whatever was done. */
  async function check(after: string) {
    const all = await everything();
    // Every night of every stay and block is kept by it alone, and nothing else is.
    const kept = [...stays.filter((one) => one.keeps).flatMap((one) => stayDates(one.from, one.to).map((night) => `${villas[one.n]} ${night} ${one.id}`)), ...blocks.flatMap((one) => stayDates(one.from, one.to).map((night) => `${villas[one.n]} ${night} ${one.id}`))].sort();
    const rows = all.nights.map((row) => row.split(" ")), ours = rows.filter(([, , , owner]) => stays.some((one) => one.id === owner) || blocks.some((one) => one.id === owner));
    expect(ours.map(([villa, night, , owner]) => `${villa} ${night} ${owner}`).sort(), after).toEqual(kept);
    expect(rows.length - ours.length, after).toBe(Object.values(theirs).flat().reduce((sum, one) => sum + nightsBetween(one.from, one.to), 0));
    expect(new Set(rows.map(([villa, night]) => `${villa} ${night}`)).size, `${after}: a night sold twice`).toBe(rows.length);
    for (const stay of stays) {
      const booking = all.bookings.find((one) => one.id === stay.id)!;
      expect([booking.propertyId, booking.checkIn, booking.checkOut, booking.total, booking.amountPaid ?? 0], after).toEqual([villas[stay.n], stay.from, stay.to, stay.total, stay.paid]);
      expect(booking.total as number, `${after}: a bill below zero`).toBeGreaterThanOrEqual(0);
      expect(all.bookingPayments.filter((one) => one.bookingId === stay.id).reduce((sum, one) => sum + (one.amount as number), 0), `${after}: a payment lost`).toBe(stay.paid);
    }
  }

  /** The press beside Undo: sometimes somebody books, blocks or imports exactly the nights that were left. */
  async function maybeUndo(what: string, before: Awaited<ReturnType<typeof exact>>, old: { stays: Stay[]; blocks: typeof blocks; place: Stands | null }, takeBack: () => Promise<unknown>) {
    if (!often(0.6)) return;
    if (old.place && often(0.4) && fits(old.place)) {
      const kind = pick(3), site = sites[old.place.n];
      if (kind === 0) await create({ ...old.place }, "taken by a stay");
      else if (kind === 1 || !site || old.place.from <= TODAY) await close({ ...old.place });
      else {
        theirs[old.place.n].push({ ...old.place });
        await site(...theirs[old.place.n].map((one): [string, string] => [one.from, one.to]));
      }
      const now = await everything();
      await expect(takeBack(), what).rejects.toThrow("its old nights were taken since");
      expect(await everything(), `${what}: a refused Undo changed something`).toEqual(now);
      tick("undo refused");
      return;
    }
    await takeBack();
    expect(await exact(), `${what} taken back`).toEqual(before);
    ({ stays, blocks } = old);
    tick("undone");
  }

  async function create(place: Stands, what = "new") {
    const agreed = often(0.3), held = !agreed && often(0.2), total = agreed ? 100_000 * (1 + pick(40)) : undefined;
    const saved = await world.book(place.n, place.from, place.to, { ...(total === undefined ? {} : { priceOverride: { total, reason: "Friend of the house" } }), ...(held ? { confirmed: false, holdUntilPaid: true } : {}) });
    const booking = (await world.get(saved.id))!;
    stays = [...stays, { id: saved.id, ...place, total: booking.total, agreed, paid: 0, here: false, keeps: true }];
    tick(what);
    return saved;
  }
  async function close(place: Stands) {
    const { blockId } = await world.block(place.n, place.from, place.to);
    blocks = [...blocks, { ...place, id: blockId! }];
    return { blockId: blockId!, expected: { propertyId: villas[place.n], start: place.from, end: place.to, reason: "Repairs" } };
  }
  const old = (place: Stands | null = null) => ({ stays: stays.map((one) => ({ ...one })), blocks: [...blocks], place });
  const somewhere = (nights = 1 + pick(5)): Stands => { const from = day(often(0.15) ? 0 : pick(LAST)); return { n: pick(3), from, to: addDays(from, nights) }; };

  /** Move, one more night and leaving early all go through the one change of a stay, at the price the screen shows. */
  async function change(stay: Stay, place: Stands, what: string, keep: boolean, more: { leavingEarly?: { reason: string } } = {}) {
    const detail = (await admin.query(api.bookings.admin.getForAdmin, { bookingId: stay.id }))!, nights = nightsBetween(place.from, place.to), before = await exact(), was = old({ n: stay.n, from: stay.from, to: stay.to });
    const send = async (): Promise<{ total: number; key: string }> => {
      const here = await admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: stay.id, propertySlug: villaOf(place.n).slug, checkIn: place.from, checkOut: place.to, guests: 2, revision: detail.revision, ...(detail.priceOverride ? { clearPriceOverride: true } : {}) });
      const price = changedPrice(detail, { nights, here, keep, from: detail.propertyName })!, key = world.key();
      const saved = await admin.mutation(api.bookings.commands.editBooking.editBooking, { ...changeArgs(detail, { villaId: villas[place.n], from: place.from, to: place.to }, { ...price.args, undoKey: key }), ...more });
      expect(saved?.undo, what).toBe(true);
      return { total: price.total, key };
    };
    const free = fits(place, stay);
    if (!more.leavingEarly) expect(await looks(place, stay), `${what}: what looks empty`).toBe(free);
    if (!free) {
      await expect(send(), what).rejects.toThrow();
      expect(await exact(), `${what}: a refused save changed something`).toEqual(before);
      tick(`${what} refused`);
      return;
    }
    const saved = await send();
    // An agreed price is worth the same for each night, to the satang.
    if (detail.priceOverride && keep) expect(Math.abs(saved.total - detail.priceOverride.total * nights / detail.nights), `${what}: the agreed price`).toBeLessThan(1);
    const agreed = detail.priceOverride ? keep : keep && nights === detail.nights;
    stays = stays.map((one) => one.id === stay.id ? { ...one, ...place, total: saved.total, agreed } : one);
    tick(what);
    await check(what);
    await maybeUndo(what, before, was, () => world.undo(saved));
  }

  const arrive = async (stay: Stay) => {
    await admin.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: stay.id, expectedRevision: (await world.get(stay.id))!.revision ?? 0, status: "checked_in" });
    stay.here = true;
  };
  /** Two guests are in the house, one of them at an agreed price. */
  async function open() {
    for (const [n, price] of [[0, {}], [1, { priceOverride: { total: 3_333_300, reason: "Friend of the house" } }]] as const) {
      const place = { n, from: TODAY, to: day(5) }, { id } = await world.book(n, place.from, place.to, price);
      stays = [...stays, { id, ...place, total: (await world.get(id))!.total, agreed: n === 1, paid: 0, here: false, keeps: true }];
      await arrive(stays[stays.length - 1]);
    }
  }

  async function step() {
    const stay = stays.length ? stays[pick(stays.length)] : undefined, turn = pick(13);
    if (!stay || turn < 3) {
      const place = somewhere(), before = await exact(), was = old();
      expect(await looks(place), "new: what looks empty").toBe(fits(place));
      if (!fits(place)) {
        await expect(world.book(place.n, place.from, place.to), "new").rejects.toThrow();
        expect(await exact(), "a refused new stay changed something").toEqual(before);
        return tick("new refused");
      }
      const saved = await create(place);
      await check("new");
      return await maybeUndo("new", before, was, () => world.undo(saved));
    }
    if (turn < 6) {
      // After check-in only the villa changes.
      const target = somewhere(nightsBetween(stay.from, stay.to)), place = stay.here || often(0.3) ? { n: pick(3), from: stay.from, to: stay.to } : target;
      if (place.n !== stay.n || place.from !== stay.from) await change(stay, place, "move", stay.agreed ? often(0.7) : often(0.4));
      return;
    }
    if (turn < 8) return await change(stay, { n: stay.n, from: stay.from, to: addDays(stay.to) }, "one more night", stay.agreed);
    if (turn === 8) {
      const inside = stays.filter((one) => one.from === TODAY && one.keeps && nightsBetween(one.from, one.to) > 1), stay = inside[pick(inside.length)];
      if (!stay) return;
      if (!stay.here && (await world.get(stay.id))!.status === "confirmed") {
        await arrive(stay);
        tick("arrived");
      }
      if (stay.here) return await change(stay, { n: stay.n, from: stay.from, to: day(1) }, "leaving early", stay.agreed, { leavingEarly: { reason: "Flight changed" } });
      return;
    }
    if (turn === 9) {
      if (stay.here) return;
      const before = await exact(), was = old({ n: stay.n, from: stay.from, to: stay.to }), saved = await world.cancel(stay.id);
      const { paid, id } = stay;
      expect((await everything()).bookingPayments.filter((one) => one.bookingId === id).reduce((sum, one) => sum + (one.amount as number), 0), "a cancelled stay keeps its payments").toBe(paid);
      stays = stays.filter((one) => one.id !== id);
      tick("cancel");
      await check("cancel");
      return await maybeUndo("cancel", before, was, () => world.undo(saved));
    }
    if (turn === 10) {
      const place = somewhere(1 + pick(3)), before = await exact(), was = old();
      if (!fits(place)) return expect((await world.block(place.n, place.from, place.to)).error, "a block over a stay").toBeTruthy();
      const block = await close(place);
      tick("block");
      await check("block");
      return await maybeUndo("block", before, was, () => admin.mutation(api.bookings.calendar.removeDateBlock.removeDateBlock, block));
    }
    if (turn === 11) {
      const owed = stay.total - stay.paid;
      if (owed < 200) return;
      const amount = Math.floor(owed / 2);
      await world.pay(stay.id, amount);
      stay.paid += amount;
      return tick("paid");
    }
    // Another site's calendar with one guest more or one less.
    const place = { ...somewhere(), n: 2 * pick(2) }, ranges = theirs[place.n];
    // From tomorrow on: a guest of the site who is here keeps tonight closed, also when the site lets go of them.
    if (ranges.length > 2) ranges.shift();
    else if (place.from > TODAY && fits(place)) ranges.push(place);
    await sites[place.n]!(...ranges.map((one): [string, string] => [one.from, one.to]));
    tick("import");
  }
  return { open, step, check, counts, size: () => stays.length };
}

describe("random work at the hotel desk", () => {
  it.each([11, 12, 13])("keeps every night, price and payment, and takes back exactly (%i)", async (seed) => {
    const { open, step, check, counts, size } = await desk(seed * 104_729);
    await open();
    for (let i = 0; i < 100; i++) {
      await step();
      await check(`step ${i}`);
    }
    // It really did all of it.
    expect(size()).toBeGreaterThan(2);
    for (const what of ["new", "move", "one more night", "leaving early", "cancel", "block", "import", "paid", "undone"]) expect(counts[what] ?? 0, `${what}: ${JSON.stringify(counts)}`).toBeGreaterThan(0);
  }, 60_000);
});
