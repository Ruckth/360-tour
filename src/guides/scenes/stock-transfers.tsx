import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { AdminBranchProvider } from "@/components/admin/branch/branch-context";
import { branchStorageKeys } from "@/components/admin/branch/branch-selection";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { StockExpansionView } from "@/components/stock/StockExpansionView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { access, BRANCH, EMAIL } from "./people";
import type { SceneMaker } from "./scene";
import { stockAccess, stockPage } from "./stock";

/** Stock › Transfers & Lots › sending stock from Koh Samui to an invented second branch, Palm Cove. */
type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];
type TransferSummary = FunctionReturnType<typeof api.commerce.stockExpansion.listTransfers>["page"][number];
type TransferDetail = NonNullable<FunctionReturnType<typeof api.commerce.stockExpansion.transferDetail>>;
type TransferLine = TransferDetail["lines"][number];
type StoredTransfer = {
  summary: TransferSummary;
  note?: string;
  lines: { _id: TransferLine["_id"]; variantId: Id<"productVariants">; quantity: number; received: number }[];
};

const OTHER_BRANCH = {
  id: "gbranch-palmcove" as Id<"branches">,
  name: "Palm Cove",
  key: "palm-cove",
  slug: "palm-cove",
  state: "active" as const,
};
const DAY = 86_400_000;

