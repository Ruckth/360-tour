import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { Check, Copy, Download } from "lucide-react";
import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatMoney } from "@/shared/format";
import { refusalData } from "@/shared/format/errors";
import { useLocale, useTranslations } from "use-intl";
import { promptPayPayload, qrAmount } from "@/lib/booking/thai-qr";
import { buildQrMatrix } from "@/lib/qr-matrix";

export type GuestTransferCheck = NonNullable<FunctionReturnType<typeof api.bookings.transferChecks.stayPayOptions>["transfer"]["check"]>;
/** A bill's check has no part payment: only a stay's says what came in and what is left. */
export type TransferInstructionsCheck = Omit<GuestTransferCheck, "checkId" | "receivedMinor" | "leftMinor"> & Partial<Pick<GuestTransferCheck, "receivedMinor" | "leftMinor">>;

/** Draws a QR matrix on a white canvas and saves it as a PNG the guest can open in their bank app. */
export function saveQrPng({ size, path }: { size: number; path: string }, name: string, onDone?: (saved: boolean) => void) {
  const scale = 12;
  const margin = 4;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = (size + margin * 2) * scale;
  const context = canvas.getContext("2d");
  if (!context) {
    onDone?.(false);
    return;
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setTransform(scale, 0, 0, scale, margin * scale, margin * scale);
  context.fillStyle = "#000";
  if (typeof Path2D !== "undefined") {
    context.fill(new Path2D(path));
  } else {
    // Fallback for environments without Path2D: draw rectangles from the M x y h1v1h-1z path.
    for (const match of path.matchAll(/M(\d+) (\d+)/g)) {
      context.fillRect(Number(match[1]), Number(match[2]), 1, 1);
    }
  }
  const triggerDownload = (href: string, revoke: boolean) => {
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    if (revoke) setTimeout(() => URL.revokeObjectURL(href), 1000);
    onDone?.(true);
  };
  const shareOrDownloadBlob = (blob: Blob) => {
    if (typeof File !== "undefined" && typeof navigator !== "undefined" && typeof navigator.share === "function") {
      const file = new File([blob], name, { type: "image/png" });
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        void navigator.share({ files: [file], title: name }).then(
          () => onDone?.(true),
          (error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError") {
              onDone?.(false);
              return;
            }
            triggerDownload(URL.createObjectURL(blob), true);
          },
        );
        return;
      }
    }
    triggerDownload(URL.createObjectURL(blob), true);
  };
  if (typeof canvas.toBlob === "function") {
    canvas.toBlob((blob) => {
      if (blob) {
        shareOrDownloadBlob(blob);
        return;
      }
      try {
        triggerDownload(canvas.toDataURL("image/png"), false);
      } catch {
        onDone?.(false);
      }
    }, "image/png");
  } else {
    try {
      triggerDownload(canvas.toDataURL("image/png"), false);
    } catch {
      onDone?.(false);
    }
  }
}

