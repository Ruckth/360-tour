// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { SmsComposerBar, useSmsComposerGuard } from "@/components/admin/SmsComposerBar";
import { SmsFollowUpDialog } from "@/components/admin/SmsFollowUpDialog";
import type { AdminSession } from "@/components/admin/admin-chat-types";

const mockRecordConsent = vi.fn();
const mockStartFollowUp = vi.fn();
const mockContacts = [
  {
    _id: "consent-1" as Id<"smsConsents">,
    accountAddress: "+6621234567",
    phoneE164: "+66812345678",
    status: "opted_in" as const,
    source: "in_person",
    wordingVersion: "sms-pilot-v1",
    guestName: "Hana Tanaka",
    customerId: null,
    recordedBy: "staff@example.com",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    senderCapability: "two_way" as const,
    senderConfigured: true,
    existingSessionId: null,
  },
];
const mockConfig = {
  replyEnabled: true,
  inboundEnabled: true,
  credentialsConfigured: true,
  senders: [
    { address: "+6621234567", capability: "two_way" as const },
    { address: "AuralisCove", capability: "one_way" as const },
  ],
  defaultSender: "+6621234567",
  allowedUrlDomains: ["auraliscove.example"],
  helpContact: "stay@auraliscove.example",
  wording: { version: "sms-pilot-v1", text: "Consent wording" },
};

let queryCall = 0;
let mutationCall = 0;
vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    if (args && typeof args === "object" && "status" in args) return mockContacts;
    queryCall += 1;
    void queryCall;
    return mockConfig;
  },
  useMutation: () => {
    mutationCall += 1;
    return mutationCall % 2 === 0 ? mockStartFollowUp : mockRecordConsent;
  },
}));

let root: Root;
let container: HTMLDivElement;

function makeSmsSession(overrides: Partial<AdminSession> = {}): AdminSession {
  return {
    _id: "sms-session-1" as Id<"conversations">,
    channel: "sms",
    visitorId: "sms:+66812345678",
    visitorPhone: "+66812345678",
    visitorContactHandle: "+66812345678",
    staffChannelAddress: "+6621234567",
    smsConsent: {
      phoneE164: "+66812345678",
      accountAddress: "+6621234567",
      status: "opted_in",
      at: Date.now(),
      source: "in_person",
      wordingVersion: "sms-pilot-v1",
    },
    createdAt: Date.now(),
    isActive: true,
    aiPaused: true,
    ...overrides,
  };
}

