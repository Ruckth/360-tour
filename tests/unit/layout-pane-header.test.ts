// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PaneHeader, type PaneHeaderProps } from "@/components/ui/layout/pane-header";

// The header owns its wrapping and spacing: a caller can't pass className (typecheck fails).
// @ts-expect-error className is not a PaneHeader prop.
const restyled: PaneHeaderProps = { title: "Tideglass Pool Residence", className: "flex-nowrap" };
// A toolbar's leading controls replace the title; a header can't have both.
// @ts-expect-error leading and title are exclusive.
const both: PaneHeaderProps = { title: "Calendar", leading: "Today" };
void [restyled, both];

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (props: PaneHeaderProps) => act(() => root.render(createElement(PaneHeader, props)));
const heading = () => host.querySelector("h2")!;

it("keeps the title in its own span, the badge beside it, and truncate off the flex heading", () => {
  const badge = createElement("span", { "data-testid": "badge" }, "Active");
  render({ title: "Tideglass Pool Residence", badge, description: "/rooms/pool-villa", actions: createElement("button", { type: "button" }, "Archive") });
  const [title, badgeSlot] = heading().children;
  expect(title!.textContent).toBe("Tideglass Pool Residence");
  expect(badgeSlot!.querySelector("[data-testid=badge]")).not.toBeNull();
  expect(badgeSlot!.className).toContain("shrink-0");
  expect(heading().className).not.toMatch(/\btruncate\b/);
  expect(heading().className).toContain("flex-wrap");
  expect(host.textContent).toContain("/rooms/pool-villa");
  expect(host.querySelector("[data-slot=pane-header-actions] button")?.textContent).toBe("Archive");

  render({ title: "Tideglass Pool Residence", titleWrap: "truncate" });
  expect(heading().className).not.toMatch(/\btruncate\b/);
  expect(heading().firstElementChild!.className).toMatch(/\bmin-w-0\b.*\btruncate\b/);
  expect(host.querySelector("[data-slot=pane-header-actions]")).toBeNull();
});

it("puts a toolbar's leading controls in place of the title", () => {
  render({ leading: createElement("button", { type: "button" }, "Today"), actions: createElement("button", { type: "button" }, "New") });
  expect(heading()).toBeNull();
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Today", "New"]);
});
