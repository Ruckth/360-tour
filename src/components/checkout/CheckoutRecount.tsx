import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { StockCountSheet } from "@/components/stock/StockBalanceSheets";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { useQueryStatus } from "@/shared/convex/use-query-status";

export type RecountTarget = { branchId: Id<"branches">; branchName: string; variantId: Id<"productVariants"> };

/**
 * The count sheet for one item tapped as "Needs recount" at the till, the same sheet as on Stock › Balances. Loaded
 * only when tapped. Stays mounted after a count so it can say what was counted.
 */
export default function CheckoutRecount({ branchId, branchName, variantId, onClose }: RecountTarget & { onClose: () => void }) {
  const t = useTranslations("Commerce.stock.recount");
  const balances = useTranslations("Commerce.stock.balances.view");
  const access = useQueryStatus(api.commerce.stock.access, { branchId });
  const item = useQueryStatus(api.commerce.stock.selectedBalances, { branchId, variantIds: [variantId], includeRecount: true });
  const [done, setDone] = useState(false);
  const toast = useToast();

  return (
    <>
      {done ? null : access.status === "error" || item.status === "error" ? (
        <p role="alert" className="text-sm text-destructive">{t("failed")}</p>
      ) : !access.data || !item.data ? (
        <Spinner label={t("loading")} />
      ) : !item.data.length ? (
        <p role="alert" className="text-sm text-destructive">{t("failed")}</p>
      ) : (
        <StockCountSheet
          branchId={branchId}
          branchName={branchName}
          items={item.data}
          liveItems={item.data}
          staffKey={access.data.actorEmail}
          lead={access.data.lead}
          onClose={onClose}
          onSuccess={(posted) => {
            setDone(true);
            toast.show(balances("counted", { count: posted.lines.length }));
          }}
        />
      )}
      <Toast {...toast} />
    </>
  );
}
