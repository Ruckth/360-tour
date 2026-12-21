// @vitest-environment happy-dom
import { chooseOption, openSelect } from "../support/select-field";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";

const state = vi.hoisted(() => ({
  consent: undefined as unknown,
  audiences: undefined as unknown,
  writes: [] as [string, unknown][],
  fail: "" as string,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === "pos/customerConsent:customerConsent") return state.consent;
    if (name === "pos/customerOutreach:audiences") return state.audiences;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => async (args: unknown) => {
    state.writes.push([getFunctionName(ref), args]);
    if (state.fail) throw new Error(state.fail);
    return { changed: 1 };
  },
}));
// Forms sit inside a dialog on screen; Radix needs its context, so render the parts plainly here.
vi.mock("@/components/ui/dialog", async (original) => ({
  ...(await original<object>()),
  DialogHeader: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement("h2", null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement("p", null, children),
}));

import { ConsentCard, RecordConsentForm, WithdrawForm } from "@/components/admin/customers/ConsentCard";
import { OccasionFields, OccasionsForm, occasionDraft, occasionsText, readOccasions, type OccasionDraft } from "@/components/admin/customers/Occasions";
import { AudiencesView } from "@/components/admin/marketing/AudiencesCard";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { MARKETING_CONSENT_V1, MARKETING_WITHDRAWAL_V1 } from "convex/shared/customerConsent";

const customerId = "cust_1" as Id<"customers">;
const channel = (name: string, granted: boolean | null, extra: Record<string, unknown> = {}) => ({ channel: name, granted, source: granted === null ? null : "in_person", at: granted === null ? null : Date.UTC(2026, 10, 3), by: granted === null ? null : "Mali", wording: granted === null ? null : "v1", ...extra });
type ConsentData = Parameters<typeof RecordConsentForm>[0]["consent"];
const consent = (overrides: Record<string, unknown> = {}): ConsentData => ({
  channels: [channel("email", true), channel("phone", null), channel("line", false, { source: "guest_message" }), channel("whatsapp", null), channel("messenger", null)],
  history: [{ key: "1:email", channel: "email", granted: true, source: "in_person", at: Date.UTC(2026, 10, 3), by: "Mali", wording: "v1", wordingText: MARKETING_CONSENT_V1.text }],
  more: false,
  wording: { version: MARKETING_CONSENT_V1.version, text: MARKETING_CONSENT_V1.text },
  withdrawal: { version: MARKETING_WITHDRAWAL_V1.version, text: MARKETING_WITHDRAWAL_V1.text },
  ...overrides,
}) as unknown as ConsentData;

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { consent: undefined, audiences: undefined, writes: [], fail: "" });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const alertText = () => document.querySelector('[role="alert"]')?.textContent;

