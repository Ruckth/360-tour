"use client";

import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { Check, Copy, Download } from "lucide-react";
import qrcode from "qrcode-generator";
import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useLocale, useTranslations } from "@/platform/intl";
import { promptPayPayload, qrAmount } from "@/lib/booking/thai-qr";

export type GuestTransferCheck = NonNullable<FunctionReturnType<typeof api.bookings.transferChecks.stayPayOptions>["transfer"]["check"]>;

/** QR modules as one SVG path, so the page needs no injected markup. */
function qrMatrix(payload: string) {
  const qr = qrcode(0, "M");
  qr.addData(payload);
  qr.make();
  const size = qr.getModuleCount();
  let path = "";
  for (let row = 0; row < size; row += 1) for (let col = 0; col < size; col += 1) if (qr.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
  return { size, path };
}

/** Draws the QR on a white canvas and saves it as a PNG the guest can open in their bank app. */
function saveQrImage({ size, path }: { size: number; path: string }, name: string) {
  const scale = 12;
  const margin = 4;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = (size + margin * 2) * scale;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setTransform(scale, 0, 0, scale, margin * scale, margin * scale);
  context.fillStyle = "#000";
  context.fill(new Path2D(path));
  canvas.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

function CopyRow({ label, value, copyValue }: { label: string; value: string; copyValue?: string }) {
  const t = useTranslations("Pay");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="break-words font-medium tabular-nums">{value}</p>
      </div>
      <Button type="button" size="sm" variant="outline" aria-label={`${t("copy")} ${label}`} onClick={async () => {
        try {
          await navigator.clipboard.writeText(copyValue ?? value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Clipboard blocked: the value stays on screen to copy by hand.
        }
      }}>
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? t("copied") : t("copy")}
      </Button>
    </div>
  );
}

/**
 * W1a guest bank transfer: our account and PromptPay QR with the exact amount, the booking reference
 * to quote, and "I've sent it". The QR carries no reference and never expires; the date hold and the
 * staff check window are shown separately. Card checkout stays available until the guest sends.
 */
export function TransferInstructions({ bookingId, accessToken, check, onPayByCard, onRetry }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  check: GuestTransferCheck;
  onPayByCard?: () => void;
  onRetry?: () => void;
}) {
  const t = useTranslations("Pay");
  const locale = useLocale();
  const markSent = useMutation(api.bookings.transferChecks.markTransferSent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const time = (ms: number) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ms);
  const amount = `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(check.amountMinor / 100)} ${check.currency}`;
  const qr = useMemo(() => (check.account.promptPayId ? qrMatrix(promptPayPayload(check.account.promptPayId, check.amountMinor)) : null), [check.account.promptPayId, check.amountMinor]);

  if (check.state === "confirmed") {
    return <Alert><AlertDescription>{t("confirmed", { receipt: check.receiptNumber ?? "" })}</AlertDescription></Alert>;
  }
  if (check.state === "closed") {
    return (
      <div className="space-y-3">
        <Alert><AlertDescription>{t(`closed.${check.closeReason ?? "not_found"}`)}</AlertDescription></Alert>
        <div className="flex flex-wrap gap-2">
          {onRetry && <Button type="button" variant="outline" onClick={onRetry}>{t("tryAgain")}</Button>}
          {onPayByCard && <Button type="button" onClick={onPayByCard}>{t("payByCard")}</Button>}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="divide-y rounded-lg border px-3">
        <CopyRow label={t("amount")} value={amount} copyValue={qrAmount(check.amountMinor)} />
        <CopyRow label={t("bank")} value={check.account.bankName} />
        <CopyRow label={t("accountName")} value={check.account.accountName} />
        <CopyRow label={t("accountNumber")} value={check.account.accountNumber} copyValue={check.account.accountNumber.replace(/\D/g, "")} />
        <CopyRow label={t("reference")} value={check.reference} />
      </div>
      <p className="text-sm text-muted-foreground">{t("exactAmount", { amount })} {t("referenceHint")}</p>
      {qr && (
        <figure className="flex flex-col items-center gap-2">
          <svg viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`} className="size-56 rounded-md bg-white" role="img" aria-label={t("qrLabel", { amount })} shapeRendering="crispEdges">
            <path d={qr.path} fill="#000" />
          </svg>
          <figcaption className="text-xs text-muted-foreground">{t("qrHint")}</figcaption>
          <Button type="button" size="sm" variant="outline" onClick={() => saveQrImage(qr, `promptpay-${check.reference}.png`)}>
            <Download aria-hidden />{t("saveQr")}
          </Button>
        </figure>
      )}
      {check.state === "reserved" ? (
        <div className="space-y-2">
          <p className="text-sm">{t("sendBy", { time: time(check.holdUntil) })}</p>
          <Button type="button" className="w-full" disabled={busy} onClick={async () => {
            setBusy(true);
            setError(false);
            try {
              await markSent({ bookingId, accessToken, checkId: check.checkId });
            } catch {
              setError(true);
            } finally {
              setBusy(false);
            }
          }}>{t("sent")}</Button>
          {onPayByCard && <Button type="button" variant="outline" className="w-full" onClick={onPayByCard}>{t("payByCard")}</Button>}
          {/* They have usually sent the money already: never steer them to card here. */}
          {error && <p role="alert" className="text-sm text-destructive">{t("sentError")}</p>}
        </div>
      ) : (
        <Alert><AlertDescription>{t("checking", { time: time(check.holdUntil) })}</AlertDescription></Alert>
      )}
    </div>
  );
}