export const stockTransfers: SceneMaker = () => {
  const now = Date.now();
  // Select the working branch in this frame's in-memory storage so the two-branch provider skips the branch picker.
  window.sessionStorage.setItem(branchStorageKeys(EMAIL).session, BRANCH.id);

  const item = (id: string, productName: string, label: string, sku: string, onHand: number, price: number): BalanceRow => ({
    variantId: `gvariant-${id}` as BalanceRow["variantId"],
    productId: `gproduct-${id}` as BalanceRow["productId"],
    productName, label, sku, status: "active", price, onHand, onOrder: 0, revision: 1,
    needsRecount: false, hasBalance: true, lotTracked: false,
  });

  let stock: BalanceRow[] = [
    item("oil", "Lemongrass massage oil", "250 ml", "OIL-LG-250", 12, 68_000),
    item("robe", "Spa robe", "White / M", "ROBE-WM", 18, 185_000),
    item("aloe", "Aloe gel", "200 ml", "ALOE-200", 9, 42_000),
    item("towel", "Bamboo towel", "Bath", "TOWEL-B", 24, 59_000),
    item("candle", "Sandalwood candle", "180 g", "CANDLE-SW", 8, 75_000),
    item("toner", "Rose water toner", "100 ml", "TONER-R100", 6, 52_000),
  ];

  const past = (code: string, state: TransferSummary["state"], daysAgo: number, variantId: string, quantity: number): StoredTransfer => {
    const _id = `gtransfer-${code}` as Id<"stockTransfers">;
    const createdAt = now - daysAgo * DAY;
    const sentAt = state === "received" ? createdAt + 2 * 3_600_000 : undefined;
    const closedAt = state === "received" ? createdAt + 8 * 3_600_000 : state === "cancelled" ? createdAt + 3_600_000 : undefined;
    return {
      summary: {
        _id, originId: BRANCH.id, destinationId: OTHER_BRANCH.id, state,
        reference: `TR-${code}`, revision: 1, createdAt, sentAt, closedAt, otherBranch: OTHER_BRANCH.name,
      },
      lines: [{ _id: `gtline-${code}` as TransferLine["_id"], variantId: `gvariant-${variantId}` as Id<"productVariants">, quantity, received: state === "received" ? quantity : 0 }],
    };
  };

  let transfers: StoredTransfer[] = [
    past("261222A4K9", "received", 3, "towel", 10),
    past("261218B7M2", "received", 7, "robe", 4),
    past("261213C9P5", "received", 12, "candle", 6),
    past("261209D2R8", "cancelled", 16, "aloe", 3),
  ];
  let seq = 0;

  const base = access("manager");
  const twoBranchAccess = {
    ...base,
    branches: [...base.branches, OTHER_BRANCH],
    stockBranchIds: [...(base.stockBranchIds ?? []), OTHER_BRANCH.id],
  };

  const client = createFakeConvex([
    stockAccess({ requester: true, buyer: true }),
    answer(api.commerce.stock.listBalances)(({ search }) => {
      const q = search?.trim().toLowerCase();
      if (!q) return stock;
      return stock.filter((row) => `${row.productName} ${row.label} ${row.sku ?? ""}`.toLowerCase().includes(q));
    }),
    answer(api.commerce.stockExpansion.listTransfers)(({ branchId, direction, state }) =>
      transfers
        .filter(({ summary }) => (direction === "origin" ? summary.originId === branchId : summary.destinationId === branchId))
        .filter(({ summary }) => !state || summary.state === state)
        .map(({ summary }) => summary),
    ),
    answer(api.commerce.stockExpansion.transferAvailability)(({ variantIds }) =>
      variantIds.map((variantId) => {
        const onHand = stock.find((row) => row.variantId === variantId)?.onHand ?? 0;
        return { variantId, onHand, sellable: onHand };
      }),
    ),
    answer(api.commerce.stockExpansion.transferDetail)(({ transferId }) => {
      const found = transfers.find(({ summary }) => summary._id === transferId);
      if (!found) return null;
      return {
        transfer: { ...found.summary, note: found.note, shortageReason: undefined },
        origin: BRANCH.name,
        destination: OTHER_BRANCH.name,
        permissions: {
          send: found.summary.state === "draft",
          cancel: found.summary.state === "draft",
          receive: false,
          closeShort: false,
        },
        lines: found.lines.map((line) => {
          const item = stock.find((row) => row.variantId === line.variantId);
          return {
            _id: line._id, variantId: line.variantId, quantity: line.quantity, received: line.received,
            dispatchMovementId: undefined, productName: item?.productName, label: item?.label, sku: item?.sku,
            onHand: found.summary.state === "draft" ? item?.onHand : undefined,
            sellable: found.summary.state === "draft" ? item?.onHand : undefined,
            lots: [],
          };
        }),
      };
    }),
    answer(api.commerce.stockExpansion.transferEvents)(() => []),
  ], [
    write(api.commerce.stockExpansion.createTransfer)(({ originId, destinationId, note, lines }) => {
      const code = `261225NEW${++seq}`;
      const _id = `gtransfer-${code}` as Id<"stockTransfers">;
      transfers = [{
        summary: {
          _id, originId, destinationId, state: "draft", reference: `TR-${code}`,
          revision: 0, createdAt: Date.now(), sentAt: undefined, closedAt: undefined, otherBranch: OTHER_BRANCH.name,
        },
        note,
        lines: lines.map((line, index) => ({
          _id: `gtline-${code}-${index}` as TransferLine["_id"], variantId: line.variantId, quantity: line.quantity, received: 0,
        })),
      }, ...transfers];
      return _id;
    }),
    write(api.commerce.stockExpansion.editTransfer)(({ transferId, destinationId, note, lines }) => {
      transfers = transfers.map((entry) => (entry.summary._id === transferId ? {
        summary: { ...entry.summary, destinationId, revision: entry.summary.revision + 1 },
        note,
        lines: lines.map((line, index) => ({
          _id: `gtline-edit-${index}` as TransferLine["_id"], variantId: line.variantId, quantity: line.quantity, received: 0,
        })),
      } : entry));
      return transferId;
    }),
    write(api.commerce.stockExpansion.sendTransfer)(({ transferId }) => {
      const target = transfers.find(({ summary }) => summary._id === transferId);
      if (target && target.summary.state === "draft") {
        const sentByVariant = new Map(target.lines.map((line) => [line.variantId, line.quantity]));
        stock = stock.map((row) => {
          const sent = sentByVariant.get(row.variantId);
          return sent ? { ...row, onHand: Math.max(0, row.onHand - sent) } : row;
        });
        transfers = transfers.map((entry) => (entry.summary._id === transferId ? {
          ...entry,
          summary: { ...entry.summary, state: "inTransit", sentAt: Date.now() },
        } : entry));
      }
      return transferId;
    }),
    write(api.commerce.stockExpansion.cancelTransfer)(({ transferId }) => {
      transfers = transfers.map((entry) => (entry.summary._id === transferId ? {
        ...entry,
        summary: { ...entry.summary, state: "cancelled", closedAt: Date.now() },
      } : entry));
      return "gtevent-cancel" as Id<"stockTransferEvents">;
    }),
  ]);

  return {
    client, role: "manager", start: "/admin/stock/expansion",
    pages: {
      "/admin/stock/expansion": (
        <StaffAccessProvider access={twoBranchAccess}>
          <AdminBranchProvider>
            {stockPage(<StockExpansionView />)}
          </AdminBranchProvider>
        </StaffAccessProvider>
      ),
    },
  };
};
