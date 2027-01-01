import { expect, test, type Page } from "@playwright/test";
import { FREE_TIMES_COPY } from "convex/services/private/freeTimesCopy";
import { MESSAGE_LANGUAGES } from "convex/shared/guestProfileOptions";
import { DESK_NOW, DESK_VIEWPORTS, Taps } from "./helpers/desk-taps";
import { at, bar, main, open as openCalendar, saves, THAI } from "./helpers/in-hand";

/*
 * "Free times" under a chat: three times in the guest's language for the reply box, and the one they choose booked from there.
 * Marta asks on Instagram on Thursday 12 November, 10:00. Nok and Ploy work from 9:00 to 20:00.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });
const pictures = process.env.PICTURES === "1";

let pageErrors: string[] = [];
test.beforeEach(({ page }) => { pageErrors = []; page.on("pageerror", (error) => pageErrors.push(error.message)); });
test.afterEach(() => expect(pageErrors).toEqual([]));

type Size = { width: number; height: number };
async function openChat(page: Page, size: Size = DESK_VIEWPORTS.ipad, query = "", id = "chat-marta") {
  await page.setViewportSize(size);
  await page.clock.setFixedTime(DESK_NOW);
  await page.goto(`/tests/browser/chats.html?path=/admin/chats&session=${id}${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}
const tool = (page: Page) => page.getByRole("button", { name: "Send free times" });
const window_ = (page: Page) => page.getByRole("dialog", { name: "Send free times" });
const box = (page: Page) => page.locator("#admin-reply-desktop, #admin-reply-mobile").filter({ visible: true });
const times = (page: Page) => window_(page).getByRole("list", { name: "Free times" }).getByRole("listitem");
const put = (page: Page) => window_(page).getByRole("button", { name: "Put in the reply box" });
/** Opens one choice of the window and takes a line; the list of massages is open already. */
const line = (page: Page, choice: string, name: RegExp | string) => page.getByRole("dialog", { name: choice, exact: true }).getByRole("button", { name });
const pick = async (page: Page, choice: string, name: RegExp | string) => { await window_(page).getByRole("button", { name: new RegExp(`^${choice}:`) }).click(); await line(page, choice, name).click(); };
const massage = (page: Page, name: RegExp) => line(page, "Massage", name);
const sent = (page: Page) => page.evaluate(() => (window as unknown as { fixtureCalls: [string, unknown][] }).fixtureCalls.map(([name]) => name));
const shot = async (page: Page, name: string) => { if (pictures) await page.screenshot({ path: test.info().outputPath(`${name}.png`) }); };

for (const size of ["ipad", "phone"] as const) {
  test(`three times are in the reply box after three taps, below what was typed, and nothing is sent (${size})`, async ({ page }) => {
    await openChat(page, DESK_VIEWPORTS[size]);
    await box(page).fill("Hello Marta!");
    const t = new Taps(page);
    await t.tap(tool(page), "Free times");
    // The list of massages is open already: nothing else can be done first.
    await t.tap(massage(page, /^Thai massage/), "the massage");
    await expect(times(page)).toHaveText([/Thu 12 Nov.*11:00.*Book/, /Thu 12 Nov.*14:00.*Book/, /Thu 12 Nov.*18:00.*Book/]);
    await expect(window_(page)).toContainText("In English: no other language was noticed. Nothing is held.");
    await shot(page, `window-${size}`);
    await t.tap(put(page), "Put in the reply box");
    await expect(window_(page)).toHaveCount(0);
    // On a phone the chat is a window over the page, and its own box says enough.
    if (size === "ipad") await expect(page.getByText("The times are in the reply box.")).toBeVisible();
    await expect(box(page)).toHaveValue("Hello Marta!\n\nThai massage, 60 minutes, for one person: ฿1,200.\nFree right now:\n• Thu, Nov 12, 2026 · 11:00\n• Thu, Nov 12, 2026 · 14:00\n• Thu, Nov 12, 2026 · 18:00\nTell us what suits you.");
    expect(t.summary()).toMatchObject({ taps: 3, typed: 0, scrolls: 0 });
    expect(await sent(page)).toEqual([]);
    // The box stands at what was just added, not at the greeting above it.
    await expect.poll(() => box(page).evaluate((one) => one.scrollHeight - one.clientHeight - one.scrollTop)).toBeLessThanOrEqual(2);
    await shot(page, `reply-${size}`);
  });
}

