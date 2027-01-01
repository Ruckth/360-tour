// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Doc } from "convex/_generated/dataModel";
import { getPropertyDetails, listProperties } from "convex/concierge/tools/property";
import { publishBlocker, publishChecklist } from "convex/shared/villaPublish";
import { PropertyImage } from "@/components/property/PropertyImage";

vi.mock("@/platform/image", () => ({ default: (props: { src: string; alt: string; onError?: () => void }) => createElement("img", { src: props.src, alt: props.alt, onError: props.onError }) }));

const RETIRED = ["/garden-image.webp", "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&h=800&fit=crop"];
const REAL = "https://media.example/villa/pool.webp";
const villa = (images: string[]) => ({ slug: "garden-suite", name: "Garden Suite", tagline: "", description: "Quiet.", images, pricePerNight: 100_000, currency: "THB", maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, amenities: [], directDiscountPercent: 0 }) as unknown as Doc<"properties">;

it("sends a chat card with a real photo, or with no picture at all", async () => {
  const bare = [villa(RETIRED)];
  for (const sent of [await getPropertyDetails({ propertySlug: "garden-suite" }, bare), await listProperties(bare)]) {
    expect(sent).not.toContain("imageUrl");
  }
  const mixed = [villa([...RETIRED, REAL])];
  for (const sent of [await getPropertyDetails({ propertySlug: "garden-suite" }, mixed), await listProperties(mixed)]) {
    expect(sent).toContain(REAL);
    expect(sent).not.toContain("garden-image");
  }
});

it("does not count a retired picture towards publishing", () => {
  expect(publishBlocker(villa(RETIRED))).toBe("Add at least one photo before publishing");
  expect(publishBlocker(villa([...RETIRED, REAL]))).toBeNull();
  expect(publishChecklist(villa([...RETIRED, REAL]), 0)[1]).toMatchObject({ label: "Photos: 1 of 3", state: "advised" });
});

let unmount = () => {};
afterEach(() => unmount());

it("shows the resort's mark and the villa's name where there is no photo", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  unmount = () => { act(() => root.unmount()); host.remove(); };
  await act(async () => root.render(createElement(PropertyImage, { src: REAL, alt: "Garden Suite photo 1", name: "Garden Suite" })));
  // A photo that fails to load ends on the same card, which names the villa and not "photo 1".
  await act(async () => { host.querySelector("img")!.dispatchEvent(new Event("error")); });
  expect(host.textContent).toBe("Garden Suite");
  expect(host.querySelector("img")?.getAttribute("src")).toBe("/favicon.svg");
  expect(host.querySelector("svg")).toBeNull();
});
