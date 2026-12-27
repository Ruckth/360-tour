import { ScanQrCode } from "lucide-react";
import { useTranslations } from "use-intl";
import { useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { ScanWords } from "./CouponScanDialog";

type ScanDialog = ComponentType<{ words?: ScanWords; onDecode: (text: string) => void; onClose: () => void; onRestoreFocus: () => void }>;

const neverChanges = () => () => {};
/**
 * Offered where the browser has a camera API. Browsers leave that API out of plain-http pages, so
 * there it is offered too, and the dialog explains that the camera needs https.
 */
const cameraScanOffered = () => Boolean(navigator.mediaDevices?.getUserMedia) || window.isSecureContext === false;
const notOnServer = () => false;

type ScanButtonProps = {
  words?: ScanWords;
  className?: string;
  disabled: boolean;
  onScan: (text: string) => void;
  onLoadFailed: (message: string) => void;
  onRestoreFieldFocus: () => void;
};

/** Scan: opens the camera for a coupon or gift voucher QR code (CouponScanDialog, loaded on the first tap). */
export function ScanCodeButton(props: ScanButtonProps) {
  const offered = useSyncExternalStore(neverChanges, cameraScanOffered, notOnServer);
  return offered ? <ScanCode {...props} /> : null;
}

function ScanCode({ words, className, disabled, onScan, onLoadFailed, onRestoreFieldFocus }: ScanButtonProps) {
  const t = useTranslations("Commerce.couponScan");
  const trigger = useRef<HTMLButtonElement>(null);
  const decoded = useRef(false);
  const [Scanner, setScanner] = useState<ScanDialog | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);

  const openScanner = () => {
    decoded.current = false;
    if (Scanner) return setOpen(true);
    if (loading) return;
    setLoading(true);
    import("./CouponScanDialog").then(
      (module) => {
        setScanner(() => module.default);
        setOpen(true);
      },
      () => onLoadFailed(t("loadFailed")),
    ).finally(() => setLoading(false));
  };

  return (
    <>
      <Button ref={trigger} type="button" variant="outline" className={cn("h-10 shrink-0 px-3", className)} disabled={disabled} aria-busy={loading || undefined} onClick={openScanner} aria-label={words?.title ?? t("scanLabel")} aria-haspopup="dialog">
        {loading ? <Spinner label={t("starting")} className="text-current" /> : <ScanQrCode aria-hidden className="size-4" />}
        <span className="hidden @sm:inline">{t("scan")}</span>
      </Button>
      {open && Scanner ? (
        <Scanner
          words={words}
          onClose={() => setOpen(false)}
          onRestoreFocus={() => {
            if (decoded.current) onRestoreFieldFocus();
            else trigger.current?.focus();
          }}
          onDecode={(text) => {
            decoded.current = true;
            setOpen(false);
            onScan(text);
          }}
        />
      ) : null}
    </>
  );
}
