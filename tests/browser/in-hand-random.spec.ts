import { expect, test, type Page } from "@playwright/test";
import { bar, guests, main, open, saves, search } from "./helpers/in-hand";

/*
 * Random presses on the day with a booking in the hand, while somebody at another desk books, adds breaks and changes
 * the settings, also between press and release. Checked by a plain rule written here: nobody in two places at once, and
 * the one booking that makes room goes to somebody who is free at its own time.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

type Facts = { names: Record<string, string>; busy: { staffId: string; start: number; end: number; bed: boolean; guest?: string }[]; from: number; to: number; can: string[]; size: number; /** None, or never more in use than this. */ beds: number };
const MIN = 60_000;
/** The day, as somebody would read it off the page: who has what until when, with the time to get the room ready. */
const facts = (page: Page) => page.evaluate((): Facts => {
  let read: Facts | null = null;
  window.desk.spa((spa) => {
    const [service] = spa.services, midnight = Date.parse("2026-11-12T00:00:00+07:00"), hour = (text: string) => midnight + (Number(text.slice(0, 2)) * 60 + Number(text.slice(3))) * 60_000;
    read = {
      names: Object.fromEntries(spa.staff.map((one) => [one.name.split(" ")[0], one._id])),
      busy: [...spa.appointments.filter((one) => one.status !== "cancelled" && one.status !== "no_show").map((one) => ({ staffId: one.staffId as string, start: one.start, end: one.blockedUntil, bed: spa.services.find((service) => service._id === one.serviceId)?.usesBed !== false, guest: one.guestName.split(" ")[0] || "The other guest" })), ...spa.breaks.map((one) => ({ ...one, bed: false }))],
      from: Math.max(hour(spa.hours.from), Date.now()), to: hour(spa.hours.to), can: service.staffIds, size: (service.durationMin + service.bufferMin) * 60_000, beds: spa.beds.have,
    };
  });
  return read!;
});
const at = (time: string) => Date.parse(`2026-11-12T${time}:00+07:00`);
const isFree = ({ busy, from, to, can, size, beds }: Facts, staffId: string, start: number) => {
  const until = start + size, during = busy.filter((one) => one.start < until && start < one.end);
  const inUse = (moment: number) => during.filter((one) => one.bed && one.start <= moment && moment < one.end).length;
  return can.includes(staffId) && start >= from && until <= to && !during.some((one) => one.staffId === staffId)
    && (!beds || [start, ...during.map((one) => one.start)].every((moment) => moment < start || inUse(moment) < beds));
};
/** "10:00 with Ploy", as the button says it, and "Anna goes to Nok" when one other booking makes room. */
type Said = [time: string, name: string, guest?: string, to?: string];
const said = async (page: Page) => { const [, ...says] = (/(\d\d:\d\d) with (\w+)(?:[^]*· (.+) goes to (\w+))?/.exec(await main(page).innerText()) ?? []).filter((one) => one !== undefined); return says.length ? says as Said : undefined; };
/** Whether they can have it: it is empty, or the only one in the way can go to the other therapist at its own time. */
const canHave = (day: Facts, [time, name, guest, to]: Said) => {
  const start = at(time), staffId = day.names[name], inTheWay = day.busy.filter((one) => one.staffId === staffId && one.start < start + day.size && start < one.end);
  if (!guest) return isFree(day, staffId, start);
  const [one] = inTheWay, other = day.names[to!];
  return inTheWay.length === 1 && one.guest === guest && one.start >= day.from && other !== staffId && !day.busy.some((busy) => busy.staffId === other && busy.start < one.end && one.start < busy.end)
    && isFree({ ...day, busy: day.busy.map((busy) => busy === one ? { ...one, staffId: other } : busy) }, staffId, start);
};

