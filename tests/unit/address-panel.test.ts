// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { closeAddressPanel } from "@/platform/address-panel";
import type { Href } from "@/platform/href";

// The browser's own history is in tests/browser/panel-back.spec.ts; here, when a close goes back and when it replaces.
const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
const replace = vi.fn();

/** The browser stands on `href`, pushed over `over` on the same page (none: come from elsewhere). */
function close(href: string, over: string | undefined, without: string, options = {}) {
  back.mockClear();
  replace.mockClear();
  window.history.replaceState(over === undefined ? null : { __openedOver: over }, "", href);
  closeAddressPanel({ replace }, without as Href, options);
  return back.mock.calls.length ? "back" : replace.mock.calls.length ? "replace" : "nothing";
}

it("goes back only over the page's own address", () => {
  expect(close("/hotel?booking=1", "/hotel", "/hotel")).toBe("back");
  expect(close("/hotel?b=2&booking=1", "/hotel/?b=2", "/hotel?b=2")).toBe("back");
  expect(close("/hotel?a=1&b=2&booking=1", "/hotel?b=2&a=1", "/hotel?a=1&b=2")).toBe("back");
});

it("replaces when it came from elsewhere, or the page has moved on under the panel", () => {
  expect(close("/hotel?booking=1", undefined, "/hotel", { ignoreBlocker: true })).toBe("replace");
  expect(replace).toHaveBeenCalledWith("/hotel", { scroll: false, ignoreBlocker: true });
  expect(close("/hotel?day=2&booking=1", "/hotel?day=1", "/hotel?day=2")).toBe("replace");
  expect(close("/hotel?booking=2", "/hotel?booking=1", "/hotel")).toBe("replace");
});

it("does nothing when pressed again after it closed, and leaves another page alone", () => {
  expect(close("/hotel", "/hotel", "/hotel")).toBe("nothing");
  // The router drops this replace itself (`onlyWhileOn`); going back would not.
  expect(close("/stock?x=1", "/stock", "/stock", { onlyWhileOn: "/hotel" })).toBe("replace");
});
