import type { SaleType } from "convex/shared/staffPay/programme";
import { BedDouble, Flower2, Package, Repeat, ShoppingBag } from "lucide-react";
import type { ReactNode } from "react";

const ICON = "size-4 text-muted-foreground";

/** One icon per sale type, for the profile's commission rows and My pay's "This month". Decorative. */
export const SALE_TYPE_ICON: Record<SaleType, ReactNode> = {
  service: <Flower2 aria-hidden className={ICON} />,
  product: <ShoppingBag aria-hidden className={ICON} />,
  package: <Package aria-hidden className={ICON} />,
  session: <Repeat aria-hidden className={ICON} />,
  stayAddon: <BedDouble aria-hidden className={ICON} />,
};

/** The chart's segment names, in SALE_TYPES order. */
export const SALE_TYPE_SEGMENTS = ["Services", "Products", "Packages", "Sessions", "Stay add-ons"];
