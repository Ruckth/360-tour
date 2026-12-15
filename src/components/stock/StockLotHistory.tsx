import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { X } from "lucide-react";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { ExpiredLotsBoundary } from "./ExpiredLotsCard";
import { formatSignedDelta } from "./stock-format";
import type { StockMovementKind } from "./stock-types";

type Entry = FunctionReturnType<typeof api.commerce.stockLots.lotHistory>["entries"][number];
type Translate = ReturnType<typeof useTranslations<"Commerce.stock.lots">>;

/** Movement kinds as a lot's history says them. */
const KIND: Record<StockMovementKind, string> = {
  purchase_receipt: "received", direct_receipt: "received", opening: "opening", sale: "sold", room_bill: "roomBill",
  return: "returned", taken_back: "takenBack", transfer_in: "transferIn", transfer_out: "transferOut", transfer_short: "transferShort",
  count: "counted", write_off: "writtenOff", adjust: "adjusted", lot_adjustment: "adjusted", correction: "correction",
  supplier_return: "supplierReturn",
};
const MOVEMENT_REASONS = new Set(["expired", "lost", "damaged", "found"]);

function changeSummary(t: Translate, entry: Extract<Entry, { type: "correction" }>) {
  const { before, after } = entry;
  const lines = [];
  if (before.code !== after.code) lines.push(t("correct.change", { label: t("correct.code"), before: before.code, after: after.code }));
  if (before.supplierCode !== after.supplierCode) {
    lines.push(t("correct.change", { label: t("correct.supplierCode"), before: before.supplierCode ?? "—", after: after.supplierCode ?? "—" }));
  }
  if (before.expiresAt !== after.expiresAt) {
    lines.push(t("correct.change", { label: t("correct.expiry"), before: staffDate(before.expiresAt), after: staffDate(after.expiresAt) }));
  }
  if (before.receivedAt !== after.receivedAt) {
    lines.push(t("correct.change", {
      label: t("correct.arrived"), before: before.receivedAt === undefined ? "—" : staffDate(before.receivedAt),
      after: after.receivedAt === undefined ? "—" : staffDate(after.receivedAt),
    }));
  }
  return lines.join(" · ");
}

function HistoryLine({ entry }: { entry: Entry }) {
  const t = useTranslations("Commerce.stock.lots");
  if (entry.type === "expired") return <p className="font-medium text-foreground">{t("history.expired")}</p>;
  if (entry.type === "correction") {
    const reason = t(`reasons.${entry.reasonCode}`);
    return (
      <>
        <p className="font-medium text-foreground">
          {entry.branchName
            ? t("history.correctedAt", { name: entry.actorLabel, branch: entry.branchName, reason })
            : t("history.corrected", { name: entry.actorLabel, reason })}
        </p>
        <p className="text-muted-foreground">{changeSummary(t, entry)}</p>
        {entry.reason ? <p className="text-muted-foreground">“{entry.reason}”</p> : null}
      </>
    );
  }
  const kind = t(`history.kinds.${KIND[entry.movementKind]}`);
  const quantity = formatSignedDelta(entry.quantity);
  const reason = entry.reasonCode && MOVEMENT_REASONS.has(entry.reasonCode) ? t(`history.reasons.${entry.reasonCode as "expired"}`) : null;
  return (
    <p className="font-medium text-foreground">
      {entry.actorLabel ? t("history.movedBy", { kind, name: entry.actorLabel, quantity }) : t("history.moved", { kind, quantity })}
      {reason ? ` · ${reason}` : null}
    </p>
  );
}

/** A lot's history at this branch, newest first, for any stock role. Older movements stay in Activity. */
export function LotHistory({ branchId, lotId, code, variantId, onClose }: {
  branchId: Id<"branches">;
  lotId: Id<"stockLots">;
  code: string;
  variantId: Id<"productVariants">;
  onClose: () => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  return (
    <Card data-testid="lot-history" className="grid gap-2 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{t("history.title", { code })}</h3>
        <Button type="button" variant="ghost" size="icon" className="size-11 sm:size-9" aria-label={t("history.close")} onClick={onClose}>
          <X aria-hidden className="size-4" />
        </Button>
      </div>
      <ExpiredLotsBoundary resetKey={lotId}>
        <HistoryList branchId={branchId} lotId={lotId} variantId={variantId} />
      </ExpiredLotsBoundary>
    </Card>
  );
}

function HistoryList({ branchId, lotId, variantId }: { branchId: Id<"branches">; lotId: Id<"stockLots">; variantId: Id<"productVariants"> }) {
  const t = useTranslations("Commerce.stock.lots");
  const history = useQuery(api.commerce.stockLots.lotHistory, { branchId, lotId });
  if (history === undefined) return <SkeletonRows label={t("history.show")} rows={3} />;
  return (
    <>
      {history.entries.length ? (
        <ol className="grid text-sm">
          {history.entries.map((entry) => (
            <li key={`${entry.type}:${entry.type === "movement" ? entry.movementId : entry.at}`}
              className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] gap-3 border-b border-border/60 py-2 last:border-0">
              <span className="text-xs tabular-nums text-muted-foreground">{staffDateTime(entry.at)}</span>
              <div className="min-w-0"><HistoryLine entry={entry} /></div>
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-muted-foreground">{t("history.empty")}</p>}
      {history.more ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>{t("history.more")}</span>
          <ButtonLink size="sm" variant="outline" href={`/admin/stock/activity?variantId=${variantId}`}>{t("history.seeActivity")}</ButtonLink>
        </div>
      ) : null}
    </>
  );
}