function GuardedComposer({
  session,
  draft,
  onDraftChange = () => {},
}: {
  session: AdminSession;
  draft: string;
  onDraftChange?: (value: string) => void;
}) {
  const guard = useSmsComposerGuard(session, draft);
  return createElement(
    "div",
    null,
    createElement(SmsComposerBar, { session, draft, onDraftChange, config: guard.config }),
    createElement("button", { type: "submit", disabled: guard.sendBlocked, "data-testid": "send-btn" }, "Send"),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryCall = 0;
  mutationCall = 0;
  mockRecordConsent.mockReset();
  mockRecordConsent.mockResolvedValue({});
  mockStartFollowUp.mockReset();
  mockStartFollowUp.mockResolvedValue({ sessionId: "sms-session-new" as Id<"conversations">, created: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe("SmsComposerBar & useSmsComposerGuard", () => {
  it("renders realistic GSM-7 and Thai UCS-2 segment counters", async () => {
    const session = makeSmsSession();
    const english = "Auralis Cove: Pool villa, 14-16 Feb, 2 adults, THB 18,400. Reply 1 for a tour or 2 for the resort team.";
    await act(async () => {
      root.render(createElement(GuardedComposer, { session, draft: english }));
    });
    const counter = container.querySelector('[data-testid="sms-segment-counter"]');
    expect(counter?.textContent).toContain("GSM-7");
    expect(counter?.textContent).toContain("103 septets");
    expect(counter?.textContent).toContain("1 segment");
    expect((container.querySelector('[data-testid="send-btn"]') as HTMLButtonElement).disabled).toBe(false);

    const thai = "พูลวิลล่าว่าง 14-16 ก.พ. สำหรับ 2 คน รวม 18,400 บาท ตอบ 1 เพื่อดูห้องพัก หรือ 2 เพื่อคุยกับทีมรีสอร์ต";
    await act(async () => {
      root.render(createElement(GuardedComposer, { session, draft: thai }));
    });
    expect(counter?.textContent).toContain("UCS-2");
    expect(counter?.textContent).toContain("101 UTF-16 units");
    expect(counter?.textContent).toContain("2 segments");
  });

  it("blocks shortened URLs under Thailand full-URL policy and blocks opted-out guests", async () => {
    const session = makeSmsSession();
    await act(async () => {
      root.render(createElement(GuardedComposer, { session, draft: "View tour: https://bit.ly/villa" }));
    });
    expect(container.textContent).toContain("Shortened URLs");
    expect((container.querySelector('[data-testid="send-btn"]') as HTMLButtonElement).disabled).toBe(true);

    const optedOutSession = makeSmsSession({
      smsConsent: {
        phoneE164: "+66812345678",
        accountAddress: "+6621234567",
        status: "opted_out",
        at: Date.now(),
        source: "inbound_stop",
      },
    });
    await act(async () => {
      root.render(createElement(GuardedComposer, { session: optedOutSession, draft: "Hello" }));
    });
    expect(container.textContent).toContain("Guest opted out of SMS");
    expect((container.querySelector('[data-testid="send-btn"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows one-way withdrawal requirement, inserts guest-visible opt-out route, and allows desk opt-out", async () => {
    const onDraftChange = vi.fn();
    const oneWaySession = makeSmsSession({
      staffChannelAddress: "AuralisCove",
      smsConsent: {
        phoneE164: "+66812345678",
        accountAddress: "AuralisCove",
        status: "opted_in",
        at: Date.now(),
        source: "written_form",
        wordingVersion: "sms-pilot-v1",
      },
    });

    await act(async () => {
      root.render(createElement(GuardedComposer, { session: oneWaySession, draft: "Pool villa ready.", onDraftChange }));
    });
    expect(container.textContent).toContain("One-way route");
    expect((container.querySelector('[data-testid="send-btn"]') as HTMLButtonElement).disabled).toBe(true);

    const insertBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Insert opt-out route"),
    );
    expect(insertBtn).toBeTruthy();
    await act(async () => {
      insertBtn!.click();
    });
    expect(onDraftChange).toHaveBeenCalledWith("Pool villa ready. To opt out of SMS, contact stay@auraliscove.example.");

    const optOutBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Record opt-out"),
    );
    expect(optOutBtn).toBeTruthy();
    await act(async () => {
      optOutBtn!.click();
    });
    expect(mockRecordConsent).toHaveBeenCalledWith({
      phone: "+66812345678",
      accountAddress: "AuralisCove",
      status: "opted_out",
      source: "staff_opt_out",
      sessionId: oneWaySession._id,
    });
  });

  it("lets desk staff inspect two-way/one-way routes in SmsFollowUpDialog and start an SMS follow-up", async () => {
    const onOpenSession = vi.fn();
    const onOpenChange = vi.fn();
    // The Chats ⋯ menu owns the open state; the dialog has no trigger of its own.
    await act(async () => {
      root.render(createElement(SmsFollowUpDialog, { open: true, onOpenChange, onOpenSession }));
    });
    expect(container.querySelector("button")).toBeNull();

    expect(document.body.textContent).toContain("Two-way verified number");
    expect(document.body.textContent).toContain("One-way route");
    expect(document.body.textContent).toContain("Hana Tanaka");
    expect(document.body.textContent).toContain("+66812345678");

    const startBtn = [...document.body.querySelectorAll("button")].find((btn) =>
      btn.textContent?.trim() === "Start SMS",
    );
    expect(startBtn).toBeTruthy();
    await act(async () => {
      startBtn!.click();
    });
    expect(mockStartFollowUp).toHaveBeenCalledWith({ consentId: "consent-1" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenSession).toHaveBeenCalledWith("sms-session-new");
  });
});