function CopyRow({
  label,
  value,
  copyValue,
  onCopied,
}: {
  label: string;
  value: string;
  copyValue?: string;
  onCopied?: (label: string) => void;
}) {
  const t = useTranslations("Pay");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="break-words font-medium text-foreground tabular-nums">{value}</p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="min-h-10 shrink-0"
        aria-label={`${t("copy")} ${label}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(copyValue ?? value);
            setCopied(true);
            onCopied?.(label);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // Clipboard blocked: the value stays on screen to copy by hand.
          }
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? t("copied") : t("copy")}
      </Button>
    </div>
  );
}

/**
 * Shared bank transfer view over the server projection (`guestCheckView`). Used by both stay
 * checkout (W1a-1) and the private bill pay page (W1b-3) without duplicating transfer UI or QR logic.
 */
export function TransferInstructionsView({
  check,
  onMarkSent,
  onPayByCard,
  onRetry,
  switching = false,
  holdsDates = false,
}: {
  check: TransferInstructionsCheck;
  onMarkSent: () => Promise<unknown>;
  onPayByCard?: () => void;
  onRetry?: () => void;
  switching?: boolean;
  /** A stay's: once sent it waits for a person, however long, so no time is named. */
  holdsDates?: boolean;
}) {
  const t = useTranslations("Pay");
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"sentError" | "anotherWaiting" | null>(null);
  const [liveNotice, setLiveNotice] = useState("");
  const time = (ms: number) => formatDateTime(ms, { locale, timeZone: "local" });
  const amount = formatMoney(check.amountMinor, check.currency, { locale, decimals: "always", currencyDisplay: "code" });
  const qr = useMemo(
    () => (check.account.promptPayId ? buildQrMatrix(promptPayPayload(check.account.promptPayId, check.amountMinor)) : null),
    [check.account.promptPayId, check.amountMinor],
  );

  if (check.state === "confirmed") {
    return (
      <Alert role="status" aria-live="polite">
        <AlertDescription>{t("confirmed", { receipt: check.receiptNumber ?? "" })}</AlertDescription>
      </Alert>
    );
  }
  if (check.state === "closed") {
    return (
      <div className="space-y-3">
        <Alert role="status" aria-live="polite">
          <AlertDescription>{t(`closed.${check.closeReason ?? "not_found"}`)}</AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          {onRetry && <Button type="button" variant="outline" className="min-h-11" onClick={onRetry}>{t("tryAgain")}</Button>}
          {onPayByCard && <Button type="button" className="min-h-11" onClick={onPayByCard}>{t("payByCard")}</Button>}
        </div>
      </div>
    );
  }

  return (
    <div data-testid="transfer-instructions" className="space-y-4">
      <div aria-live="polite" className="sr-only">{liveNotice}</div>
      <div className="divide-y divide-border rounded-xl border border-border bg-card px-3.5">
        <CopyRow label={t("amount")} value={amount} copyValue={qrAmount(check.amountMinor)} onCopied={() => setLiveNotice(`${t("amount")} ${t("copied")}`)} />
        <CopyRow label={t("bank")} value={check.account.bankName} onCopied={() => setLiveNotice(`${t("bank")} ${t("copied")}`)} />
        <CopyRow label={t("accountName")} value={check.account.accountName} onCopied={() => setLiveNotice(`${t("accountName")} ${t("copied")}`)} />
        <CopyRow label={t("accountNumber")} value={check.account.accountNumber} copyValue={check.account.accountNumber.replace(/\D/g, "")} onCopied={() => setLiveNotice(`${t("accountNumber")} ${t("copied")}`)} />
        <CopyRow label={t("reference")} value={check.reference} onCopied={() => setLiveNotice(`${t("reference")} ${t("copied")}`)} />
      </div>
      <p className="text-sm text-muted-foreground">{t("exactAmount", { amount })} {t("referenceHint")}</p>
      {qr && (
        <figure className="flex flex-col items-center gap-2.5">
          <div className="rounded-2xl border border-border bg-white p-3 shadow-xs">
            <svg
              viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`}
              className="size-56 bg-white"
              role="img"
              aria-label={t("qrLabel", { amount })}
              shapeRendering="crispEdges"
            >
              <path d={qr.path} fill="#000" />
            </svg>
          </div>
          <figcaption className="text-center text-xs text-muted-foreground">{t("qrHint")}</figcaption>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11"
            onClick={() => saveQrPng(qr, `promptpay-${check.reference}.png`, (saved) => {
              if (saved) setLiveNotice(t("qrSaved"));
            })}
          >
            <Download aria-hidden />
            {t("saveQr")}
          </Button>
        </figure>
      )}
      {check.state === "reserved" ? (
        <div className="space-y-2.5">
          <p className="text-sm text-foreground">{t("sendBy", { time: time(check.holdUntil) })}</p>
          <Button
            type="button"
            className="min-h-11 w-full"
            disabled={busy || switching}
            aria-busy={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onMarkSent();
              } catch (err) {
                setError(refusalData(err)?.code === "another_waiting" ? "anotherWaiting" : "sentError");
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("sent")}
          </Button>
          {onPayByCard && (
            <Button type="button" variant="outline" className="min-h-11 w-full" disabled={busy || switching} onClick={onPayByCard}>
              {t("payByCard")}
            </Button>
          )}
          {/* They have usually sent the money already: never steer them to card here. */}
          {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
        </div>
      ) : (
        <Alert role="status" aria-live="polite">
          <AlertDescription>{holdsDates ? t("checkingStay") : t("checking", { time: time(check.holdUntil) })}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/**
 * W1a stay bank transfer wrapper: binds the stay checkout `markTransferSent` mutation to the shared
 * `TransferInstructionsView` projection.
 */
export function TransferInstructions({ bookingId, accessToken, check, onPayByCard, onRetry }: {
  bookingId: Id<"bookings">;
  accessToken: string;
  check: GuestTransferCheck;
  onPayByCard?: () => void;
  onRetry?: () => void;
}) {
  const markSent = useMutation(api.bookings.transferChecks.markTransferSent);
  return (
    <TransferInstructionsView
      check={check}
      onMarkSent={() => markSent({ bookingId, accessToken, checkId: check.checkId })}
      onPayByCard={onPayByCard}
      onRetry={onRetry}
      holdsDates
    />
  );
}
