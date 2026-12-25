import { expect, it } from "vitest";
import { typedOver } from "../../convex/shared/intakeRules";

it("keeps only what the person changed, over the answers as they are now", () => {
  const from = { oil: "Plain", music: "Yes", note: "a" };
  // Changed, taken back, left alone and newly answered here; the others were changed or answered elsewhere.
  expect(typedOver(from, { oil: "Herbal", note: "a", room: "Quiet" }, { oil: "Plain", music: "Yes", note: "b", tea: "Mint" }))
    .toEqual({ oil: "Herbal", note: "b", room: "Quiet", tea: "Mint" });
  expect(typedOver(from, from, {})).toEqual({});
});
