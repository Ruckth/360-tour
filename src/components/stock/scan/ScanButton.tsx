import { ScanBarcode } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { cameraScanFormats, knownScanFormats } from "./camera-support";

type ScanDialog = ComponentType<{ formats: string[]; onDecode: (code: string) => void; onClose: () => void; onClosed: (event: Event) => void }>;

/**
 * The camera button beside a search or a barcode box. It shows only where the browser can read a barcode itself and
 * the device has a camera; the camera code loads on the first tap.
 */
export function ScanButton({ onCode, onOpenChange, className }: {
  onCode: (code: string) => void;
  /** The camera window opening and closing, for a box that must not react to losing the focus to it. */
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const t = useTranslations("Commerce.stock.scan");
  const [formats, setFormats] = useState(knownScanFormats);
  const [Scanner, setScanner] = useState<ScanDialog | null>(null);
  const [state, setState] = useState<"closed" | "loading" | "open" | "failed">("closed");
  const decoded = useRef<string | null>(null);
  // The box the person was in when they tapped, to go back to if they cancel.
  const from = useRef<Element | null>(null);
  useEffect(() => {
    let live = true;
    void cameraScanFormats().then((found) => { if (live && found.length) setFormats(found); });
    return () => { live = false; };
  }, []);
  if (!formats.length) return null;

  function setOpen(open: boolean) {
    setState(open ? "open" : "closed");
    onOpenChange?.(open);
  }

  function openScanner() {
    decoded.current = null;
    if (Scanner) return setOpen(true);
    if (state === "loading") return;
    setState("loading");
    import("./BarcodeScanDialog").then(
      (module) => {
        setScanner(() => module.default);
        setOpen(true);
      },
      () => setState("failed"),
    );
  }

  return (
    <>
      <Button
        type="button" variant="secondary" size="icon" className={cn("size-11 shrink-0", className)}
        aria-label={t("button")} title={t("button")} aria-haspopup="dialog" aria-busy={state === "loading" || undefined} onClick={openScanner}
        // Before the tap takes the focus.
        onPointerDown={() => { from.current = document.activeElement; }}
      >
        {state === "loading" ? <Spinner label={t("camera.starting")} className="text-current" /> : <ScanBarcode aria-hidden className="size-5" />}
      </Button>
      {state === "failed" ? <p role="alert" className="text-sm text-destructive">{t("camera.failed")}</p> : null}
      {state === "open" && Scanner ? (
        <Scanner
          formats={formats}
          onClose={() => setOpen(false)}
          onClosed={(event) => {
            const code = decoded.current;
            const box = from.current;
            from.current = null;
            if (code === null) {
              if (box instanceof HTMLInputElement && box.isConnected) {
                event.preventDefault();
                box.focus();
              }
              return;
            }
            // What the code opens takes the focus; it must not come back to this button.
            decoded.current = null;
            event.preventDefault();
            onCode(code);
          }}
          onDecode={(code) => {
            decoded.current = code;
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
