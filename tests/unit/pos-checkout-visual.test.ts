// @vitest-environment happy-dom
import { act } from '../support/checkout-act';
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Id } from "convex/_generated/dataModel";
import { createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderId } from "@/components/checkout/types";
import { api } from "convex/_generated/api";
import { FixtureProvider } from "../support/convex-client";
import { sectionCount } from "@/components/checkout/CatalogPane";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
const shown: { orderId: OrderId | null } = { orderId: null };
function Page({ start = null }: { start?: OrderId | null }) {
  const [orderId, setOrderId] = useState<OrderId | null>(start);
  useEffect(() => { shown.orderId = orderId; });
  return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
}
const show = (backend: CheckoutFixture, start: OrderId | null = null) =>
  act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(Page, { start }))));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const catalog = () => document.querySelector<HTMLElement>("#checkout-catalog")!;
const tab = (name: string) => [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent === name)!;
/** A catalog tile by item name (its button starts with the name, or a count badge then the name). */
const tile = (name: string) => [...catalog().querySelectorAll("button")].find((el) => el.textContent?.replace(/^\d+ on the order/, "").startsWith(name))!;
const header = (group: string) => [...catalog().querySelectorAll("h3 button")].find((el) => el.textContent?.startsWith(group)) as HTMLButtonElement;
const order = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
const row = (name: string) => [...order().querySelectorAll("li")].find((li) => li.querySelector("button")?.textContent?.startsWith(name))!;
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("checkout catalog photos", () => {
  it("shows a service's own photo and a villa's first image, and a kind icon for items without one", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    expect(tile("Sunrise yoga by the pool 60").querySelector("img")?.getAttribute("src")).toBe("/experiences/wellness-yoga.png");
    expect(tile("Thai massage 60").querySelector("img")).toBeNull();
    expect(tile("Thai massage 60").querySelector("[data-photo-fallback]")).toBeTruthy();
    await click(tab("Rooms"));
    expect(tile("Garden Villa").querySelector("img")?.getAttribute("src")).toBe("/garden-suite-interior.webp");
    expect(tile("Sunrise Suite").querySelector("[data-photo-fallback]")).toBeTruthy();
    // Photos are decorative: the tile is named by its text, never by an image description.
    expect(tile("Garden Villa").querySelector("img")?.getAttribute("alt")).toBe("");
  });

  it("falls back to the icon tile when a photo fails to load, without losing the tile", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    const img = tile("Coconut body scrub 45").querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/experiences/coconut-scrub-missing.jpg");
    await act(async () => img.dispatchEvent(new Event("error")));
    expect(tile("Coconut body scrub 45").querySelector("img")).toBeNull();
    expect(tile("Coconut body scrub 45").querySelector("[data-photo-fallback]")).toBeTruthy();
    expect(tile("Coconut body scrub 45").textContent).toContain("฿1,100");
  });

  it("shows loading tiles until the catalog arrives", async () => {
    const backend = await createFixtureBackend();
    backend.override(api.pos.catalog.stableCatalog, () => undefined);
    await show(backend);
    expect(document.querySelector('[role="status"][aria-label="Loading items"]')).toBeTruthy();
  });
});