test("another length, two people, another day and time change the words", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await pick(page, "Length", /^90 min/);
  await pick(page, "People", "2 people");
  await pick(page, "Day 2", /^Sat 14 Nov/);
  await expect(times(page).nth(1)).toContainText("18:00");
  await expect(times(page).nth(2)).toContainText("Sat 14 Nov");
  await pick(page, "Time 3", "15:30");
  await put(page).click();
  await expect(box(page)).toHaveValue("Thai massage, 90 minutes, for 2 people together: ฿3,400 in total.\nFree right now:\n• Thu, Nov 12, 2026 · 11:00\n• Thu, Nov 12, 2026 · 18:00\n• Sat, Nov 14, 2026 · 15:30\nTell us what suits you.");
});

test("once the guest chose, it opens with the same times; the one that went says so and Book opens the calendar with it", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await put(page).click();
  await expect(window_(page)).toHaveCount(0);
  await page.evaluate((start) => window.chatTimes.take(start), at(14));
  const t = new Taps(page);
  await t.tap(tool(page), "Free times");
  await expect(times(page)).toHaveText([/11:00/, /14:00.*Taken now/, /18:00/]);
  await expect(window_(page).getByText("Taken now")).toHaveCount(1);
  await shot(page, "taken");
  // Written again, the one that is gone is left out.
  const book = window_(page).getByRole("link", { name: "Book Thu 12 Nov, 18:00" });
  await expect(book).toHaveAttribute("href", `/admin/staff/calendar?date=2026-11-12&at=18%3A00&new=1&service=${THAI}&minutes=60&people=1&chat=chat-marta`);
  await t.tap(book, "Book");
  await expect(page).toHaveURL(/\/admin\/staff\/calendar\?date=2026-11-12&at=18%3A00&new=1/);
  expect(t.summary()).toMatchObject({ taps: 2, scrolls: 0 });
});

test("a time that is over is left out, and another takes its place in one press", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await expect(times(page)).toHaveCount(3);
  // Left open while somebody was at the desk: 11:00 is over before the page's clock has moved.
  await page.clock.setFixedTime(new Date("2026-11-12T12:10:00+07:00"));
  await put(page).click();
  await expect(window_(page).getByRole("status")).toHaveText("11:00 is over.");
  await expect(times(page)).toHaveText([/14:00/, /18:00/, /^Add a time$/]);
  expect(await box(page).inputValue()).toBe("");
  await shot(page, "over");
  await put(page).click();
  await expect(box(page)).toHaveValue(/now:\n• Thu, Nov 12, 2026 · 14:00\n• Thu, Nov 12, 2026 · 18:00\nTell/);
  // Opened again later: 14:00 is over too. It isn't called taken, and nobody says the week has no more.
  await page.clock.setFixedTime(new Date("2026-11-12T14:20:00+07:00"));
  await tool(page).click();
  await expect(times(page)).toHaveText([/18:00/, /^Add a time$/]);
  await expect(window_(page).getByText(/Taken now|No other free time/)).toHaveCount(0);
  const t = new Taps(page);
  await t.tap(times(page).getByRole("button", { name: "Add a time" }), "Add a time");
  // An hour at least to come, and two hours from the other.
  await expect(times(page)).toHaveText([/15:30/, /18:00/, /^Add a time$/]);
  expect(t.summary()).toMatchObject({ taps: 1, scrolls: 0 });
  await expect(window_(page).getByRole("status")).toHaveCount(0);
});

test("all three are over: three new ones are looked up", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await expect(times(page)).toHaveCount(3);
  await page.clock.setFixedTime(new Date("2026-11-12T18:30:00+07:00"));
  await put(page).click();
  await expect(window_(page).getByRole("status")).toHaveText("11:00, 14:00, 18:00 are over.");
  await expect(times(page)).toHaveText([/Fri 13 Nov/, /Fri 13 Nov/, /Fri 13 Nov/]);
  await expect(put(page)).toBeEnabled();
});

test("opened again after one of three was taken: Add a time, not that the week has no more", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await pick(page, "Time 1", "12:00");
  await page.evaluate((start) => window.chatTimes.take(start), at(14));
  await expect(window_(page).getByText("Taken now")).toBeVisible();
  await put(page).click();
  await tool(page).click();
  await expect(times(page)).toHaveText([/12:00/, /18:00/, /^Add a time$/]);
});

