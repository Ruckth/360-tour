import { ArrowRightLeft } from "lucide-react";
import { useTranslations } from "use-intl";
import type { Id } from "convex/_generated/dataModel";
import { itemAtBranchHref } from "convex/shared/commerce/stockLinks";
import { EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { unsafeHref } from "@/platform/href";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { formatUnits } from "./purchase-pack";
import { cellIncoming, cellStatuses, STATUS_TONE, transferOrigins, type CompareBranch, type CompareRow } from "./stock-compare";
import { CreateTransferSheet, nearby } from "./lazy-sheets";

/**
 * One item at one branch, opened from a cell of the All branches grid: its units there, a link to the item in that branch's
 * own Balances (counts, adjusts, lots), and the shortcut that requests a transfer into this branch from one that has spare.
 */
export function StockCompareCellSheet({
  row,
  branchId,
  branches,
  onClose,
  onRequestTransfer,
}: {
  row: CompareRow;
  branchId: Id<"branches">;
  branches: readonly CompareBranch[];
  onClose: () => void;
  onRequestTransfer: (originId: Id<"branches">) => void;
}) {
  const t = useTranslations("Commerce.stock.compare");
  const branch = branches.find((candidate) => candidate.branchId === branchId);
  const cell = row.cells.find((candidate) => candidate.branchId === branchId);
  if (!branch || !cell) return null;
  const statuses = cellStatuses(cell);
  const incoming = cellIncoming(cell);
  const origins = transferOrigins(row, branchId, branches);
  // The shortcut is for people who may send stock somewhere, into a branch that is open to receive.
  const mayRequest = branch.active && branches.some((candidate) => candidate.canSendFrom && candidate.branchId !== branchId);
  const figures = [
    { label: t("sheet.onHand"), value: formatUnits(cell.onHand, row) },
    { label: t("sheet.onOrder"), value: formatUnits(cell.onOrder, row) },
    { label: t("sheet.inTransit"), value: formatUnits(cell.inTransit, row) + (cell.transitMore ? "+" : "") },
    { label: t("sheet.reorderPoint"), value: cell.reorderPoint === undefined ? "—" : formatUnits(cell.reorderPoint, row) },
  ];

  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>{row.productName} · {row.label}</SheetTitle>
          <SheetDescription>
            {t("sheet.at", { branch: branch.name })}
            {row.sku ? <span className="font-mono"> · {row.sku}</span> : null}
          </SheetDescription>
        </>
      }
    >
      <div className="grid gap-5 px-5 py-4 sm:px-6">
        {statuses.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {statuses.map((status) => <StatusBadge key={status} tone={STATUS_TONE[status]} label={t(`status.${status}`)} />)}
          </div>
        ) : null}
        <dl className="grid grid-cols-2 gap-3">
          {figures.map((figure) => (
            <div key={figure.label} className="min-w-0 rounded-lg border border-border px-3 py-2">
              <dt className="text-xs text-muted-foreground">{figure.label}</dt>
              <dd className="break-words font-mono text-lg font-semibold tabular-nums text-foreground">{figure.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm text-muted-foreground">
          {t(cell.transitMore ? "sheet.incomingTotalMore" : "sheet.incomingTotal", { count: formatUnits(incoming, row) })}
        </p>
        <ButtonLink href={unsafeHref(itemAtBranchHref(row.sku || row.productName, branchId))} variant="outline" className="min-h-11 justify-self-start">
          {t("sheet.openInBalances", { branch: branch.name })}
        </ButtonLink>

        {mayRequest ? (
          <section aria-labelledby="compare-transfer-title" className="grid gap-2 border-t border-border pt-4">
            <h3 id="compare-transfer-title" className="font-serif text-base font-semibold text-foreground">{t("sheet.transferTitle")}</h3>
            {origins.length > 0 ? (
              <>
                <p className="text-sm text-muted-foreground">{t("sheet.transferHelp", { branch: branch.name })}</p>
                <div className="flex flex-wrap gap-2">
                  {origins.map((origin) => (
                    <Button
                      key={origin.branchId}
                      type="button"
                      variant="outline"
                      // A long branch name wraps instead of running past the sheet.
                      className="h-auto min-h-11 max-w-full whitespace-normal py-2 text-left"
                      {...nearby(CreateTransferSheet)} onClick={() => onRequestTransfer(origin.branchId)}
                    >
                      <ArrowRightLeft aria-hidden className="size-4 shrink-0" />
                      {t("sheet.transferFrom", { origin: origin.name, spare: formatUnits(origin.spare, row) })}
                    </Button>
                  ))}
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t("sheet.noSpare")}</p>
            )}
          </section>
        ) : null}
      </div>
    </EditorSheet>
  );
}