describe("Marketing consent card", () => {
  it("shows each channel as Agreed, Withdrawn or Not asked, with how and when, and Withdraw on agreed ones only", async () => {
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: true, canGrant: true, onSaved: () => {} })));
    expect(document.body.textContent).toContain("Loading consent");
    state.consent = consent();
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: true, canGrant: true, onSaved: () => {} })));
    const rows = [...document.querySelectorAll('ul[aria-label="Consent by channel"] > li')].map((li) => li.textContent);
    expect(rows[0]).toContain("Email");
    expect(rows[0]).toMatch(/Agreed · .* · In person · Mali/);
    expect(rows[1]).toContain("Not asked");
    expect(rows[2]).toMatch(/Withdrawn · .* · Message from the guest/);
    expect(document.querySelectorAll('button[aria-label$="consent"]')).toHaveLength(1);
    expect(document.querySelector('button[aria-label="Withdraw Email consent"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Off until the guest agrees.");
    await act(async () => button("Show consent history")!.click());
    expect(document.querySelector('ol[aria-label="Consent history"]')?.textContent).toContain("Email · Agreed");
    expect(document.querySelector('ol[aria-label="Consent history"]')?.textContent).toContain("wording v1");
  });

  it("records a refusal on a Not asked channel through the withdrawal wording", async () => {
    state.consent = consent();
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: true, canGrant: true, onSaved: () => {} })));
    expect(document.querySelectorAll('button[aria-label$="refusal"]')).toHaveLength(3);
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Record WhatsApp refusal"]')!.click());
    expect(document.body.textContent).toContain("The guest said no to marketing on this channel.");
    expect(document.querySelector("blockquote")?.textContent).toBe(MARKETING_WITHDRAWAL_V1.text);
    await act(async () => input('input[name="source"][value="in_person"]').click());
    // The dialog's own submit button (the rows have Record refusal links too).
    await act(async () => document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click());
    expect(state.writes.at(-1)).toEqual(["pos/customerConsent:withdrawConsent", { customerId, channel: "whatsapp", source: "in_person", wording: "withdrawal-v1" }]);
  });

  it("shows the wording behind each history entry on request", async () => {
    state.consent = consent();
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: true, canGrant: true, onSaved: () => {} })));
    await act(async () => button("Show consent history")!.click());
    const disclosure = document.querySelector('ol[aria-label="Consent history"] details')!;
    expect(disclosure.querySelector("summary")?.textContent).toBe("Wording shown");
    expect(disclosure.textContent).toContain(MARKETING_CONSENT_V1.text);
  });

  it("offers no actions on a read-only profile, and no Record consent on an archived one", async () => {
    state.consent = consent();
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: false, canGrant: false, onSaved: () => {} })));
    expect(button("Record consent")).toBeUndefined();
    expect(button("Withdraw")).toBeUndefined();
    expect(button("Record refusal")).toBeUndefined();
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: true, canGrant: false, onSaved: () => {} })));
    expect(button("Record consent")).toBeUndefined();
    expect(button("Withdraw")).toBeDefined();
  });
});

describe("focus after a withdrawal", () => {
  it("moves focus to the card heading, since the Withdraw button is gone", async () => {
    state.consent = consent();
    await act(async () => root.render(createElement(ConsentCard, { customerId, canEdit: true, canGrant: true, onSaved: () => {} })));
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Withdraw Email consent"]')!.click());
    await act(async () => input('input[name="source"][value="in_person"]').click());
    await act(async () => button("Withdraw consent")!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(document.activeElement?.textContent).toBe("Marketing consent");
  });
});

describe("consent wording", () => {
  it("doesn't call the post-stay feedback email marketing, and says so in both versions", () => {
    expect(MARKETING_CONSENT_V1.text).not.toMatch(/review request/i);
    for (const text of [MARKETING_CONSENT_V1.text, MARKETING_WITHDRAWAL_V1.text]) expect(text).toContain("Messages about a booking or bill you already have, and one feedback email after a stay, are not affected.");
  });
});

describe("Record consent dialog", () => {
  it("shows the wording and its version, keeps agreed channels fixed, and needs channels and a source", async () => {
    const saved: string[] = [];
    await act(async () => root.render(createElement(RecordConsentForm, { customerId, consent: consent(), onCancel: () => {}, onSaved: (message: string) => saved.push(message) })));
    expect(document.querySelector("blockquote")?.textContent).toBe(MARKETING_CONSENT_V1.text);
    expect(document.body.textContent).toContain("Wording v1");
    const email = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0];
    expect([email.checked, email.disabled]).toEqual([true, true]);
    expect(document.body.textContent).toContain("Email · already agreed");
    await act(async () => button("Record consent")!.click());
    expect(alertText()).toBe("Choose the channels the guest agreed to.");
    const box = (label: string) => [...document.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.trim() === label)!.querySelector("input")!;
    await act(async () => box("LINE").click());
    await act(async () => box("WhatsApp").click());
    await act(async () => button("Record consent")!.click());
    expect(alertText()).toBe("Choose how the guest told you.");
    await act(async () => input('input[name="source"][value="written_form"]').click());
    await act(async () => button("Record consent")!.click());
    // It names the wording version it showed, so the server can refuse a changed one.
    expect(state.writes).toEqual([["pos/customerConsent:recordConsent", { customerId, channels: ["line", "whatsapp"], source: "written_form", wording: "v1" }]]);
    expect(saved).toEqual(["Consent recorded."]);
    // Each choice is a 44px target.
    expect(document.querySelector("label.min-h-11")).not.toBeNull();
  });

  it("withdraws one channel with its source, and keeps the server's refusal in the dialog", async () => {
    await act(async () => root.render(createElement(WithdrawForm, { customerId, channel: "email", wording: { version: MARKETING_WITHDRAWAL_V1.version, text: MARKETING_WITHDRAWAL_V1.text }, onCancel: () => {}, onSaved: () => {} })));
    // The withdrawal's own wording and version, not the grant's.
    expect(document.querySelector("blockquote")?.textContent).toBe(MARKETING_WITHDRAWAL_V1.text);
    expect(document.body.textContent).toContain("Wording withdrawal-v1");
    expect(document.body.textContent).toContain("The withdrawal is recorded and kept");
    await act(async () => input('input[name="source"][value="phone_call"]').click());
    state.fail = "Customer not found";
    await act(async () => button("Withdraw consent")!.click());
    expect(alertText()).toBe("Customer not found");
    expect(state.writes.at(-1)).toEqual(["pos/customerConsent:withdrawConsent", { customerId, channel: "email", source: "phone_call", wording: "withdrawal-v1" }]);
  });
});