test("over a slow line: two times changed one after the other are both changed, and Book goes to the one chosen", async ({ page }) => {
  await openChat(page, DESK_VIEWPORTS.ipad, "&late=1500");
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await expect(times(page)).toHaveCount(3);
  await pick(page, "Time 1", "12:00");
  await expect(times(page).first().getByRole("link")).toHaveAttribute("href", /at=12%3A00/, { timeout: 700 });
  // Its words aren't there yet.
  await expect(put(page)).toBeDisabled();
  await pick(page, "Time 2", "15:00");
  await expect(put(page)).toBeEnabled({ timeout: 10_000 });
  await expect(times(page)).toHaveText([/12:00/, /15:00/, /18:00/]);
});

test("the list of times opens where the chosen one is", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await window_(page).getByRole("button", { name: /^Time 3:/ }).click();
  await expect(line(page, "Time 3", "18:00")).toBeInViewport({ ratio: 1 });
  await shot(page, "list-at-chosen");
});

test("more than the reply box holds says so, and what was typed stays as it was", async ({ page }) => {
  await openChat(page);
  const typed = "a".repeat(900);
  await box(page).fill(typed);
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await put(page).click();
  await expect(window_(page).getByRole("alert")).toHaveText("The times don’t fit in the reply box with what you typed. Shorten that first.");
  await shot(page, "too-long");
  await expect(box(page)).toHaveValue(typed);
});

test("another chat opened: the window is gone, also back in the first one", async ({ page }) => {
  await openChat(page);
  await tool(page).click();
  await expect(window_(page)).toBeVisible();
  const go = (id: string) => page.evaluate((id) => (window as unknown as { fixtureRouter: { push: (href: string) => void } }).fixtureRouter.push(`/admin/chats?session=${id}`), id);
  for (const [id, name] of [["chat-anna", /Anna/], ["chat-marta", /Marta/]] as const) {
    await go(id);
    await expect(page.getByRole("heading", { name }).first()).toBeVisible();
    await expect(tool(page)).toBeVisible();
    await expect(window_(page)).toHaveCount(0);
  }
});

for (const size of ["ipad", "phone"] as const) {
  test(`the 24 hours to reply are over: no such button, and the window goes (${size})`, async ({ page }) => {
    await page.setViewportSize(DESK_VIEWPORTS[size]);
    await page.clock.install({ time: DESK_NOW });
    await page.goto("/tests/browser/chats.html?path=/admin/chats&session=chat-marta");
    await page.locator("[data-fixture-ready]").waitFor();
    await tool(page).click();
    await expect(window_(page)).toBeVisible();
    await page.clock.fastForward("21:00:00");
    await expect(page.getByText("Instagram reply window has ended").first()).toBeVisible();
    await expect(window_(page)).toHaveCount(0);
    await expect(tool(page)).toHaveCount(0);
    await shot(page, `window-over-${size}`);
  });
}

const FROM_CHAT = `&date=2026-11-12&at=14:00&new=1&service=${THAI}&minutes=60&people=1&chat=chat-marta`;
for (const size of ["ipad", "phone"] as const) {
  test(`Book opens the calendar with the massage, the time and the guest in the bar: one more tap (${size})`, async ({ page }) => {
    await openCalendar(page, size, FROM_CHAT);
    await expect(bar(page)).toContainText("Marta");
    await expect(main(page)).toContainText("14:00");
    await shot(page, `bar-${size}`);
    const t = new Taps(page);
    await t.tap(main(page), "Book");
    await expect.poll(() => saves(page)).toMatchObject([{ start: at(14), chatSessionId: "chat-marta", people: [{ serviceId: THAI, guestName: "Marta Silva", guestPhone: "+351 555 010 020", guestEmail: "marta@example.com", guestLocale: "es" }] }]);
    expect(t.summary()).toMatchObject({ taps: 1, scrolls: 0 });
  });
}

test("a time that is gone by then is not in the hand: the bar says what is free instead, with the guest in it", async ({ page }) => {
  await openCalendar(page, "ipad", FROM_CHAT.replace("at=14:00", "at=09:15"));
  await expect(bar(page)).toContainText("Marta");
  await expect(main(page)).toContainText("10:00");
  await expect(main(page)).not.toContainText("09:15");
});

test("the full form keeps the chat", async ({ page }) => {
  await openCalendar(page, "ipad", FROM_CHAT);
  await expect(bar(page)).toContainText("Marta");
  await bar(page).getByRole("button", { name: "How it’s paid, pressure and note" }).click();
  await page.getByRole("button", { name: "Another start time, or work already done…" }).click();
  await page.getByRole("dialog", { name: "New appointment" }).getByRole("button", { name: /^(Book|Create|Save)/ }).last().click();
  await expect.poll(() => saves(page, "createAppointment")).toMatchObject([{ chatSessionId: "chat-marta", guestName: "Marta Silva" }]);
});

