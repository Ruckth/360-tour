// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import { ChatMessages } from "@/components/chat/ChatMessages";

vi.mock("@/components/chat/ChatBookingCard", () => ({ ChatBookingCard: () => createElement("p", null, "booking form") }));

it("makes this site's addresses tappable and shows the pay button (A04: 144)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Safari before 18 and Chrome before 126 have no URL.parse, and the app's build still serves them.
  const parse = URL.parse;
  Object.assign(URL, { parse: undefined });
  const host = document.createElement("div");
  const root = createRoot(host);
  const own = `${window.location.origin}/booking/pay?appointmentId=a1&token=t1`;
  const map = "https://www.google.com/maps/search/?api=1&query=Resort%2C%201%20Sample%20Road";
  await act(async () => root.render(createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(ChatMessages, {
    messages: [{ role: "assistant", content: `Directions: ${map}` }, { role: "assistant", content: `Pay here: ${own}. Not ours: https://elsewhere.example/pay or https://[broken`, payCard: [{ title: "Thai massage", lines: ["Pending payment"], label: "Pay now", url: own }] }],
    resortName: "Resort", messageActionCards: [{ type: "none" }, { type: "booking", context: { hasBookingIntent: true, checkIn: "", checkOut: "" } }], latestAssistantIndex: 1, canShowMessageSuggestions: false,
    visibleSuggestions: [], onSuggestionSelect: () => {}, chatInputDisabled: false, isTyping: false, initialPrompt: "", thinkingLabel: "", mode: "page",
  }))));
  const links = [...host.querySelectorAll("a")].filter((link) => link.getAttribute("href") === own);
  expect(links.map((link) => link.textContent)).toEqual([own, "Pay now"]);
  expect(host.querySelector('a[href*="elsewhere"]')).toBeNull();
  // The directions answer's map is the one address off this site that opens with a tap.
  expect(host.querySelector(`a[href="${map}"]`)?.textContent).toBe("google.com/maps");
  expect(host.textContent).toContain(`${own}. Not ours: https://elsewhere.example/pay or https://[broken`);
  // What can be paid is shown alone, without a second booking form under it.
  expect(host.textContent).not.toContain("booking form");
  await act(async () => root.unmount());
  Object.assign(URL, { parse });
  vi.unstubAllGlobals();
});
