import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CheckoutDialogContent } from "./CheckoutLayers";
import { useCommerceCopy } from "./commerce-copy";
import EditHistory from "./EditHistory";
import { VoucherCodeField } from "./VoucherCodeField";

/** Find a voucher by its code: what is left on it, its history and its changes. Nothing is spent. */
export default function VoucherLookup({ branchId, onClose }: { branchId?: Id<"branches">; onClose: () => void }) {
  const { t } = useCommerceCopy();
  const find = useMutation(api.pos.vouchers.find);
  const [voucherId, setVoucherId] = useState<Id<"vouchers"> | null>(null);
  if (voucherId) return <EditHistory target={{ targetType: "voucher", targetId: voucherId }} title={t("vouchers.giftSlipTitle")} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <CheckoutDialogContent className="max-w-md gap-4" data-testid="voucher-lookup">
        <DialogHeader>
          <DialogTitle>{t("vouchers.checkBalance")}</DialogTitle>
          <DialogDescription>{t("vouchers.typeCode")}</DialogDescription>
        </DialogHeader>
        <VoucherCodeField autoFocus submitLabel={t("vouchers.checkBalance")} onCode={async (code) => {
          const answer = await find({ code, ...(branchId ? { branchId } : {}) });
          if (answer.status === "refused") return answer.refusal;
          setVoucherId(answer.voucherId);
          return null;
        }} />
      </CheckoutDialogContent>
    </Dialog>
  );
}
