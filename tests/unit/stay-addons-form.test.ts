import type { Id } from "convex/_generated/dataModel";
import {
  appointmentQuestionCatalog,
  stayAddOnQuestionCatalog,
} from "convex/shared/intakeCatalog";
import { MAX_PRICE } from "convex/shared/orderMath";
import { describe, expect, it } from "vitest";
import {
  buildMaxByPropertyPayload,
  buildPropertyNameMap,
  draftFromItem,
  emptyDraft,
  maxBadgeLabel,
  parsePositiveLimit,
  parsePriceToSatang,
  syncDraftWithServerItem,
  validateNewDraft,
  villasSummary,
  type CatalogueProperty,
  type StayAddOnView,
} from "@/components/admin/stay-addons/stayAddOnForm";

const poolId = "prop_pool" as Id<"properties">;
const gardenId = "prop_garden" as Id<"properties">;
const oldId = "prop_old" as Id<"properties">;

const PROPERTIES: CatalogueProperty[] = [
  { _id: poolId, name: "Pool Villa", slug: "pool-villa", status: "active", archived: false },
  { _id: gardenId, name: "Garden Villa", slug: "garden-villa", status: "active", archived: false },
  { _id: oldId, name: "Old Villa", slug: "old-villa", status: "archived", archived: true },
];

function makeItem(overrides: Partial<StayAddOnView> = {}): StayAddOnView {
  return {
    _id: "addon_1" as Id<"stayAddOns">,
    name: "Celebration set",
    description: "Flowers and cake.",
    price: 250_000,
    currency: "THB",
    chargeUnit: "per_stay",
    vatProfile: "standard",
    noticeHours: 48,
    limit: { kind: "per_stay", max: 1 },
    propertyScope: "all",
    propertyIds: [],
    requiresConfirmation: true,
    questionPreferences: { menu: "required" },
    status: "active",
    revision: 1,
    createdAt: 1_765_000_000_000,
    updatedAt: 1_765_000_000_000,
    ...overrides,
  };
}