describe("occasions", () => {
  function Harness({ start }: { start: OccasionDraft }) {
    const [value, setValue] = useState(start);
    return createElement("div", null, createElement(OccasionFields, { value, onChange: setValue }), createElement("output", null, JSON.stringify(readOccasions(value))));
  }
  const pick = async (label: string, value: string) => {
    await chooseOption(document.querySelector<HTMLButtonElement>(`button[id$="${label}"]`)!, value);
  };

  it("edits a month and a day each, never a year, and offers 29 Feb", async () => {
    await act(async () => root.render(createElement(Harness, { start: occasionDraft({ birthday: "01-31", anniversary: null }) })));
    expect(document.body.textContent).toContain("Month and day only. We never ask for the year.");
    expect(document.querySelector('button[id$="birthday-month"]')).not.toBeNull();
    expect(document.querySelectorAll('button[role="combobox"]')).toHaveLength(4);
    // February offers 29 days; moving 31 Jan to February clears the day rather than keeping one February lacks.
    await pick("birthday-month", "February");
    const days = await openSelect(document.querySelector<HTMLButtonElement>('button[id$="birthday-day"]')!);
    expect(days.at(-1)?.textContent).toBe("29");
    expect(JSON.parse(document.querySelector("output")!.textContent!)).toEqual({ value: null, problem: "Birthday: choose both a month and a day, or neither." });
    await act(async () => days.at(-1)!.click());
    expect(JSON.parse(document.querySelector("output")!.textContent!)).toEqual({ value: { birthday: "02-29", anniversary: null }, problem: null });
  });

  it("saves against the revision the form opened on, and keeps the server's refusal in the form", async () => {
    const saved: string[] = [];
    await act(async () => root.render(createElement(OccasionsForm, { customerId, saved: { birthday: "05-01", anniversary: null, revision: 3 }, onCancel: () => {}, onSaved: (message: string) => saved.push(message) })));
    // The saved values change underneath the open form: it still sends revision 3.
    await act(async () => root.render(createElement(OccasionsForm, { customerId, saved: { birthday: "06-01", anniversary: null, revision: 4 }, onCancel: () => {}, onSaved: (message: string) => saved.push(message) })));
    state.fail = "Someone changed this. Review it again.";
    await act(async () => button("Save occasions")!.click());
    expect(alertText()).toBe("Someone changed this. Review it again.");
    expect(state.writes.at(-1)).toEqual(["pos/customerConsent:setOccasions", { customerId, expectedRevision: 3, birthday: "05-01", anniversary: null }]);
    expect(saved).toEqual([]);
  });

  it("reads and words saved occasions", () => {
    expect(occasionDraft({ birthday: "03-05", anniversary: null })).toEqual({ birthday: { month: "3", day: "5" }, anniversary: { month: "", day: "" } });
    expect(readOccasions({ birthday: { month: "4", day: "31" }, anniversary: { month: "", day: "" } }).problem).toBe("Birthday: choose a day that exists in that month.");
    expect(occasionsText({ birthday: "01-05", anniversary: "06-12" })).toBe("Birthday 5 Jan · Anniversary 12 Jun");
    expect(occasionsText({ birthday: null, anniversary: null })).toBeNull();
  });
});

