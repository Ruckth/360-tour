import type { Id } from "convex/_generated/dataModel";
import { describe, expect, it } from "vitest";
import { valuedParts, type PartDraft, type Services } from "@/components/admin/packages/package-form";
import { EXAMPLE_PACKAGE, packageSplit } from "@/components/admin/packages/package-split";

const service = (id: string) => id as Id<"services">;
/** By name, as the server sends them: the facial comes first here, whichever was chosen first. */
const services: Services = [
  { serviceId: service("facial"), name: "Facial", durationMin: 60, options: [{ durationMin: 60, price: 200_000 }] },
  { serviceId: service("massage"), name: "Massage", durationMin: 90, options: [{ durationMin: 60, price: 100_000 }, { durationMin: 90, price: 140_000 }, { durationMin: 120, price: null }] },
];
const sessions = (change: Partial<Extract<PartDraft, { kind: "session" }>> = {}): PartDraft => ({ key: "s", kind: "session", units: "5", serviceIds: [service("massage")], durationMins: [60], gone: [], worth: "", ...change });
const product = (change: Partial<Extract<PartDraft, { kind: "product" }>> = {}): PartDraft => ({ key: "p", kind: "product", units: "1", label: "Robe", product: { variantId: "robe" as Id<"productVariants"> }, ranged: false, gone: false, worth: "", alone: 129_000, ...change });
const voucher = (amount = "500"): PartDraft => ({ key: "v", kind: "voucher", amount });

describe("how a package's price is shared", () => {
  it("gives the voucher its full value, or its share of the normal price, and always adds up to the price", () => {
    const { price, contents } = EXAMPLE_PACKAGE;
    expect(packageSplit(price, contents, "voucher_face_value")).toEqual([{ kind: "voucher", share: 50_000 }, { kind: "sessions", share: 526_749 }, { kind: "product", share: 113_251 }]);
    expect(packageSplit(price, contents, "relative_standalone")![0]).toEqual({ kind: "voucher", share: 44_288 });
    for (const rule of ["voucher_face_value", "relative_standalone"] as const) for (const typed of [price, 750_000, 1_234_500, 60_000]) {
      expect(packageSplit(typed, contents, rule)!.reduce((sum, { share }) => sum + share, 0)).toBe(typed);
    }
  });

  it("shows nothing for a price the rule refuses", () => {
    expect(packageSplit(40_000, EXAMPLE_PACKAGE.contents, "voucher_face_value")).toBeNull();
    expect(packageSplit(0, EXAMPLE_PACKAGE.contents, "voucher_face_value")).toBeNull();
  });
});

describe("what a typed part costs alone", () => {
  const alone = (part: PartDraft) => { const [value] = valuedParts([part], services) ?? []; return value && (value.kind === "sessions" ? value.serviceUnitPrices[0] : value.kind === "product" ? value.variantUnitPrice : value.face); };

  it("is the first chosen service at the length it has, its usual one first, as the till values it", () => {
    expect(alone(sessions())).toBe(100_000);
    expect(alone(sessions({ durationMins: [60, 90] }))).toBe(140_000);
    expect(alone(sessions({ serviceIds: [service("massage"), service("facial")] }))).toBe(100_000);
    expect(alone(sessions({ serviceIds: [service("facial"), service("massage")], durationMins: [90] }))).toBe(140_000);
  });

  it("is what the owner says where the price is a range, and nothing until they do", () => {
    expect(alone(sessions({ durationMins: [120] }))).toBeUndefined();
    expect(alone(sessions({ durationMins: [120], worth: "1,500" }))).toBe(150_000);
    expect(alone(product())).toBe(129_000);
    expect(alone(product({ alone: null }))).toBeUndefined();
    expect(alone(product({ alone: null, ranged: true, worth: "900" }))).toBe(90_000);
  });

  it("is not worked out from half a part or a number no package can hold", () => {
    expect(valuedParts([sessions(), voucher("")], services)).toBeNull();
    expect(valuedParts([sessions({ units: "" })], services)).toBeNull();
    expect(valuedParts([sessions({ units: "99999999" }), voucher()], services)).toBeNull();
    expect(valuedParts([product({ units: "99999999" }), voucher()], services)).toBeNull();
  });
});
