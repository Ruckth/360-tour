import { Check } from "lucide-react";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { buildQrMatrix } from "@/lib/qr-matrix";

/** The QR for `url`, or null when it can't be encoded (too long for a QR code). */
function encode(url: string) {
  try {
    return buildQrMatrix(url);
  } catch {
    return null;
  }
}

/**
 * Receipt on phone: the card the paper turns into on the customer display's Paid screen, with the QR
 * for the guest's receipt link. `url` is null until the link arrives, when the server won't make one
 * (`failed`), and after a reload once the guest has already opened it (the secret is never kept). A link
 * that can't be encoded says it failed too, rather than taking the screen down.
 */
export function ReceiptQrCard({ url, opened, failed: refused }: { url: string | null; opened: boolean; failed: boolean }) {
  const t = useTranslations("Display");
  const qr = useMemo(() => (url ? encode(url) : null), [url]);
  const failed = refused || (url !== null && qr === null);
  return (
    <div data-testid="display-receipt-qr" className="w-[min(88%,26rem)] rounded-3xl border border-border bg-white px-8 pb-7 pt-8 text-center text-neutral-900 shadow-xl shadow-navy/15">
      <div className="mx-auto grid aspect-square w-[min(100%,16rem)] place-items-center">
        {qr ? (
          <svg viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`} className="size-full" role="img" aria-label={t("receiptQrLabel")} shapeRendering="crispEdges">
            <path d={qr.path} fill="#000" />
          </svg>
        ) : opened ? (
          <Check aria-hidden className="size-24 text-emerald-600" strokeWidth={2.5} />
        ) : (
          // Waiting for the link: a quiet square, no looping shimmer.
          <span aria-hidden className="size-full rounded-2xl bg-neutral-100" />
        )}
      </div>
      <p className="mt-5 text-2xl font-semibold tracking-tight">{t("scanToKeep")}</p>
      <p role={failed ? "status" : undefined} className="mt-1.5 text-lg text-neutral-600">{t(failed ? "receiptQrFailed" : "scanHint")}</p>
      {opened ? (
        <p role="status" className="display-line-in mt-4 flex items-center justify-center gap-2 text-xl font-semibold text-emerald-700">
          <Check aria-hidden className="size-6 shrink-0" strokeWidth={3} />
          {t("openedOnPhone")}
        </p>
      ) : null}
    </div>
  );
}
