// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
import { Row, type RowProps } from "@/components/ui/layout/row";

// The row owns its surface and inset: a caller can't pass className (typecheck fails), nor style it.
// @ts-expect-error className is not a Row prop.
const restyled: RowProps = { title: "Breakfast basket", onClick: () => {}, className: "hover:bg-transparent" };
void restyled;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("ul"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (props: RowProps) => act(() => root.render(createElement(Row, props)));
const action = () => host.querySelector<HTMLElement>("[data-slot=row-action]")!;

it("keeps controls and the opened editor beside the main action, never inside it", () => {
  const onClick = vi.fn();
  const row = (open: boolean): RowProps => ({
    open, onClick, title: "Breakfast basket",
    trailing: createElement("button", { type: "button" }, "⋯"),
    controls: createElement("button", { type: "button" }, "One more"),
    detail: createElement("button", { type: "button" }, "Remove item"),
  });
  render(row(false));
  expect(action().tagName).toBe("BUTTON");
  expect(action().getAttribute("aria-expanded")).toBe("false");
  expect(host.textContent).not.toContain("Remove item");
  render(row(true));
  expect(action().getAttribute("aria-expanded")).toBe("true");
  const li = host.querySelector("li[data-slot=row]")!;
  // Three sibling targets inside one row, none nested in the main action.
  expect([...li.querySelectorAll("button")].map((button) => [button.textContent, action().contains(button) && button !== action()])).toEqual([
    ["Breakfast basket", false], ["⋯", false], ["One more", false], ["Remove item", false],
  ]);
  action().click();
  expect(onClick).toHaveBeenCalledTimes(1);
});

it("renders no subtitle line without one, and a link as the main action", () => {
  render({ href: "/admin/hotel", title: "Maya Lin" });
  expect(action().tagName).toBe("A");
  expect(action().getAttribute("href")).toBe("/admin/hotel");
  expect(action().hasAttribute("aria-expanded")).toBe(false);
  expect(host.querySelector("[data-slot=row-subtitle]")).toBeNull();
  render({ href: "/admin/hotel", title: "Maya Lin", subtitle: "Garden Villa" });
  expect(host.querySelector("[data-slot=row-subtitle]")?.textContent).toBe("Garden Villa");
});
