import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { ReactNode } from "react";
import { StockSectionShell } from "@/components/stock/StockSectionNav";
import { answer } from "../engine/fake-convex";
import { BRANCH, EMAIL } from "./people";

type StockAccess = FunctionReturnType<typeof api.commerce.stock.access>;
const DAY = 86_400_000;

/** What the sample person may do in Stock: read and nothing else, unless the scene says more. Asked by every Stock page. */
export const stockAccess = (may: Partial<StockAccess> = {}) => answer(api.commerce.stock.access)(() => ({
  requester: false, buyer: false, approver: false, receiver: false, lead: false, read: true, directOrder: false, directReceipt: false,
  sellMode: "warn", blockUnlocked: true, countRecountUnits: 4, lastFullCountAt: Date.now() - 31 * DAY, morningDigest: true, policyRevision: 1,
  policy: { separateReceiving: false, directOrderLimit: null, overReceiptTolerancePct: 0, receivingContact: undefined, receivingPhone: undefined },
  canManageGrants: false, canManageProducts: false, branchName: BRANCH.name, actorEmail: EMAIL, canChangeMode: false, canReadCost: false,
  canStartCount: false, canCount: false, stockGoLive: { at: Date.now() - 90 * DAY },
  ...may,
}));

/** A page of Stock, inside the section's own frame. */
export const stockPage = (page: ReactNode) => <StockSectionShell>{page}</StockSectionShell>;