describe("checkout category groups", () => {
  it("counts each group's items in its header", () => {
    expect(sectionCount([{ kind: "service" }])).toBe("1 service");
    expect(sectionCount([{ kind: "service" }, { kind: "service" }])).toBe("2 services");
    expect(sectionCount([{ kind: "room" }, { kind: "room" }, { kind: "room" }])).toBe("3 rooms");
    expect(sectionCount([{ kind: "service" }, { kind: "extra" }])).toBe("2 items");
  });

  it("folds a group from its header button, which says whether it is open and what it controls", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    const massage = header("Massage");
    expect(massage.textContent).toContain("4 services");
    expect(massage.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(massage.getAttribute("aria-controls")!)!;
    expect(panel.querySelectorAll("button").length).toBeGreaterThan(0);

    await click(massage);
    expect(header("Massage").getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
    expect(tile("Thai massage 60").closest("[hidden]")).toBe(panel);
    // Other groups are untouched.
    expect(header("Body").getAttribute("aria-expanded")).toBe("true");
    expect(tile("Hot stone 60").closest("[hidden]")).toBeNull();

    // A search lists matches from every tab in one flat list, folds or not.
    await act(async () => type(document.querySelector<HTMLInputElement>('input[aria-label="Search all items"]')!, "Thai"));
    expect(header("Massage")).toBeUndefined();
    expect(tile("Thai massage 60").closest("[hidden]")).toBeNull();
    expect(tile("Thai massage 90").closest("[hidden]")).toBeNull();
    expect(tile("Aroma oil massage 90")).toBeUndefined();
  });

  it("keeps the query when narrowing or broadening results and offers a custom item during search", async () => {
    await show(await createFixtureBackend());
    const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search all items"]')!;
    await act(async () => type(search(), "coconut"));
    expect(tile("Coconut body scrub 45")).toBeTruthy();
    expect(tile("Coconut water")).toBeTruthy();
    await click(tab("Spa"));
    expect(search().value).toBe("coconut");
    expect(tile("Coconut body scrub 45")).toBeTruthy();
    expect(tile("Coconut water")).toBeUndefined();
    expect(buttonText("Add as custom item")).toBeTruthy();

    await click(tab("All results"));
    expect(search().value).toBe("coconut");
    expect(tile("Coconut water")).toBeTruthy();

    await act(async () => type(search(), "Champagne"));
    expect(catalog().textContent).toContain("No item matches “Champagne”.");
    await click(buttonText("Add as custom item"));
    expect(document.querySelector<HTMLInputElement>("#custom-item-name")?.value).toBe("Champagne");
  });

  it("keeps each tab's folds separate", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    await click(header("Body"));
    await click(tab("Rooms"));
    expect(header("Villas").getAttribute("aria-expanded")).toBe("true");
    await click(tab("Spa"));
    expect(header("Body").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("checkout order rows", () => {
  it("steps quantities only on rooms and extras; services stay one scheduled row each", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    await click(tile("Thai massage 60"));
    await settle();
    await click(tile("Thai massage 60"));
    await settle();
    await click(tab("Rooms"));
    // The direct price, as on the website, beside the full one struck through.
    expect(tile("Garden Villa").textContent).toContain("฿7,225instead of ฿8,500");
    await click(tile("Garden Villa"));
    await settle();
    await click(tab("Extras"));
    await click(tile("Coconut water"));
    await settle();

    // Two massages are two rows, each with its own therapist and time, and no quantity control.
    const massages = [...order().querySelectorAll("li")].filter((li) => li.textContent?.startsWith("Thai massage 60"));
    expect(massages).toHaveLength(2);
    for (const li of massages) expect(li.querySelector('[role="group"]')).toBeNull();

    const villa = row("Garden Villa");
    expect(villa.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Nights for Garden Villa");
    expect(villa.querySelector("output")?.textContent).toBe("1 night");
    expect(villa.querySelector<HTMLButtonElement>('button[aria-label="One night fewer"]')?.disabled).toBe(true);
    await click(villa.querySelector('button[aria-label="One more night"]'));
    await settle();
    expect(row("Garden Villa").querySelector("output")?.textContent).toBe("2 nights");
    expect(row("Garden Villa").textContent).toContain("฿7,225 each");
    expect(row("Garden Villa").textContent).toContain("฿14,450");

    await click(row("Coconut water").querySelector('button[aria-label="One more"]'));
    await settle();
    expect(row("Coconut water").querySelector("output")?.textContent).toBe("2");
    // The catalog badge follows the quantity.
    expect(tile("Coconut water").textContent).toMatch(/^2 on the order/);
  });

  it("shows each row's catalog photo, including the booked villa's on a stay, and keeps stays at one", async () => {
    const backend = await createFixtureBackend();
    const opening = backend.useActions().openOrderFor({ bookingId: "fxbkg000001" as Id<"bookings"> });
    await vi.advanceTimersByTimeAsync(200);
    const { orderId } = await opening;
    await show(backend, orderId);
    await click(tab("Spa"));
    await click(tile("Sunrise yoga by the pool 60"));
    await settle();
    await click(tab("Extras"));
    await click(tile("Breakfast basket"));
    await settle();

    const stay = row("Stay · Lagoon Pool Villa");
    expect(stay.querySelector("img")?.getAttribute("src")).toBe("/pool-villa-veranda-view.webp");
    expect(stay.querySelector('[role="group"]')).toBeNull();
    expect(stay.textContent).toContain("฿10,000 paid in advance");
    expect(row("Sunrise yoga by the pool 60").querySelector("img")?.getAttribute("src")).toBe("/experiences/wellness-yoga.png");
    expect(row("Breakfast basket").querySelector("[data-photo-fallback]")).toBeTruthy();

    // A row photo that fails to load falls back too.
    await act(async () => row("Sunrise yoga by the pool 60").querySelector("img")!.dispatchEvent(new Event("error")));
    expect(row("Sunrise yoga by the pool 60").querySelector("[data-photo-fallback]")).toBeTruthy();
  });
});

const buttonText = (text: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);

/** The layers checkout portals out of its screen, and how staff open each one. */
const LAYERS: Record<string, () => Promise<void>> = {
  Orders: () => click(buttonText("Orders")),
  Customer: () => click(document.querySelector('[aria-label="Customer"]')),
  "Add booking": () => click(buttonText("Add booking")),
  "Custom item": async () => {
    await click(tab("Extras"));
    await click(buttonText("Custom item"));
  },
  "Order sheet": async () => {
    await click(tile("Thai massage 60"));
    await settle();
    await click(document.querySelector('[aria-label$="open the order"]'));
  },
};

describe("checkout theme", () => {
  afterEach(() => document.documentElement.classList.remove("dark"));

  // The app theme lives on <html> (see src/lib/theme.ts); checkout adds none of its own.
  for (const theme of ["light", "dark"] as const) {
    for (const [name, open] of Object.entries(LAYERS)) {
      it(`${theme}: the ${name} layer and its backdrop take the app theme, with touch sizes`, async () => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        await show(await createFixtureBackend());
        await open();
        const content = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
        expect(content, name).toBeTruthy();
        // Every layer, the order sheet included, dims the page behind it.
        const overlay = content.previousElementSibling!;
        expect(overlay.className).toContain("bg-background/80");
        expect(content.className).toContain("pointer-coarse:[&_button]:min-h-11");
        // No checkout-only palette, and nothing below <html> forces a theme.
        expect(document.querySelector(".checkout-theme")).toBeNull();
        expect(document.body.querySelector(".dark")).toBeNull();
        const html = theme === "dark" ? document.documentElement : null;
        expect(content.closest(".dark")).toBe(html);
        expect(overlay.closest(".dark")).toBe(html);
      });
    }
  }

  it("keeps checkout's source free of its own palette and forced colour scheme", () => {
    const dir = join(process.cwd(), "src/components/checkout");
    const files = readdirSync(dir).filter((file) => /\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const source = readFileSync(join(dir, file), "utf8");
      expect(source, file).not.toMatch(/checkout-theme|color-scheme|oklch\(|radial-gradient|CHECKOUT_THEME/);
      // A literal "dark" class (not a dark: variant) would force the dark theme on a subtree.
      expect(source, file).not.toMatch(/["'`](?:[^"'`\n]*\s)?dark(?:\s[^"'`\n]*)?["'`]/);
    }
  });

  it("lays the villa photo under a wash of the theme's own background", async () => {
    await show(await createFixtureBackend());
    const backdrop = document.querySelector("[data-checkout-backdrop]")!;
    expect(backdrop.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop.querySelector("img")?.getAttribute("src")).toBe("/pool-villa-veranda-view.webp");
    const wash = backdrop.lastElementChild!;
    expect(wash.className).toMatch(/\bfrom-background\b/);
    expect(wash.className).toMatch(/\bto-background\/\d+/);
  });
});

/**
 * Whether an element shows at a width, from its own and its ancestors' Tailwind display classes:
 * "phone" is below `sm`, "desktop" is `lg` and up (where the order panel sits beside the catalog).
 */
function shownAt(el: Element, width: "phone" | "desktop") {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const classes = [...node.classList];
    if (classes.includes("sr-only") || node.hasAttribute("hidden")) return false;
    if (width === "phone" && classes.includes("hidden")) return false;
    if (width === "desktop") {
      if (classes.includes("lg:hidden")) return false;
      if (classes.includes("till-side:hidden")) return false;
      if (classes.includes("hidden") && !classes.some((c) => /^(sm|md|lg|till-side):(flex|block|grid|inline|inline-flex)$/.test(c))) return false;
    }
  }
  return true;
}
/** Visible elements whose own text is exactly `text`. */
const shownText = (text: string, width: "phone" | "desktop", scope: ParentNode = document.body) =>
  [...scope.querySelectorAll("*")].filter((el) => el.children.length === 0 && el.textContent?.trim() === text && shownAt(el, width));

describe("checkout order title", () => {
  it("names the order once on desktop, in the order panel, keeping the strip's context and actions", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    await click(tile("Thai massage 60"));
    await settle();

    const titles = shownText("Order #1043", "desktop");
    expect(titles).toHaveLength(1);
    expect(titles[0].closest('aside[aria-label="Order"]')).toBeTruthy();
    expect(titles[0].getAttribute("data-testid")).toBe("order-panel-title");
    // The strip's title is still in the page for narrow screens, just not on desktop.
    expect(shownAt(document.querySelector('[data-testid="order-title"]')!, "desktop")).toBe(false);
    // Booking context, customer, Orders and New order stay in the strip on desktop.
    expect(shownText("No booking", "desktop")).toHaveLength(0);
    expect(shownAt(document.querySelector('[aria-label="Customer"]')!, "desktop")).toBe(true);
    expect(shownAt(buttonText("Orders")!, "desktop")).toBe(true);
    const newOrder = document.querySelector<HTMLButtonElement>('[aria-label="New order"]')!;
    expect(shownAt(newOrder, "desktop")).toBe(true);
    expect(newOrder.disabled).toBe(false);
    expect(shownText("New order", "desktop")).toHaveLength(1);
  });

  it("keeps the strip's title on phones, where the order panel lives in the sheet", async () => {
    await show(await createFixtureBackend());
    await click(tab("Spa"));
    await click(tile("Thai massage 60"));
    await settle();

    // Sheet closed: the strip names the order; the desktop panel is hidden.
    const titles = shownText("Order #1043", "phone");
    expect(titles).toHaveLength(1);
    expect(titles[0].getAttribute("data-testid")).toBe("order-title");
    expect(shownAt(order(), "phone")).toBe(false);

    // Sheet open: it is named by the order and shows the panel's own heading.
    await click(document.querySelector('[aria-label$="open the order"]'));
    const sheet = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(document.getElementById(sheet.getAttribute("aria-labelledby")!)?.textContent).toBe("Order #1043");
    const heading = shownText("Order #1043", "phone", sheet);
    expect(heading).toHaveLength(1);
    expect(heading[0].tagName).toBe("H2");
  });
});
