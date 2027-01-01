import { Printer, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { QrCode } from "@/components/ui/qr-code";
import { useCanShare } from "@/hooks/use-can-share";
import { printOnlyCss } from "@/lib/print-only-css";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { CheckoutDialogContent } from "./CheckoutLayers";
import { useCommerceCopy } from "./commerce-copy";
import type { CommerceCopy } from "./types";

export type GiftSlipData = { businessName: string; code: string; amount: number; expiresAt: number | null; name: string | null; branchName: string };

// The receipt under this dialog has its own print rules. The selector is said four times, so the slip's rules win over
// them: only the slip prints, on the desk printer's 80 mm roll.
const SLIP = "[data-gift-slip-paper]".repeat(4);
const PRINT_CSS = printOnlyCss(SLIP, {
  page: "size: 80mm 150mm; margin: 0;",
  box: "display: block !important; width: 80mm !important; padding: 6mm 5mm !important; border: 0 !important;",
  extra: `${SLIP} * { display: revert !important; } ${SLIP} svg { display: inline-block !important; }`,
});

/** The slip as plain text, for the share sheet: the code, never a link. */
function giftSlipText(slip: GiftSlipData, { t, money, date }: CommerceCopy) {
  return [
    slip.businessName, t("vouchers.giftSlipTitle"), t("vouchers.giftSlipValue", { amount: money(slip.amount) }), t("vouchers.giftSlipCode", { code: slip.code }),
    slip.name ? t("vouchers.giftSlipFor", { name: slip.name }) : null,
    slip.expiresAt === null ? t("vouchers.noExpiry") : t("vouchers.giftSlipExpires", { date: date(lastUsableAt(slip.expiresAt)) }),
    slip.branchName ? t("vouchers.useAt", { branch: slip.branchName }) : null, t("vouchers.notForStays"), t("vouchers.showCodeAtCheckout"),
  ].filter(Boolean).join("\n");
}

/**
 * The gift slip: the only screen with a voucher's full code. It prints alone, or goes to the share sheet of a phone or
 * tablet. The QR code holds the code itself, so Scan at Checkout reads it.
 */
export function GiftSlip({ slip, note, onClose }: { slip: GiftSlipData; note?: string; onClose: () => void }) {
  const copy = useCommerceCopy();
  const { t, money, date } = copy;
  const canShare = useCanShare();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <CheckoutDialogContent className="max-w-sm gap-4" data-testid="gift-slip">
        <style>{PRINT_CSS}</style>
        <DialogHeader>
          <DialogTitle>{t("buttons.giftSlip")}</DialogTitle>
          <DialogDescription>{note ?? t("vouchers.giftSlipSameCode")}</DialogDescription>
        </DialogHeader>
        <div data-gift-slip-paper="" className="rounded-xl border border-border bg-white p-5 text-center text-black">
          <p className="text-sm font-semibold [overflow-wrap:anywhere]" data-testid="gift-slip-business">{slip.businessName}</p>
          <p className="mt-1 font-serif text-xl">{t("vouchers.giftSlipTitle")}</p>
          <p className="mt-1 font-sans text-3xl font-semibold tabular-nums">{money(slip.amount)}</p>
          {slip.name ? <p className="mt-1 text-sm [overflow-wrap:anywhere]">{t("vouchers.giftSlipFor", { name: slip.name })}</p> : null}
          <QrCode value={slip.code} label={t("vouchers.giftSlipCode", { code: slip.code })} className="mx-auto mt-3 size-40" />
          <p className="mt-2 font-mono text-lg font-semibold whitespace-nowrap" data-testid="gift-slip-code">{slip.code}</p>
          <p className="mt-2 text-sm">{slip.expiresAt === null ? t("vouchers.noExpiry") : t("vouchers.giftSlipExpires", { date: date(lastUsableAt(slip.expiresAt)) })}</p>
          {slip.branchName ? <p className="text-sm">{t("vouchers.useAt", { branch: slip.branchName })}</p> : null}
          <p className="text-sm">{t("vouchers.notForStays")}</p>
          <p className="mt-2 text-xs">{t("vouchers.showCodeAtCheckout")}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="button" className="h-11" onClick={() => window.print()}><Printer aria-hidden className="size-4" />{t("vouchers.print")}</Button>
          {canShare ? (
            // Closing the share sheet is not a failure.
            <Button type="button" variant="secondary" className="h-11" onClick={() => void navigator.share({ title: t("vouchers.giftSlipTitle"), text: giftSlipText(slip, copy) }).catch(() => undefined)}>
              <Share2 aria-hidden className="size-4" />{t("vouchers.shareToPhone")}
            </Button>
          ) : null}
        </div>
      </CheckoutDialogContent>
    </Dialog>
  );
}
