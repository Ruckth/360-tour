// @vitest-environment happy-dom
import React, { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../messages/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { PublicVilla } from "@/lib/villas";
import { localizeHref } from "@/i18n/routing";
import { StartRoomError, StartRoomNotFound } from "@/start-app/guest/StartRoomBoundaries";
import {
  StartRoomLoadError,
  StartRoomUnavailableError,
} from "@/start-app/guest/room-route";

const { mockSearch, mockReplace, mockTourViewerRender, mockLoadTourViewer, mockPreloadTourViewer, mockGoogleLinks, mockProfile } = vi.hoisted(() => ({
  mockGoogleLinks: { current: undefined as { readUrl: string | null; writeUrl: string | null } | null | undefined },
  mockProfile: { current: undefined as Record<string, unknown> | undefined },
  mockSearch: { current: new URLSearchParams() },
  mockReplace: vi.fn(),
  mockTourViewerRender: vi.fn(),
  mockLoadTourViewer: vi.fn(),
  mockPreloadTourViewer: vi.fn(),
}));

vi.mock("@/platform/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

// Exposes the props that decide the request: priority (preload + high), quality (part of the optimizer URL),
// loading and fetchPriority.
vi.mock("@/platform/image", () => ({
  default: ({
    src,
    alt,
    className,
    priority,
    quality,
    loading,
    fetchPriority,
  }: {
    src: string;
    alt: string;
    className?: string;
    priority?: boolean;
    quality?: number;
    loading?: "eager" | "lazy";
    fetchPriority?: "high" | "low" | "auto";
  }) =>
    React.createElement("img", {
      src,
      alt,
      className,
      loading,
      fetchPriority,
      "data-priority": String(Boolean(priority)),
      "data-quality": quality,
    }),
}));

vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => "/rooms/pool-villa",
  useSearchParams: () => mockSearch.current,
}));

vi.mock("use-intl", () => ({
  useLocale: () => "en",
  useMessages: () => enMessages,
  useTranslations: (namespace: keyof typeof enMessages) => {
    const table = enMessages[namespace] as Record<string, string>;
    return (key: string, values?: Record<string, string | number>) => {
      let template = table[key] ?? `${namespace}.${key}`;
      if (values) {
        for (const [k, v] of Object.entries(values)) {
          template = template.replaceAll(`{${k}}`, String(v));
        }
      }
      return template;
    };
  },
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) =>
    getFunctionName(ref) === "settings/googleReviews:publicLinks" ? mockGoogleLinks.current
      : getFunctionName(ref) === "settings/settings:publicProfile" ? mockProfile.current
        : undefined,
  // Guest payment switches (GoodToKnow's "Pay by" line) stay unanswered here.
  useQueries: () => ({ switches: undefined }),
}));

// RoomDetailClient mounts the viewer through RoomTourViewer, which imports it only after the tour is requested.
vi.mock("@/lib/tour/preload", () => ({
  loadTourViewer: mockLoadTourViewer,
  preloadTourRenderer: mockPreloadTourViewer,
}));

function MockTourViewer({ property, onFirstSceneDrawn }: { property: PublicVilla; onFirstSceneDrawn?: () => void }) {
  mockTourViewerRender(property.id);
  return React.createElement("button", { "data-testid": "mock-webgl-tour", onClick: onFirstSceneDrawn }, `360:${property.id}`);
}

const sampleVilla: PublicVilla = {
  id: "pool-villa",
  slug: "pool-villa",
  name: "Pool Villa",
  tagline: "Private infinity pool overlooking the bay",
  description: "Spacious hillside sanctuary with private pool and ocean deck.",
  pricePerNight: 1_200_000,
  currency: "THB",
  maxGuests: 4,
  bedrooms: 2,
  bathrooms: 2,
  area: 180,
  images: ["/images/pool-villa-hero.webp"],
  amenities: ["Private pool", "High-speed Wi-Fi"],
  tourRoomIds: ["pv-living"],
  directDiscountPercent: 1500,
};


