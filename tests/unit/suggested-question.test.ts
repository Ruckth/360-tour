import { describe, expect, it } from "vitest";
import { normalizeSuggestedQuestion } from "convex/shared/chatSuggestions";

describe("normalizeSuggestedQuestion", () => {
  it("normalizes punctuation and casing for repeat checks", () => {
    expect(normalizeSuggestedQuestion("  What's included when booking direct?! ")).toBe(
      "what is included when booking direct",
    );
  });
});
