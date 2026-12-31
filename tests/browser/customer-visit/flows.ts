import { expect, type Locator, type Page } from "@playwright/test";
import type { Counter, FlowRecord, Outcome } from "./counter";

/* The twelve everyday tasks, each by the shortest way that exists in the app today. */

type Run = (counter: Counter, page: Page) => Promise<void>;
export type Flow = Pick<FlowRecord, "flow" | "key" | "title" | "goal" | "canDoToday" | "limits"> & {
  run: Run;
  /** How the manager does it when the owner's way is closed to them. */
  manager?: { run: Run; how: string };
  /** The cashier starts in Checkout, with no other page. */
  cashier: { can: Outcome["can"]; how: string; run?: Run };
};

const sheet = (page: Page) => page.getByRole("dialog").last();
const phone = (counter: Counter) => counter.size === "phone";

/** Today's row for an appointment or an arrival. */
const todayRow = (page: Page, name: string) => page.getByRole("main").getByRole("link", { name: new RegExp(name) }).first();

/** A section of the admin: the sidebar on desktop; on the phone the tab bar, or Menu first. */
async function openSection(counter: Counter, page: Page, section: "Staff bookings" | "Customers") {
  if (phone(counter) && section === "Staff bookings") {
    await counter.tap(page.getByRole("link", { name: /^Spa/ }), "Spa tab");
    return;
  }
  if (phone(counter)) await counter.tap(page.getByRole("button", { name: /^Menu/ }), "Menu");
  await counter.tap(page.getByRole("link", { name: section, exact: true }).filter({ visible: true }).first(), section);
}

/** The admin search: it finds stays and every appointment, past ones too. */
async function search(counter: Counter, page: Page, name: string) {
  if (phone(counter)) await counter.tap(page.getByRole("button", { name: /^Menu/ }), "Menu");
  await counter.type(page.getByPlaceholder(/Search admin/).filter({ visible: true }), name, "Search admin");
}

async function pastVisit(counter: Counter, page: Page, name: string, date: RegExp) {
  await search(counter, page, name);
  await counter.tap(page.getByRole("region", { name: "Appointments" }).or(page.getByRole("group", { name: "Matching records" })).getByRole("link", { name: date }).first(), "the past appointment");
}

/** Till only: put James's unpaid stay on a new order. */
const cashierBalance: Run = async (counter, page) => {
  await counter.tap(page.getByRole("button", { name: /Add booking/ }), "Add booking");
  await counter.type(sheet(page).getByRole("textbox").or(sheet(page).getByRole("searchbox")).first(), "James", "search bookings");
  await counter.tap(sheet(page).getByRole("button", { name: /^Add/ }).first(), "Add the stay");
  const done = sheet(page).getByRole("button", { name: "Done" });
  if (await done.isVisible()) await counter.tap(done, "Done");
  await counter.tap(page.getByRole("button", { name: /^Cash/ }).first(), "Cash");
  await counter.tap(page.getByRole("button", { name: /^Confirm · ฿29,400/ }), "Confirm cash received");
  await expect(page.getByRole("heading", { name: /Receipt R-/ })).toBeVisible();
};

const shareReceipt: Run = async (counter, page) => {
  await counter.tap(page.getByRole("button", { name: "More receipt actions" }), "⋯ on the receipt");
  await counter.tap(page.getByRole("menuitem", { name: "Share" }).or(page.getByRole("button", { name: "Share", exact: true })), "Share");
  await expect(page.getByText(/copied/i).first()).toBeVisible();
};