for (const [size, seed] of [["ipad", 20261112], ["phone", 7]] as const) {
  test(`whatever is pressed, and whoever else books meanwhile, nobody is in two places and the button does what it said (${size})`, async ({ page }) => {
    test.setTimeout(120_000);
    let state = seed;
    const next = () => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296, pick = <T,>(of: readonly T[]) => of[Math.floor(next() * of.length)];
    const faults: string[] = [], done: Record<string, number> = {};
    page.on("pageerror", (error) => faults.push(error.message));
    await open(page, size, "&tabbar");
    const start = async () => {
      await page.getByRole("button", { name: "New appointment" }).first().click();
      await guests(page).getByRole("button", { name: /^Walk-in/ }).click();
      await expect(search(page)).toHaveCount(0);
    };
    await start();
    /** Somebody at another desk; `there`: who wants the very same place. */
    const meanwhile = async (there?: Said) => {
      const day = await facts(page), same = there && next() < 0.5, what = same ? 0.5 : next();
      const staffId = same ? day.names[there[1]] : pick(day.can), begins = same ? at(there[0]) : day.from + Math.floor(next() * 36) * 15 * MIN;
      if (what < 0.7) {
        if (isFree(day, staffId, begins)) await page.evaluate(({ staffId, begins, rest }) => window.desk.spa((spa) => {
          if (rest) spa.breaks.push({ staffId: staffId as never, start: begins, end: begins + 30 * 60_000 });
          else spa.add({ staffId: staffId as never, serviceId: spa.services[0]._id, start: begins, guestName: "Other Desk", guestPhone: "" });
        }), { staffId, begins, rest: what < 0.2 });
      } else await page.evaluate(([rule, have]) => window.desk.spa((spa) => { spa.rule = rule; spa.beds = { have, whenFull: "never" }; }), [pick(["soonest", "fill_gaps", "fair_turns"] as const), pick([0, 0, 2, 3])] as const);
    };
    /** Presses, lets something happen or not, and lets go. */
    const press = async (box: { x: number; y: number; width: number; height: number }, there: Said) => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      if (next() < 0.4) await meanwhile(there);
      await page.mouse.up();
    };
    for (let step = 0; step < 60; step++) {
      const where = `step ${step}, seed ${seed}`;
      if (!await bar(page).count()) await start();
      if (next() < 0.3) await meanwhile();
      await expect(main(page)).not.toHaveText(/Saving|Looking/);
      const day = await facts(page), places = page.locator("[data-empty-place]");
      // Everything drawn as empty is empty, by the plain rule.
      for (const label of await places.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")!))) {
        const [, name, time] = /^(\w+), (\d\d:\d\d)/.exec(label)!;
        if (!isFree(day, day.names[name], at(time))) faults.push(`${where}: "${label}" is drawn, but isn't free`);
      }
      const held = await said(page);
      if (!held) {
        // A full day: nothing may be drawn, and tomorrow morning it is empty again.
        if (await places.count()) faults.push(`${where}: no place in the bar, but ${await places.count()} on the calendar`);
        await page.evaluate(() => window.desk.spa((spa) => { spa.appointments.splice(2); spa.breaks.splice(0); spa.beds = { have: 0, whenFull: "warn" }; }));
        done.full = (done.full ?? 0) + 1;
        continue;
      }
      if (!canHave(day, held)) faults.push(`${where}: holds ${held.join(", ")}, which isn't free`);
      if (held[2] && await places.count()) faults.push(`${where}: somebody makes room, but ${await places.count()} places are empty`);
      const what = next();
      if (what < 0.45 && await places.count()) {
        const tile = places.nth(Math.floor(next() * await places.count()));
        await tile.scrollIntoViewIfNeeded();
        const [label, box] = [await tile.getAttribute("aria-label"), (await tile.boundingBox())!];
        const [, name, time] = /^(\w+), (\d\d:\d\d)/.exec(label!)!;
        await press(box, [time, name]);
        await page.waitForTimeout(60);
        const now = await said(page);
        if (now?.join() !== [time, name].join() && isFree(await facts(page), day.names[name], at(time))) faults.push(`${where}: pressed "${label}", holds ${now?.join(" with ")}`);
        done.places = (done.places ?? 0) + 1;
      } else if (what < 0.6) {
        const other = bar(page).getByRole("button", { name: pick(["Later", "Earlier"]) });
        // There is no next place when somebody has to make room for this one.
        if (await other.count() && await other.isEnabled()) await other.click();
        done.steps = (done.steps ?? 0) + 1;
      } else {
        const before = (await saves(page)).length;
        await press((await main(page).boundingBox())!, held);
        // What was on the button when it was pressed is what is saved, or it says why not.
        await expect.poll(async () => (await saves(page)).length).toBe(before + 1);
        const sent = (await saves(page)).at(-1)!, free = canHave(day, held);
        if (sent.start !== at(held[0]) || sent.people[0].staffId !== day.names[held[1]]) faults.push(`${where}: the button said ${held.join(" with ")}, saved ${new Date(sent.start).toISOString()} ${sent.people[0].staffId}`);
        if (sent.makeRoom?.staffId !== (held[3] && day.names[held[3]])) faults.push(`${where}: the button said ${held.join(", ")}, and sent ${JSON.stringify(sent.makeRoom)}`);
        if (held[2]) done.room = (done.room ?? 0) + 1;
        const refused = bar(page).getByRole("alert");
        await expect(bar(page).and(page.locator(":not(:has([role=alert]))"))).toHaveCount(0, { timeout: 3000 });
        done[await refused.count() ? "refused" : "saved"] = (done[await refused.count() ? "refused" : "saved"] ?? 0) + 1;
        expect(free).toBe(true);
        if (!await refused.count() && next() < 0.6) {
          await page.getByRole("button", { name: "Undo", exact: true }).click();
          await expect(bar(page)).toHaveCount(1);
          done.undone = (done.undone ?? 0) + 1;
        }
        await page.waitForTimeout(340);
      }
    }
    // Nobody is in two places at once.
    const { busy } = await facts(page);
    for (const [i, one] of busy.entries()) for (const other of busy.slice(i + 1)) if (one.staffId === other.staffId && one.start < other.end && other.start < one.end) faults.push(`${one.staffId} twice at ${new Date(Math.max(one.start, other.start)).toISOString()}`);
    expect(faults).toEqual([]);
    expect(Object.keys(done)).toEqual(expect.arrayContaining(["places", "refused", "saved", "steps", "undone"]));
  });
}
