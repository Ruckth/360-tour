// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InputGroup } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/*
 * The touch-safe control groups (plan L4b): a ToggleGroup and an InputGroup grow with their 44px
 * touch controls (no fixed height), a grid group reads its own container, a prefix truncates in its
 * own span, and the blocks that own their layout refuse a className at compile time.
 */
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const fixedHeight = (el: Element) => el.className.split(/\s+/).filter((name) => /(^|:)h-\d/.test(name));
const noop = () => {};

it("lays out a grid group in two columns from its own container, with no fixed heights", async () => {
  const options = ["cash", "card", "other"].map((value) => createElement(ToggleGroupItem, { key: value, value }, value));
  await act(async () => root.render(createElement(ToggleGroup, { variant: "segmented", sizing: "grid", value: "cash", onValueChange: noop, "aria-label": "Method" }, options)));
  const group = host.querySelector('[role="radiogroup"]')!;
  expect(group.parentElement!.className.split(/\s+/)).toContain("@container");
  expect(group.className.split(/\s+/)).toEqual(expect.arrayContaining(["grid", "grid-cols-2", "@min-[24rem]:flex"]));
  expect([group, ...group.querySelectorAll("button")].flatMap(fixedHeight)).toEqual([]);
});

it("keeps a fit group's labels on one line and an equal group's options the same width", async () => {
  await act(async () => root.render(createElement(ToggleGroup, { variant: "segmented", sizing: "fit", value: "list", onValueChange: noop, "aria-label": "View" }, createElement(ToggleGroupItem, { value: "list" }, "List"))));
  expect(host.querySelector("button")!.className.split(/\s+/)).toContain("whitespace-nowrap");
  await act(async () => root.render(createElement(ToggleGroup, { variant: "segmented", value: "list", onValueChange: noop, "aria-label": "View" }, createElement(ToggleGroupItem, { value: "list" }, "List"))));
  const classes = host.querySelector("button")!.className.split(/\s+/);
  expect(classes).toContain("group-data-[variant=segmented]/toggle:flex-1");
  // The coarse minimum needs the segmented variant too: a plain pointer-coarse:min-h-11 loses to min-h-9.
  expect(classes).toEqual(expect.arrayContaining(["group-data-[variant=segmented]/toggle:min-h-9", "pointer-coarse:group-data-[variant=segmented]/toggle:min-h-11"]));
});

it("truncates an InputGroup prefix in its own span and gives the field a minimum height", async () => {
  await act(async () => root.render(createElement(InputGroup, { prefix: "go.resort/" }, createElement("input", { "aria-label": "Slug" }))));
  const field = host.firstElementChild!;
  const prefix = field.firstElementChild!;
  expect(prefix.className.split(/\s+/)).not.toContain("truncate");
  expect(prefix.firstElementChild!.className.split(/\s+/)).toEqual(["min-w-0", "truncate"]);
  expect(field.className.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-10", "pointer-coarse:min-h-11"]));
  expect(fixedHeight(field)).toEqual([]);
});

it("refuses a className on the blocks that own their layout", () => {
  // @ts-expect-error A grid group owns its columns, so it takes no className.
  void createElement(ToggleGroup, { sizing: "grid", className: "grid-cols-5", value: "a", onValueChange: noop });
  // @ts-expect-error InputGroup owns its height and widths.
  void createElement(InputGroup, { className: "h-10" });
  // The other sizings still take placement classes.
  void createElement(ToggleGroup, { sizing: "fit", className: "justify-self-start", value: "a", onValueChange: noop });
});
