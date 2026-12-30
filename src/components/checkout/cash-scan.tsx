import { useState } from "react";
import { setValue } from "@/components/stock/scan/scan-field";
import { useScanTarget } from "@/components/stock/scan/use-scan-target";
import { payCopy } from "./pay-desk-copy";

/**
 * Money boxes take no barcodes. The scan reader Stock uses puts back what was in the box, and `note` says so until
 * the next change by hand (`clear`). Render `note` beside the box. `off`: another box here has it.
 * Six or seven digits can also be a large amount typed on a keypad with a 000 key: that goes back in.
 */
export function useScanIgnored(off = false) {
  const [scanned, setScanned] = useState(false);
  const { marker } = useScanTarget({ onScan: off ? undefined : (code, { from, steady }) => {
    if (!steady && /^\d{6,7}$/.test(code) && from instanceof HTMLInputElement && from.inputMode === "decimal") setValue(from, code);
    else setScanned(true);
  } });
  return {
    clear: () => setScanned(false),
    note: <>{marker}<p role="status" className="text-sm text-amber-800 empty:hidden dark:text-amber-300">{scanned && !off ? payCopy.t("pay.scanIgnored") : null}</p></>,
  };
}
