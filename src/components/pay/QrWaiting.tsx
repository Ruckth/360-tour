import { Check, Clock, Copy, Download, QrCode } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/shared/format";
import { useLocale, useTranslations } from "use-intl";
import type { PaySheetChoice } from "./PaySheet";
import { buildQrMatrix } from "@/lib/qr-matrix";
import { saveQrPng } from "./TransferInstructions";

export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function copyableAmount(amountMinor: number): string {
  return `${Math.floor(amountMinor / 100)}.${String(Math.abs(amountMinor) % 100).padStart(2, "0")}`;
}

/**
 * Shared embedded Thai QR (PromptPay) waiting screen (W1b-3).
 *
 * - Renders the gateway's exact-amount QR payload onto a crisp white tile (light and dark safe).
 * - Supports same-device "Save QR image" (PNG download with screenshot guidance if blocked) and
 *   "Copy amount" with polite screen-reader announcements.
 * - Counts down to `validUntil`. When the timer hits zero before the server closes the attempt,
 *   it hides the code and says we are checking payment (never falsely claiming nothing was charged
 *   while outcome is unproven).
 * - Conditional fallback links appear ONLY for methods the server reports as available for this bill.
 */
export function QrWaiting({
  amountMinor,
  currency,
  qrData,
  validUntil,
  billNumber,
  fallbackChoices = [],
  switching = false,
  switchError = false,
  onSwitchMethod,
  nowProvider = Date.now,
}: {
  amountMinor: number;
  currency: string;
  qrData: string;
  validUntil: number;
  billNumber?: number;
  fallbackChoices?: readonly PaySheetChoice[];
  switching?: boolean;
  switchError?: boolean;
  onSwitchMethod?: (choice: PaySheetChoice) => void;
  nowProvider?: () => number;
}) {
  const t = useTranslations("GuestPay");
  const locale = useLocale();
  const [now, setNow] = useState(() => nowProvider());
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "failed">("idle");
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const id = setInterval(() => {
      const current = nowProvider();
      setNow(current);
      if (current >= validUntil) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [validUntil, nowProvider]);

  const remainingMs = Math.max(0, validUntil - now);
  const expired = remainingMs <= 0;
  const formatted = formatMoney(amountMinor, currency, { locale });
  const qr = useMemo(() => buildQrMatrix(qrData), [qrData]);

  const cardChoice = fallbackChoices.find((choice) => choice.method === "card");
  const transferChoice = fallbackChoices.find((choice) => choice.method === "transfer");

  async function handleCopyAmount() {
    try {
      await navigator.clipboard.writeText(copyableAmount(amountMinor));
      setCopied(true);
      setAnnouncement(t("copiedAmountAnnouncement"));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable: the amount stays visible on screen to type manually.
    }
  }

  function handleSaveQr() {
    const filename = `promptpay-bill-${billNumber ?? "pay"}.png`;
    saveQrPng(qr, filename, (saved) => {
      if (saved) {
        setSaveState("saved");
        setAnnouncement(t("qrSaved"));
        setTimeout(() => setSaveState("idle"), 3000);
      } else {
        setSaveState("failed");
        setAnnouncement(t("qrSaveFailed"));
      }
    });
  }

  return (
    <section
      data-testid="qr-waiting"
      data-expired={expired ? "true" : "false"}
      className="flex flex-col items-center rounded-2xl border border-border bg-card p-5 text-center shadow-sm sm:p-6"
    >
      <div aria-live="polite" className="sr-only">
        {expired ? t("qrExpiredChecking") : announcement}
      </div>

      <span className="flex size-12 items-center justify-center rounded-full bg-gold/15 text-gold-text">
        <QrCode className="size-6" aria-hidden="true" />
      </span>

      <h2 className="mt-3 font-serif text-2xl font-semibold text-foreground">{t("qrTitle")}</h2>
      <p className="mt-1 text-3xl font-semibold text-foreground tabular-nums">{formatted}</p>

      {expired ? (
        <div
          data-testid="qr-expired-checking"
          className="mt-5 w-full rounded-xl border border-border bg-muted/60 p-4 text-sm text-foreground"
        >
          {t("qrExpiredChecking")}
        </div>
      ) : (
        <>
          <div className="mt-5 rounded-2xl border border-border bg-white p-3.5 shadow-xs">
            <svg
              viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`}
              className="size-56 bg-white"
              role="img"
              aria-label={t("qrAriaLabel", { amount: formatted })}
              shapeRendering="crispEdges"
            >
              <path d={qr.path} fill="#0c121a" />
            </svg>
          </div>

          <p className="mt-2.5 text-xs font-semibold tracking-wide text-muted-foreground">{t("qrBadge")}</p>

          <p
            data-testid="qr-countdown"
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-semibold text-foreground tabular-nums"
          >
            <Clock className="size-3.5 text-gold-text" aria-hidden="true" />
            {t("qrCountdown", { time: formatCountdown(remainingMs) })}
          </p>

          <ol className="mt-4 w-full max-w-xs list-decimal space-y-1 pl-5 text-left text-sm text-muted-foreground">
            <li>{t("qrStep1")}</li>
            <li>{t("qrStep2")}</li>
            <li>{t("qrStep3", { amount: formatted })}</li>
          </ol>

          <div className="mt-5 flex w-full flex-wrap justify-center gap-2.5">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 flex-1 sm:flex-initial"
              onClick={handleSaveQr}
              data-testid="qr-save-button"
            >
              {saveState === "saved" ? <Check className="size-4" aria-hidden="true" /> : <Download className="size-4" aria-hidden="true" />}
              {saveState === "saved" ? t("qrSaved") : t("saveQr")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 flex-1 sm:flex-initial"
              onClick={() => void handleCopyAmount()}
              data-testid="qr-copy-amount-button"
            >
              {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
              {copied ? t("copied") : t("copyAmount")}
            </Button>
          </div>

          {saveState === "failed" ? (
            <p className="mt-2 text-xs text-muted-foreground">{t("qrSaveFailed")}</p>
          ) : null}
        </>
      )}

      {onSwitchMethod && (cardChoice || transferChoice) ? (
        <div data-testid="qr-fallback-links" className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
          {cardChoice ? (
            <button
              type="button"
              disabled={switching}
              onClick={() => onSwitchMethod(cardChoice)}
              className="min-h-11 px-1 font-medium text-primary underline-offset-4 hover:underline disabled:opacity-60"
            >
              {switching ? t("switching") : t("payByCardInstead")}
            </button>
          ) : null}
          {transferChoice ? (
            <button
              type="button"
              disabled={switching}
              onClick={() => onSwitchMethod(transferChoice)}
              className="min-h-11 px-1 font-medium text-primary underline-offset-4 hover:underline disabled:opacity-60"
            >
              {switching ? t("switching") : t("payByTransferInstead")}
            </button>
          ) : null}
        </div>
      ) : null}

      {switchError ? (
        <p role="alert" className="mt-2 text-xs text-destructive">{t("switchError")}</p>
      ) : null}

      <p className="mt-4 inline-flex items-center gap-2 text-xs font-medium text-foreground">
        <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-gold" />
        {t("waitingBank")}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{t("qrHoldNote")}</p>
    </section>
  );
}
