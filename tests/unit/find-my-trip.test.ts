// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import { getSharedGuestMessages } from "@/lib/i18n/messages-loader";
import en from "../../messages/en.json";
import th from "../../messages/th.json";

const state = vi.hoisted(() => ({
  status: undefined as { available: boolean } | undefined,
  view: undefined as unknown,
  request: vi.fn(),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    // My trip's own read, or Find my trip's switch.
    useQuery: (query: Parameters<typeof getFunctionName>[0]) => getFunctionName(query) === "bookings/trip:view" ? state.view : state.status,
    useMutation: () => (args: unknown) => state.request(args),
  };
});

const { FindMyTrip, findTripClientKey } = await import("@/components/trip/FindMyTrip");
const { TripPage } = await import("@/components/trip/TripPage");

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.status = { available: true };
  state.request = vi.fn(async () => ({ state: "sent" }));
  sessionStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function show(locale: "en" | "th" = "en") {
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  await act(async () => root.render(createElement(IntlProvider, { locale, messages: locale === "th" ? th : en, children: createElement(FindMyTrip) })));
}

const input = () => document.querySelector<HTMLInputElement>("input[type=email]")!;
const form = () => document.querySelector<HTMLFormElement>("[data-testid=find-trip-form]")!;
const page = () => document.querySelector<HTMLElement>("[data-testid=find-trip]")!;

async function type(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("Find my trip page", () => {
  it("never submits the address in a URL: a POST form, a labelled email field and a 44 px button", async () => {
    await show();
    expect(page().dataset.state).toBe("idle");
    expect(page().tagName).toBe("DIV"); // the site shell already has the page's <main>
    expect(form().getAttribute("method")).toBe("post");
    expect(input().getAttribute("autocomplete")).toBe("email");
    expect(input().maxLength).toBe(254);
    expect(document.querySelector(`label[for="${input().id}"]`)?.textContent).toBe(en.FindTrip.emailLabel);
    const button = form().querySelector("button[type=submit]")!;
    expect(button.className).toMatch(/(^| )min-h-11( |$)/);
    expect(button.textContent).toBe(en.FindTrip.submit);
  });

  it("checks the address before asking, then sends it trimmed with the page locale and a session key", async () => {
    await show("th");
    await type("not-an-email");
    await submit();
    expect(state.request).not.toHaveBeenCalled();
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input().getAttribute("aria-describedby")!)?.textContent).toBe(th.FindTrip.invalidEmail);

    await type("  guest@example.com ");
    await submit();
    expect(state.request).toHaveBeenCalledOnce();
    const [args] = state.request.mock.calls[0] as [{ email: string; locale: string; client: string }];
    expect(args).toEqual({ email: "guest@example.com", locale: "th", client: expect.stringMatching(/^[A-Za-z0-9-]{16,64}$/) });
    // The same browser tab keeps one key.
    expect(sessionStorage.getItem("find-my-trip:client")).toBe(args.client);
  });

  it("shows the one generic answer after any request, and lets the guest try another address", async () => {
    await show();
    await type("guest@example.com");
    await submit();
    const sent = document.querySelector("[data-testid=find-trip-sent]")!;
    expect(sent.getAttribute("role")).toBe("status");
    expect(sent.textContent).toContain(en.FindTrip.sentCopy);
    expect(sent.textContent).not.toContain("guest@example.com");
    await act(async () => sent.querySelector("button")!.click());
    expect(form()).not.toBeNull();
  });

  it("says when tries are limited, and when the server refuses the address", async () => {
    state.request = vi.fn(async () => ({ state: "limited" }));
    await show();
    await type("guest@example.com");
    await submit();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(en.FindTrip.limited);
    // Someone else may have used up the tries: the guest gets the ways to reach the resort.
    const contact = [...document.querySelectorAll("[data-testid=find-trip-contact] a")].map((link) => link.getAttribute("href"));
    expect(contact[0]).toMatch(/^mailto:/);
    expect(contact[1]).toBe("/chat");

    state.request = vi.fn(async () => ({ state: "invalid" }));
    await submit();
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("[data-testid=find-trip-contact]")).toBeNull();

    state.request = vi.fn(async () => { throw new Error("offline"); });
    await submit();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(en.FindTrip.error);
  });

  it("offers the ways to ask the resort while the switch is off, before and after a request", async () => {
    state.status = { available: false };
    await show();
    expect(page().dataset.state).toBe("unavailable");
    expect(document.querySelector("form")).toBeNull();
    const ask = document.querySelector("[data-testid=find-trip-ask]")!;
    const links = [...ask.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links[0]).toMatch(/^mailto:/);
    expect(links[1]).toBe("/chat");

    state.status = { available: true };
    state.request = vi.fn(async () => ({ state: "off" }));
    await show();
    await type("guest@example.com");
    await submit();
    expect(document.querySelector("[data-testid=find-trip-ask]")).not.toBeNull();
  });

  it("never sticks on Sending… when the browser cannot make a session key", async () => {
    vi.stubGlobal("crypto", {});
    await show();
    await type("guest@example.com");
    await submit();
    expect(state.request).not.toHaveBeenCalled();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(en.FindTrip.error);
    expect(form().querySelector("button[type=submit]")?.textContent).toBe(en.FindTrip.submit);
  });

  it("waits for the switch before showing anything to fill in", async () => {
    state.status = undefined;
    await show();
    expect(page().dataset.state).toBe("loading");
    expect(document.querySelector("form")).toBeNull();
  });
});

describe("My trip, when the link no longer works (R6)", () => {
  it("offers Find my trip first while it can email a link, with mail second; until then, mail", async () => {
    state.view = { state: "unavailable" };
    const missing: string[] = [];
    const shown = async (status: { available: boolean } | undefined) => {
      state.status = status;
      // Only the messages the trip route ships, as in production: a missing one fails the test.
      // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
      await act(async () => root.render(createElement(IntlProvider, { locale: "th", messages: getSharedGuestMessages("th", "trip"), onError: (error: Error) => void missing.push(error.message), children: createElement(TripPage, { token: "x" }) })));
      expect(missing, "messages missing from the trip route's payload").toEqual([]);
      return [...document.querySelectorAll<HTMLAnchorElement>("[data-testid=trip-unavailable] a")]
        .map((link) => [link.getAttribute("href")!.replace(/^mailto:.*$/, "mailto"), link.textContent]);
    };
    const mail = "mailto";
    expect(await shown({ available: true })).toEqual([
      ["/th/trip", th.Trip.askFreshLink], [mail, th.Trip.email], ["/th/chat", th.Trip.chat],
    ]);
    // Switched off, or not answered yet: no link to a page that could only say "ask us".
    for (const status of [{ available: false }, undefined]) {
      expect(await shown(status)).toEqual([[mail, th.Trip.askFreshLink], ["/th/chat", th.Trip.chat]]);
    }
    const subject = new URL(document.querySelector<HTMLAnchorElement>("a[href^='mailto:']")!.href).searchParams.get("subject");
    expect(subject).toBe(th.Trip.freshLinkSubject);
  });
});

describe("findTripClientKey", () => {
  it("keeps one well-formed key per tab and still works where storage is blocked", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    const first = findTripClientKey(storage);
    expect(first).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(findTripClientKey(storage)).toBe(first);
    store.set("find-my-trip:client", "bad key!");
    expect(findTripClientKey(storage)).not.toBe("bad key!");
    const blocked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => {} };
    expect(findTripClientKey(blocked)).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    // Older browsers have no randomUUID.
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(0xab) });
    expect(findTripClientKey({ getItem: () => null, setItem: () => {} })).toBe("ab".repeat(16));
  });
});