describe("Marketing audiences", () => {
  const data = {
    date: "2026-11-30", computedAt: Date.UTC(2026, 10, 29, 17, 35), partial: false,
    audiences: (["review_request", "return_offer", "birthday", "anniversary", "expiring"] as const).map((audience, i) => ({
      audience,
      any: i === 0 ? { kind: "count" as const, value: 12 } : { kind: "withheld" as const },
      channels: (["email", "phone", "line", "whatsapp", "messenger"] as const).map((channel) => ({ channel, count: channel === "email" && i < 2 ? { kind: "count" as const, value: 12 } : channel === "line" && i === 1 ? { kind: "fewer" as const } : { kind: "count" as const, value: 0 } })),
    })),
  };

  it("shows counts per audience and channel, and nothing that names a guest", async () => {
    await act(async () => root.render(createElement(AudiencesView, { data })));
    const rows = [...document.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((cell) => cell.textContent));
    expect(rows[0]).toEqual(["Review request (stay ended in the last 14 days)", "12", "12", "0", "0", "0", "0"]);
    // Small counts never show exactly, and a total that could reveal one is hidden.
    expect(rows[1]).toEqual(["Return offer (lapsed in the last 30 days)", "Hidden", "12", "0", "Fewer than 5", "0", "0"]);
    expect(rows[2][1]).toBe("Hidden");
    expect(rows[2][0]).toBe("Birthdays in the next 14 days");
    expect(document.querySelector("thead")?.textContent).toContain("Any channel");
    expect(document.body.textContent).toContain("Counts only");
    expect(document.body.textContent).toContain("Nothing is sent automatically.");
  });

  it("links to Customers › To chase only for people who can open Customers", async () => {
    await act(async () => root.render(createElement(AudiencesView, { data })));
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/admin/customers?view=chase&filter=outreach");
    const marketingOnly: StaffAccessView = {
      email: "marketing@example.test", role: "manager", companyScope: false, branches: [], pendingInvitation: null,
      marketingInvitation: null, marketingRole: "manager", cashierRules: DEFAULT_CASHIER_RULES,
      capabilities: {
        checkout: false, approve: false, operations: false, manageTeam: false, settings: false, bookings: false, services: false,
        customers: false, orders: false, chats: false, properties: false, roster: false, reports: false, marketing: true, staffPay: false,
      },
    };
    await act(async () => root.render(createElement(StaffAccessProvider, { access: marketingOnly }, createElement(AudiencesView, { data }))));
    expect(document.querySelector("a")).toBeNull();
    expect(document.body.textContent).toContain("contact them from Customers › To chase.");
  });

  it("says when counts come and when a run stopped early", async () => {
    await act(async () => root.render(createElement(AudiencesView, { data: null })));
    expect(document.body.textContent).toContain("Counts appear after the first nightly run.");
    await act(async () => root.render(createElement(AudiencesView, { data: { ...data, partial: true } })));
    expect(document.body.textContent).toContain("some counts may be low");
  });
});