describe("RoomDetailClient SSR and client-only WebGL island", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mockSearch.current = new URLSearchParams();
    mockGoogleLinks.current = undefined;
    mockProfile.current = undefined;
    mockReplace.mockReset();
    mockTourViewerRender.mockReset();
    // RoomTourViewer caches its import per module instance; each test starts without it.
    vi.resetModules();
    mockLoadTourViewer.mockReset();
    mockLoadTourViewer.mockResolvedValue(MockTourViewer);
    mockPreloadTourViewer.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("renders full villa SSR HTML directly while keeping WebGL TourViewer out of SSR even on ?tour=1", async () => {
    mockSearch.current = new URLSearchParams("tour=1");
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");

    const html = renderToStaticMarkup(
      React.createElement(
        Suspense,
        { fallback: React.createElement("div", null, "Loading villa...") },
        React.createElement(RoomDetailClient, { property: sampleVilla }),
      ),
    );

    expect(html).toContain("<h1");
    expect(html).toContain("Pool Villa");
    expect(html).toContain("Private infinity pool overlooking the bay");
    expect(html).toContain("Spacious hillside sanctuary with private pool and ocean deck.");
    expect(html).toContain("Private pool");
    expect(html).toContain("Explore 360");
    expect(html).not.toContain("mock-webgl-tour");
    expect(mockTourViewerRender).not.toHaveBeenCalled();
    // The server render never starts the client-only viewer import.
    expect(mockLoadTourViewer).not.toHaveBeenCalled();
    // The tour intro covers the room from the server render on, with a plain link back to the room.
    expect(html).toContain('data-testid="tour-viewer-loading"');
    expect(html).toContain(">Loading...</p>");
    expect(html).toMatch(new RegExp(`<a href="${localizeHref("/rooms/pool-villa", "en")}"[^>]*aria-label="Close"`));
    // The full-screen intro owns the transfer window until the panorama draws or the guest closes.
    expect(html).not.toContain('alt="Pool Villa photo 1"');
  });

  it("shows no staff-typed rating or reviews, and the Google link only while the owner has switched it on (W9)", async () => {
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");
    const render = () => renderToStaticMarkup(React.createElement(RoomDetailClient, { property: sampleVilla }));
    for (const links of [undefined, null, { readUrl: null, writeUrl: "https://g.page/r/CTEST/review" }]) {
      mockGoogleLinks.current = links;
      const html = render();
      expect(html).not.toContain(enMessages.GoogleReviews.read);
      expect(html).not.toMatch(/>4\.9</);
      // The retired villa reviews heading (its key is gone from the message files).
      expect(html).not.toContain("What Guests Say");
    }
    mockGoogleLinks.current = { readUrl: "https://maps.app.goo.gl/abc123", writeUrl: null };
    const html = render();
    expect(html).toMatch(/<a href="https:\/\/maps\.app\.goo\.gl\/abc123" target="_blank" rel="noopener noreferrer"[^>]*>Read our reviews on Google/);
    expect(html).toContain(enMessages.GoogleReviews.newTab);
  });

  it("shows Good to know between the direct-booking benefits and the Google link only while guestPolicyPanels is on (WIRE-2 M1)", async () => {
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");
    const render = () => renderToStaticMarkup(React.createElement(RoomDetailClient, { property: sampleVilla }));
    const guestPolicy = { checkInLocal: "15:00", checkOutLocal: "11:00", cancellationText: "Free cancellation up to 7 days before arrival.", newStayHoldMinutes: 45, policyRevision: 1 };
    for (const profile of [undefined, { guestPolicyPanels: false, guestPolicy }]) {
      mockProfile.current = profile;
      expect(render()).not.toContain('data-testid="good-to-know"');
    }
    mockProfile.current = { guestPolicyPanels: true, guestFaq: false, guestPolicy };
    mockGoogleLinks.current = { readUrl: "https://maps.app.goo.gl/abc123", writeUrl: null };
    const html = render();
    expect(html).toContain("Check-in from 15:00 · Check-out by 11:00");
    expect(html).toContain(guestPolicy.cancellationText);
    expect(html).toContain("Up to 4 guests");
    const at = (text: string) => html.indexOf(text);
    expect(at(enMessages.Villa.directBenefits)).toBeGreaterThan(-1);
    expect(at(enMessages.Villa.directBenefits)).toBeLessThan(at('data-testid="good-to-know"'));
    expect(at('data-testid="good-to-know"')).toBeLessThan(at("https://maps.app.goo.gl/abc123"));
  });

  it("prioritizes the main photo over gallery thumbnails on an ordinary room visit", async () => {
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");
    const property = { ...sampleVilla, images: [...sampleVilla.images, "/pool-view.webp"] };
    const html = renderToStaticMarkup(React.createElement(RoomDetailClient, { property }));
    const page = new DOMParser().parseFromString(html, "text/html");
    expect(page.querySelector('[data-testid="tour-viewer-loading"]')).toBeNull();
    const hero = page.querySelector('img[alt="Pool Villa photo 1"]');
    expect(hero?.getAttribute("loading")).toBe("eager");
    expect(hero?.getAttribute("data-priority")).toBe("true");
    expect(hero?.getAttribute("data-quality")).toBe("82");
    expect(hero?.getAttribute("fetchpriority")).not.toBe("low");
    const thumbnails = page.querySelectorAll('[data-testid="room-gallery-thumbnails"] img');
    expect(Array.from(thumbnails, image => image.getAttribute("fetchpriority"))).toEqual(["low", "low"]);
  });

  it("never requests the viewer module on an ordinary room page", async () => {
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(RoomDetailClient, { property: sampleVilla }));
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Explore 360");
    expect(container.querySelector('[data-testid="mock-webgl-tour"]')).toBeNull();
    expect(mockLoadTourViewer).not.toHaveBeenCalled();
    expect(mockPreloadTourViewer).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });

  it("closes from the loading intro, before the viewer module arrives, without refetching the photo", async () => {
    mockSearch.current = new URLSearchParams("tour=1");
    let resolveViewer!: (viewer: typeof MockTourViewer) => void;
    mockLoadTourViewer.mockReturnValue(new Promise((resolve) => (resolveViewer = resolve)));
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(RoomDetailClient, { property: sampleVilla }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('img[alt="Pool Villa photo 1"]')).toBeNull();

    await act(async () => {
      container.querySelector<HTMLAnchorElement>('a[aria-label="Close"]')!.click();
    });
    expect(mockReplace).toHaveBeenCalledWith(localizeHref("/rooms/pool-villa", "en"), { scroll: false });
    expect(container.querySelector('[data-testid="tour-viewer-loading"]')).toBeNull();
    const after = container.querySelector('img[alt="Pool Villa photo 1"]');
    expect(after?.getAttribute("src")).toBe(sampleVilla.images[0]);
    expect(after?.getAttribute("data-quality")).toBe("82");
    expect(after?.getAttribute("data-priority")).toBe("true");
    expect(after?.getAttribute("fetchpriority")).not.toBe("low");

    await act(async () => {
      resolveViewer(MockTourViewer);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockTourViewerRender).not.toHaveBeenCalled();
    expect(mockLoadTourViewer).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
  });

  it("closes the loading intro with Escape after hydration", async () => {
    mockSearch.current = new URLSearchParams("tour=1");
    mockLoadTourViewer.mockReturnValue(new Promise(() => {}));
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(RoomDetailClient, { property: sampleVilla }));
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(container.querySelector('[data-testid="tour-viewer-loading"]')).toBeNull();
    expect(mockReplace).toHaveBeenCalledWith(localizeHref("/rooms/pool-villa", "en"), { scroll: false });
    await act(async () => root.unmount());
  });

  it("mounts the client-only WebGL TourViewer after hydration when ?tour=1 is active", async () => {
    mockSearch.current = new URLSearchParams("tour=1");
    const { RoomDetailClient } = await import("@/components/rooms/RoomDetailClient");

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(
          Suspense,
          { fallback: React.createElement("div", null, "Loading villa...") },
          React.createElement(RoomDetailClient, { property: sampleVilla }),
        ),
      );
      // The import resolves through a short promise chain; one macrotask settles it.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockLoadTourViewer).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="mock-webgl-tour"]')?.textContent).toBe(
      "360:pool-villa",
    );
    expect(mockTourViewerRender).toHaveBeenCalledWith("pool-villa");
    expect(container.querySelector('img[alt="Pool Villa photo 1"]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mock-webgl-tour"]')!.click());
    const photo = container.querySelector('img[alt="Pool Villa photo 1"]');
    expect(photo?.getAttribute("src")).toBe(sampleVilla.images[0]);
    expect(photo?.getAttribute("fetchpriority")).toBe("low");
    expect(photo?.getAttribute("data-quality")).toBe("82");

    await act(async () => {
      root.unmount();
    });
  });
});