describe("stayAddOnForm pure helpers", () => {
  it("parses prices to integer satang and rejects blank, invalid, negative, or out-of-range prices", () => {
    expect(parsePriceToSatang("0")).toEqual({ ok: true, value: 0 });
    expect(parsePriceToSatang("450")).toEqual({ ok: true, value: 45_000 });
    expect(parsePriceToSatang("1,250.50")).toEqual({ ok: true, value: 125_050 });
    expect(parsePriceToSatang("99.5")).toEqual({ ok: true, value: 9_950 });

    expect(parsePriceToSatang("")).toEqual({ ok: false, error: "Enter a price." });
    expect(parsePriceToSatang("   ")).toEqual({ ok: false, error: "Enter a price." });
    expect(parsePriceToSatang("-50")).toEqual({
      ok: false,
      error: "Enter a valid price in baht (up to 2 decimals).",
    });
    expect(parsePriceToSatang("10.123")).toEqual({
      ok: false,
      error: "Enter a valid price in baht (up to 2 decimals).",
    });
    expect(parsePriceToSatang("abc")).toEqual({
      ok: false,
      error: "Enter a valid price in baht (up to 2 decimals).",
    });

    const overMax = parsePriceToSatang(String(Math.floor(MAX_PRICE / 100) + 1));
    expect(overMax.ok).toBe(false);
    if (!overMax.ok) expect(overMax.error).toContain("Price must be between ฿0 and");
  });

  it("parses positive limits between 1 and 99", () => {
    expect(parsePositiveLimit("1", "Maximum")).toEqual({ ok: true, value: 1 });
    expect(parsePositiveLimit(" 99 ", "Maximum")).toEqual({ ok: true, value: 99 });

    expect(parsePositiveLimit("0", "Maximum").ok).toBe(false);
    expect(parsePositiveLimit("100", "Maximum").ok).toBe(false);
    expect(parsePositiveLimit("1.5", "Maximum").ok).toBe(false);
    expect(parsePositiveLimit("", "Maximum").ok).toBe(false);
    expect(parsePositiveLimit("-2", "Maximum").ok).toBe(false);
  });

  it("builds per-villa limit payloads omitting blank inputs without seeding 1", () => {
    const activeProps = PROPERTIES.filter((p) => !p.archived);
    expect(buildMaxByPropertyPayload({ [poolId]: "2", [gardenId]: "" }, activeProps)).toEqual({
      ok: true,
      value: { [poolId]: 2 },
    });

    expect(buildMaxByPropertyPayload({ [poolId]: "", [gardenId]: "  " }, activeProps)).toEqual({
      ok: false,
      error: "Enter a maximum for at least one villa.",
    });

    const bad = buildMaxByPropertyPayload({ [poolId]: "0", [gardenId]: "2" }, activeProps);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("Maximum for Pool Villa");
  });

  it("initializes emptyDraft with empty price and blank per-villa limits, and validates new drafts", () => {
    const draft = emptyDraft(PROPERTIES);
    expect(draft.priceText).toBe("");
    expect(draft.maxByPropertyText[poolId]).toBe("");
    expect(draft.maxByPropertyText[gardenId]).toBe("");
    expect(draft.maxByPropertyText[oldId]).toBeUndefined();

    const invalid = validateNewDraft(draft, PROPERTIES);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.fieldErrors.name).toBe("Enter a name of 1–120 characters.");
      expect(invalid.fieldErrors.price).toBe("Enter a price.");
    }

    // Explicit "0" price is allowed.
    const validFree = validateNewDraft({ ...draft, name: "Welcome fruit", priceText: "0" }, PROPERTIES);
    expect(validFree).toEqual({
      ok: true,
      payload: expect.objectContaining({
        name: "Welcome fruit",
        price: 0,
        limit: { kind: "none" },
      }),
    });
  });

  it("syncDraftWithServerItem preserves dirty fields while updating clean fields from the server", () => {
    const initialItem = makeItem({ name: "Celebration set", price: 250_000, vatProfile: "standard" });
    const currentDraft = {
      ...draftFromItem(initialItem, PROPERTIES),
      name: "Typing new name…",
      description: "Unsaved description",
    };

    const updatedServerItem = makeItem({
      name: "Server name",
      description: "Server description",
      price: 300_000,
      vatProfile: "exempt",
      noticeHours: 72,
      revision: 2,
    });

    const synced = syncDraftWithServerItem(
      currentDraft,
      updatedServerItem,
      PROPERTIES,
      new Set(["name", "description"]),
    );

    // Dirty fields keep user's unsaved typing.
    expect(synced.name).toBe("Typing new name…");
    expect(synced.description).toBe("Unsaved description");
    // Clean fields update from server.
    expect(synced.priceText).toBe("3000");
    expect(synced.vatProfile).toBe("exempt");
    expect(synced.noticeHours).toBe(72);
  });

  it("formats archived villa names with (archived) in summaries and badges", () => {
    const names = buildPropertyNameMap(PROPERTIES);
    expect(names.get(poolId)).toBe("Pool Villa");
    expect(names.get(oldId)).toBe("Old Villa (archived)");

    const item = makeItem({
      propertyScope: "selected",
      propertyIds: [oldId],
      limit: { kind: "per_property", byPropertyId: { [oldId]: 2 } },
    });
    expect(villasSummary(item, names)).toBe("Old Villa (archived)");
    expect(maxBadgeLabel(item, names)).toBe("Max 2 in Old Villa (archived)");
  });

  it("derives stayAddOnQuestionCatalog from existing chef and common appointment definitions", () => {
    const chefAndCommon = new Map(
      appointmentQuestionCatalog("private-chef-dinner").map((field) => [field.key, field]),
    );
    expect(stayAddOnQuestionCatalog.map((q) => q.key)).toEqual([
      "menu",
      "diners",
      "setting",
      "prepareSupplies",
    ]);
    for (const field of stayAddOnQuestionCatalog) {
      const source = chefAndCommon.get(field.key);
      expect(source).toBeDefined();
      expect(field.label).toBe(source!.label);
      expect(field.purpose).toBe(source!.purpose);
      expect(field.type).toBe(source!.type);
      expect(field.choices).toEqual(source!.choices);
      expect(field.required).toBe(false);
    }
  });
});