test("over a slow line the bar opens once it knows the guest, and not without them before", async ({ page }) => {
  // All the bar ever said, from the first moment it was there.
  await page.addInitScript(() => {
    const said: string[] = (window as unknown as { barSaid: string[] }).barSaid = [];
    new MutationObserver(() => { const text = document.querySelector("[data-testid=in-hand]")?.textContent; if (text && text !== said.at(-1)) said.push(text); }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await openCalendar(page, "ipad", `${FROM_CHAT}&late=800`);
  await expect(bar(page)).toContainText("Marta");
  await expect(main(page)).toContainText("14:00");
  const said = await page.evaluate(() => (window as unknown as { barSaid: string[] }).barSaid);
  expect([said.length > 0, said.filter((text) => !text.includes("Marta"))]).toEqual([true, []]);
  // What it read from the address is gone from it: a reload opens the calendar alone.
  const address = () => page.evaluate(() => document.body.dataset.navigation ?? "");
  await expect.poll(address).toMatch(/^\/admin|^\/\?/);
  expect(await address()).not.toMatch(/new=1|chat=|service=/);
});

test("a chat that says nothing of the guest, and a massage no longer on sale, open the bar as usual", async ({ page }) => {
  await openCalendar(page, "ipad", `${FROM_CHAT}&nobodyChat`);
  await expect(main(page)).toContainText("14:00");
  await expect(bar(page)).toContainText("Choose guest");
  await openCalendar(page, "ipad", FROM_CHAT.replace(THAI, "fxsvc999999"));
  await expect(main(page)).toContainText("14:00");
  await expect(bar(page)).toContainText("Choose guest");
});

test("no free place in the week says so, and nothing can be put in the reply", async ({ page }) => {
  await openChat(page, DESK_VIEWPORTS.ipad, "&fullSpa");
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await expect(window_(page)).toContainText("No free place in the week from Thu 12 Nov. Choose another day.");
  await expect(put(page)).toBeDisabled();
});

test("without the right to book there is no such button", async ({ page }) => {
  await openChat(page, DESK_VIEWPORTS.ipad, "&mayNotBook");
  await expect(box(page)).toBeVisible();
  await expect(page.getByRole("group", { name: "Chat tools" })).toBeVisible();
  await expect(tool(page)).toHaveCount(0);
});

test("a slow answer says what it is doing, and the window doesn’t jump", async ({ page }) => {
  await openChat(page, DESK_VIEWPORTS.phone, "&late=300");
  await tool(page).click();
  await massage(page, /^Thai massage/).click();
  await expect(window_(page).getByRole("status")).toContainText("Looking for free times…");
  await expect(times(page)).toHaveCount(3);
});

test("the words fit the reply box of a phone in every language", async ({ page }) => {
  for (const locale of MESSAGE_LANGUAGES) {
    // Each from a fresh browser: a chat with times sent opens with those, and keeps what was typed.
    await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* the first page is empty */ } });
    await openChat(page, DESK_VIEWPORTS.phone, `&locale=${locale}`);
    await tool(page).click();
    await massage(page, /^Thai massage/).click();
    await put(page).click();
    // This language alone, whole: what it is, "free right now", the three times and how to answer.
    const [, free, , answer] = FREE_TIMES_COPY[locale].one.split("\n"), lines = (await box(page).inputValue()).split("\n");
    expect([lines[1], ...lines.slice(5)], locale).toEqual([free, answer]);
    expect(lines.slice(2, 5).map((one) => one.replace(/^• .+ · /, "")), locale).toEqual(["11:00", "14:00", "18:00"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), locale).toBe(0);
    await shot(page, `words-${locale}`);
  }
});

test("how it looks", async ({ page }) => {
  test.skip(!pictures, "Pictures are made by hand: PICTURES=1");
  for (const theme of ["light", "dark"]) for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
    await openChat(page, size, `&theme=${theme}&manyMassages&locale=de`);
    await shot(page, `chat-${theme}-${size.width}`);
    await tool(page).click();
    await expect(page.getByText("Hot stone").first()).toBeVisible();
    await shot(page, `choose-${theme}-${size.width}`);
    await massage(page, /^Thai massage/).click();
    await expect(times(page)).toHaveCount(3);
    await shot(page, `times-${theme}-${size.width}`);
  }
});