describe("StartRoomNotFound and StartRoomError boundaries", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("renders localized 404 state and safe fallback when data is omitted", () => {
    const localizedHtml = renderToStaticMarkup(
      React.createElement(StartRoomNotFound, {
        data: {
          locale: "th",
          reason: "missing-villa",
          title: "ไม่พบวิลล่า",
          backHomeLabel: "กลับหน้าหลัก",
          homeHref: "/th",
        },
      }),
    );
    expect(localizedHtml).toContain("ไม่พบวิลล่า");
    expect(localizedHtml).toContain('href="/th"');
    expect(localizedHtml).toContain("กลับหน้าหลัก");

    const fallbackHtml = renderToStaticMarkup(React.createElement(StartRoomNotFound, {}));
    expect(fallbackHtml).toContain("Property not found");
    expect(fallbackHtml).toContain('href="/"');
  });

  it("renders retriable 503 state and sanitized 500 state without exposing raw error text", async () => {
    const onRetry = vi.fn();
    const error503 = new StartRoomUnavailableError({
      retryAfterSeconds: 30,
      homeHref: "/th",
      backHomeLabel: "กลับหน้าหลัก",
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(StartRoomError, { error: error503, onRetry }));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute("data-status")).toBe("503");
    expect(container.textContent).toContain("Villa details are temporarily unavailable");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/th");

    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);

    const error500 = new StartRoomLoadError({
      homeHref: "/ja",
      backHomeLabel: "ホームに戻る",
    });
    const html500 = renderToStaticMarkup(React.createElement(StartRoomError, { error: error500 }));
    expect(html500).toContain('data-status="500"');
    expect(html500).toContain('href="/ja"');
    expect(html500).toContain("Something went wrong");

    await act(async () => {
      root.unmount();
    });
  });
});
