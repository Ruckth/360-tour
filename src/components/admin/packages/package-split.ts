import { splitPackagePrice, type PackageContent, type PackageContentShare } from "convex/shared/commerce/pricing";
import type { CommerceSettings } from "convex/shared/commerce/settings";

export type SplitRule = CommerceSettings["packageSplit"];
type Kind = PackageContentShare["kind"];

/** The package the rules explain the split with. */
export const EXAMPLE_PACKAGE: { name: string; price: number; contents: readonly PackageContent[] } = {
  name: "Gold Wellness",
  price: 690_000,
  contents: [
    { contentKey: "massage", kind: "sessions", units: 5, serviceUnitPrices: [120_000] },
    { contentKey: "robe", kind: "product", quantity: 1, variantUnitPrice: 129_000 },
    { contentKey: "gift", kind: "voucher", face: 50_000 },
  ],
};

const ORDER: readonly Kind[] = ["voucher", "sessions", "product"];

/** What of the price each kind of thing inside gets, by the till's own rule; null where that rule refuses what is typed (saving says why). */
export function packageSplit(price: number, contents: readonly PackageContent[], rule: SplitRule): { kind: Kind; share: number }[] | null {
  try {
    const { shares } = splitPackagePrice({ price, contents }, { packageSplit: rule });
    return ORDER.flatMap((kind) => {
      const own = shares.filter((share) => share.kind === kind);
      return own.length ? [{ kind, share: own.reduce((sum, { paidShare }) => sum + paidShare, 0) }] : [];
    });
  } catch {
    return null;
  }
}