export const FLOWS: Flow[] = [
  {
    flow: 1, key: "find-next-customer", title: "Find the next customer",
    goal: "See who is next (Nicha, 10:00 Thai massage) and open their booking.",
    canDoToday: "yes",
    limits: "Today shows the name and time with no tap, but only two appointments, the one in service included, and no room, step or warning. The tap opens the booking, not the customer.",
    run: async (counter, page) => {
      await counter.tap(todayRow(page, "Nicha Sutham"), "Nicha on Today");
      await expect(sheet(page).getByRole("button", { name: "Start service" })).toBeVisible();
    },
    cashier: { can: "no", how: "A cashier has Checkout only: no list of today's customers." },
  },
  {
    flow: 2, key: "mark-arrived", title: "Mark a customer arrived",
    goal: "Anna (11:30) is at the desk: mark them arrived.",
    canDoToday: "yes",
    limits: "Anna is not among Today's two rows, so staff go to the calendar.",
    run: async (counter, page) => {
      await openSection(counter, page, "Staff bookings");
      await counter.tap(page.getByRole("button", { name: /Mark arrived.*Anna Keller|Anna Keller.*Mark arrived/ }).first(), "Mark arrived (Anna)");
      await expect(page.getByRole("button", { name: /Start service.*Anna|Anna.*Start service/ }).first()).toBeVisible();
    },
    cashier: { can: "no", how: "No calendar." },
  },
  {
    flow: 3, key: "start-massage-with-questions", title: "Start a massage with its questions",
    goal: "Ask Nicha the pressure question, save it, and start the service.",
    canDoToday: "yes",
    limits: "One question, set per service; no safety questions, warnings or body map on this screen. Start does not wait for the answer.",
    run: async (counter, page) => {
      await counter.tap(todayRow(page, "Nicha Sutham"), "Nicha on Today");
      await counter.tap(sheet(page).getByRole("button", { name: /Pressure preference/ }).or(sheet(page).getByRole("combobox", { name: /Pressure preference/ })).first(), "Pressure preference");
      await counter.tap(page.getByRole("option", { name: "Medium" }), "Medium");
      await counter.tap(sheet(page).getByRole("button", { name: "Save service details" }), "Save service details");
      await counter.tap(sheet(page).getByRole("button", { name: "Start service" }), "Start service");
      await expect(sheet(page).getByText("In service").first()).toBeVisible();
    },
    cashier: { can: "no", how: "No calendar or appointment panel." },
  },
  {
    flow: 4, key: "read-last-visit-notes", title: "Read the last visit's notes",
    goal: "Read what was written at Nicha's last massage (14 Nov).",
    canDoToday: "yes",
    limits: "The customer profile lists the visit but does not link to it or show its note: staff search the appointment. Staff must know which date was the last one.",
    run: async (counter, page) => {
      await pastVisit(counter, page, "Nicha", /14 Nov/);
      await counter.see(sheet(page).getByText("Left shoulder tight. Liked slow stretching.", { exact: true }), "the note of 14 Nov");
      await counter.still("the note");
    },
    cashier: { can: "no", how: "No search of appointments and no visit notes." },
  },
  {
    flow: 5, key: "write-note-after", title: "Write a note after the massage",
    goal: "Write \"Left shoulder better.\" on Nicha's visit today.",
    canDoToday: "yes",
    limits: "Free text on the booking only, saved with the whole booking form; no quick notes.",
    run: async (counter, page) => {
      await counter.tap(todayRow(page, "Nicha Sutham"), "Nicha on Today");
      await counter.tap(sheet(page).getByRole("button", { name: /Edit appointment/ }), "Edit appointment");
      await counter.type(sheet(page).getByRole("textbox", { name: /Notes/ }), "Left shoulder better.", "Notes");
      await counter.tap(sheet(page).getByRole("button", { name: "Save", exact: true }), "Save");
      await expect(sheet(page).getByText("Left shoulder better.", { exact: true })).toBeVisible();
    },
    cashier: { can: "no", how: "No appointment panel." },
  },
  {
    flow: 6, key: "open-past-form-or-photo", title: "Open a past form or photo",
    goal: "See what Anna answered before their massage of 20 Nov. (A photo: not possible.)",
    canDoToday: "partly",
    limits: "Answers of a past booking open; there are no customer photos, signed consent forms or files anywhere in the app.",
    run: async (counter, page) => {
      await pastVisit(counter, page, "Anna", /20 Nov/);
      await counter.see(sheet(page).getByRole("button", { name: /Scent preference/ }).or(sheet(page).getByRole("combobox", { name: /Scent preference/ })).first(), "the answer: Lemongrass");
      await expect(sheet(page).getByText("Lemongrass").first()).toBeVisible();
      await counter.still("the answer");
    },
    cashier: { can: "no", how: "No appointment panel." },
  },
  {
    flow: 7, key: "register-stay-guest", title: "Register a stay guest",
    goal: "Put James in the guest register for today's arrival (name, passport number).",
    canDoToday: "yes",
    limits: "Typed by hand here: the camera reader is a per-villa setting and is off in this fixture. Nationality is optional and left empty.",
    run: async (counter, page) => {
      await counter.tap(todayRow(page, "James Porter"), "James on Today");
      await counter.tap(sheet(page).getByRole("button", { name: "Add staying guest" }), "Add staying guest");
      await counter.tap(sheet(page).getByRole("button", { name: /^Register/ }).first(), "Register");
      await counter.type(sheet(page).getByRole("textbox", { name: /Legal name/ }), "James Porter", "Legal name");
      await counter.tap(sheet(page).getByRole("button", { name: /Document type/ }).or(sheet(page).getByRole("combobox", { name: /Document type/ })).first(), "Document type");
      await counter.tap(page.getByRole("option", { name: "Passport" }), "Passport");
      await counter.type(sheet(page).getByRole("textbox", { name: /Document number/ }), "X0000004", "Document number");
      await counter.tap(page.getByRole("button", { name: "Confirm registration" }), "Confirm registration");
      await expect(page.getByText("Registered", { exact: true }).first()).toBeVisible();
    },
    cashier: { can: "no", how: "A cashier has no guest registration." },
  },
  {
    flow: 8, key: "collect-balance", title: "Collect a balance",
    goal: "Take the ฿29,400 James still owes, in cash.",
    canDoToday: "yes",
    limits: "",
    run: async (counter, page) => {
      await counter.tap(todayRow(page, "James Porter"), "James on Today");
      await counter.tap(sheet(page).getByRole("button", { name: "Take payment" }).or(sheet(page).getByRole("link", { name: "Take payment" })), "Take payment");
      await counter.tap(page.getByRole("button", { name: /^Cash/ }).first(), "Cash");
      await counter.tap(page.getByRole("button", { name: /^Confirm · ฿29,400/ }), "Confirm cash received");
      await expect(page.getByRole("heading", { name: /Receipt R-/ })).toBeVisible();
    },
    cashier: { can: "yes", how: "In Checkout: Add booking, search the guest, add the stay, take cash.", run: cashierBalance },
  },
  {
    flow: 9, key: "send-receipt", title: "Send a receipt",
    goal: "Send Nicha the receipt R-000011 of 14 Nov.",
    canDoToday: "partly",
    limits: "No email, LINE or WhatsApp send and no receipt link: Share hands the text to the phone's share sheet, or copies it, and staff paste it into another app. (A receipt link exists only as a code on the customer display just after payment, when that switch is on.)",
    run: async (counter, page) => {
      await openSection(counter, page, "Customers");
      await counter.tap(page.getByRole("main").getByText("Nicha Sutham").first(), "Nicha in the list");
      await counter.tap(sheet(page).getByRole("link", { name: /Open receipt.*R-000011/ }), "Receipt R-000011");
      await shareReceipt(counter, page);
    },
    manager: {
      how: "No Customers pages: search the appointment, open its receipt, Share.",
      run: async (counter, page) => {
        await pastVisit(counter, page, "Nicha", /14 Nov/);
        await counter.tap(sheet(page).getByRole("link", { name: /R-000011/ }), "the receipt on the appointment");
        await shareReceipt(counter, page);
      },
    },
    cashier: { can: "partly", how: "Only a receipt of today, found by its number under Orders; an older one is \"Not available\"." },
  },
  {
    flow: 10, key: "refund", title: "Refund",
    goal: "Give back the ฿1,500 of Nicha's massage of 14 Nov, with a reason.",
    canDoToday: "yes",
    limits: "The receipt of a service or stay has no Refund: it says to refund on the appointment or booking.",
    run: async (counter, page) => {
      await pastVisit(counter, page, "Nicha", /14 Nov/);
      await counter.tap(sheet(page).getByText(/Payments and refunds/), "Payments and refunds");
      await counter.tap(sheet(page).getByRole("button", { name: "Refund from receipt" }), "Refund from receipt");
      await counter.type(sheet(page).getByRole("textbox", { name: /Reason/ }), "Guest unhappy", "Reason");
      await counter.tap(sheet(page).getByRole("button", { name: /^Record refund/ }), "Record refund");
      await expect(sheet(page).getByRole("button", { name: /^Record refund/ })).toHaveCount(0);
    },
    cashier: { can: "no", how: "This receipt is older, so Checkout says Not available; and a massage or stay is refunded on its booking, which a cashier cannot open." },
  },
  {
    flow: 11, key: "book-next-visit", title: "Book the next visit",
    goal: "Book Nicha a Thai massage on 7 January 2027 at 10:00.",
    canDoToday: "partly",
    limits: "No \"book again\" from the customer or a finished visit. The new booking holds only the typed name: it is not linked to Nicha's profile (linking them is a separate step, not counted).",
    run: async (counter, page) => {
      await openSection(counter, page, "Staff bookings");
      await counter.tap(page.getByRole("button", { name: "New appointment" }).first(), "New appointment");
      await counter.tap(page.getByRole("button", { name: "How it’s paid, pressure and note" }), "More");
      await counter.tap(page.getByRole("button", { name: "Another start time, or work already done…" }), "Another start time");
      await counter.tap(sheet(page).getByRole("button", { name: /^Thai massage/ }), "Thai massage");
      await counter.tap(sheet(page).getByRole("button", { name: "Date", exact: true }), "Date");
      await counter.tap(page.getByRole("button", { name: /next month/i }), "Next month");
      await counter.tap(page.getByRole("button", { name: /January 7(th)?, 2027|7 January 2027/ }), "7 January");
      await counter.tap(sheet(page).getByRole("button", { name: "10:00", exact: true }), "10:00");
      await counter.type(sheet(page).getByRole("textbox", { name: /Guest name/ }), "Nicha Sutham", "Guest name");
      await counter.tap(sheet(page).getByRole("button", { name: /^Book Thai massage/ }), "Book");
      await expect(page.getByRole("button", { name: /^Book Thai massage/ })).toHaveCount(0);
    },
    cashier: { can: "no", how: "Checkout sells services but books no time." },
  },
  {
    flow: 12, key: "contact-customer", title: "Contact a customer",
    goal: "Call Nicha.",
    canDoToday: "partly",
    limits: "Phone and email links only. LINE or WhatsApp works only if the customer already has a chat in Chats; no chat is in this fixture.",
    run: async (counter, page) => {
      await counter.tap(todayRow(page, "Nicha Sutham"), "Nicha on Today");
      const call: Locator = sheet(page).getByRole("link", { name: "+66 81 000 4821" });
      await expect(call).toHaveAttribute("href", /^tel:/);
      await counter.tap(call, "the phone number");
    },
    cashier: {
      can: "partly", how: "Checkout, Customer, search the name: the number is shown as text, to dial by hand.",
      run: async (counter, page) => {
        await counter.tap(page.getByRole("button", { name: "Customer", exact: true }), "Customer");
        await counter.type(sheet(page).getByRole("textbox").or(sheet(page).getByRole("searchbox")).first(), "Nicha", "search customers");
        await counter.see(sheet(page).getByText(/\+66 81 000 4821/), "the number");
      },
    },
  },
];
