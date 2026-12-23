import { expect, it } from "vitest";
import { BOOKING_TOOLS, SERVICE_BOOKING_TOOLS, TOOLS, isWrite, toolEffect } from "../../convex/concierge/tools/metadata";

// A tool with no effect listed would silently drop every early draft that calls it.
it("says for every concierge tool whether it only reads", () => {
  const names = [...TOOLS, ...BOOKING_TOOLS, ...SERVICE_BOOKING_TOOLS].map((tool) => tool.function.name);
  expect(names.filter((name) => toolEffect(name) === undefined)).toEqual([]);
  expect(names.filter((name) => /^(?:prepare|confirm|cancel)_/.test(name) !== isWrite(name))).toEqual([]);
  expect(toolEffect("check_service_availability")).toBe("clears_proposal");
  expect(toolEffect("toString")).toBeUndefined();
});
