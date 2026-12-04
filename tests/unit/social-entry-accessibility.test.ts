// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { AdminSessionDetail } from "@/components/admin/AdminSessionDetail";
import { ClosedWindowReply } from "@/components/admin/ClosedWindowReply";
import { ChatBookingCard } from "@/components/chat/ChatBookingCard";
import { ChatVillaTourCard } from "@/components/chat/ChatVillaTourCard";
import { IntlProvider } from "@/platform/intl";
import enMessages from "../../messages/en.json";

const convexMock = vi.hoisted(() => {
  const properties = [
    {
      _id: "prop-1",
      slug: "pool-villa",
      name: "Tideglass Pool Residence",
      tagline: "Private ocean pool",
      description: "Desc",
      pricePerNight: 1200000,
      currency: "THB",
      maxGuests: 4,
      bedrooms: 2,
      bathrooms: 2,
      area: 180,
      images: ["https://images.unsplash.com/villa-1.jpg"],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 10,
      status: "active",
    },
  ];
  const client = {
    query: async (ref: FunctionReference<"query">) => {
      if (getFunctionName(ref) === "catalog/properties:list") return properties;
      return [];
    },
  };
  return {
    followUpOptions: vi.fn(),
    sendFollowUp: vi.fn(),
    client,
  };
});

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useAction: (ref: FunctionReference<"action">) => {
    const name = getFunctionName(ref);
    if (name === "messaging/adminReply:followUpOptions") return convexMock.followUpOptions;
    if (name === "messaging/adminReply:sendFollowUp") return convexMock.sendFollowUp;
    return vi.fn();
  },
  useQuery: () => undefined,
  useMutation: () => vi.fn(),
  useConvex: () => convexMock.client,
}));

vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/chat",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/booking/use-blocked-dates", () => ({
  useVillaBlockedMonths: () => ({
    blockedDates: [],
    pendingMonths: [],
    failedMonths: [],
    retry: vi.fn(),
  }),
}));

vi.mock("@/components/booking/useCouponPreview", () => ({
  useCouponPreview: () => ({ preview: { status: "idle" } }),
}));

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  convexMock.followUpOptions.mockReset();
  convexMock.sendFollowUp.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("ClosedWindowReply and AdminSessionDetail closed-window entry point", () => {
  it("opens manual Instagram follow-up, guards 1,000 UTF-8 bytes with role=alert, and reuses requestId on retry after failure", async () => {
    convexMock.followUpOptions.mockResolvedValue({ mode: "manual", templates: [] });
    convexMock.sendFollowUp
      .mockRejectedValueOnce(new Error("Instagram returned HTTP 502. Check the channel before trying again."))
      .mockResolvedValueOnce(null);

    await act(async () => {
      root.render(
        createElement(ClosedWindowReply, {
          sessionId: "sess-1" as Id<"conversations">,
          replyToMessageId: "msg-1" as Id<"messages">,
          instagram: true,
        }),
      );
    });

    const openBtn = document.querySelector("button")!;
    expect(openBtn.textContent).toBe("Follow-up options");
    await act(async () => openBtn.click());

    const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    // Oversized Thai text (>1,000 UTF-8 bytes) renders alert and disables sending.
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(textarea, "ก".repeat(340));
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("1,000 UTF-8 bytes");
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    const sendBtn = [...document.querySelectorAll("button")].find(btn => btn.textContent === "Send follow-up") as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    // Valid draft enables Send, surfaces failure in role="alert", and reuses exact requestId on retry.
    await act(async () => {
      setValue.call(textarea, "We confirmed your airport pickup.");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const activeSendBtn = [...document.querySelectorAll("button")].find(btn => btn.textContent === "Send follow-up") as HTMLButtonElement;
    expect(activeSendBtn.disabled).toBe(false);

    await act(async () => activeSendBtn.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Instagram returned HTTP 502");

    await act(async () => activeSendBtn.click());
    expect(convexMock.sendFollowUp).toHaveBeenCalledTimes(2);
    expect(convexMock.sendFollowUp.mock.calls[1][0].requestId).toBe(convexMock.sendFollowUp.mock.calls[0][0].requestId);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Follow-up sent and recorded");
  });

  it("keeps ClosedWindowReply outside role=status and exposes Follow-up options for legacy sessions lacking latestGuestMessageId", () => {
    const html = renderToStaticMarkup(
      createElement(AdminSessionDetail, {
        canLoadOlderMessages: false,
        loadOlderMessages: () => {},
        loadingTranscript: false,
        loadingOlderMessages: false,
        now: 1000,
        messages: [{ _id: "legacy-guest-msg" as Id<"messages">, role: "user", content: "Hello", timestamp: 1 }],
        selectedSession: {
          _id: "sess-legacy" as Id<"conversations">,
          channel: "facebook",
          createdAt: 1,
          isActive: false,
        },
        replyDraft: "",
        onReplyDraftChange: () => {},
        onSendReply: async () => {},
        replyPending: false,
        replyError: null,
        replyStatus: null,
        replyWindow: { applies: true, lastGuestMessageAt: 1, closesAt: 10 },
      }),
    );

    const container = document.createElement("div");
    container.innerHTML = html;
    const followUpButton = [...container.querySelectorAll("button")].find(b => b.textContent === "Follow-up options");
    expect(followUpButton).toBeTruthy();
    expect(followUpButton?.closest('[role="status"]')).toBeNull();
  });
});

describe("Web chat card accessibility", () => {
  it("renders ChatBookingCard and ChatVillaTourCard selectors as named groups with keyboard focus rings on villa buttons", async () => {
    const intlProps: ComponentProps<typeof IntlProvider> = {
      locale: "en",
      timeZone: "Asia/Bangkok",
      messages: enMessages,
      children: createElement(
        "div",
        null,
        createElement(ChatBookingCard, {
          context: { hasBookingIntent: true, propertySlug: "pool-villa", checkIn: "", checkOut: "" },
        }),
        createElement(ChatVillaTourCard, { propertySlug: "pool-villa" }),
      ),
    };

    await act(async () => {
      root.render(createElement(IntlProvider, intlProps));
    });

    const bookingSelector = document.querySelector('[data-testid="chat-villa-selector"]')!;
    expect(bookingSelector.getAttribute("role")).toBe("group");
    const bookingLabelId = bookingSelector.getAttribute("aria-labelledby");
    expect(bookingLabelId).toBeTruthy();
    expect(document.getElementById(bookingLabelId!)?.tagName).not.toBe("LABEL");
    const bookingVillaButton = document.querySelector('[data-testid^="chat-villa-option-"]')!;
    expect(bookingVillaButton.className).toContain("focus-visible:ring-");

    const tourSelector = document.querySelector('[data-testid="chat-tour-villa-selector"]')!;
    expect(tourSelector.getAttribute("role")).toBe("group");
    const tourLabelId = tourSelector.getAttribute("aria-labelledby");
    expect(tourLabelId).toBeTruthy();
    expect(document.getElementById(tourLabelId!)?.tagName).not.toBe("LABEL");
    const tourVillaButton = document.querySelector('[data-testid^="chat-tour-villa-option-"]')!;
    expect(tourVillaButton.className).toContain("focus-visible:ring-");
  });
});
