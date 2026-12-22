import { useRef } from "react";
import { useConfirm, type ConfirmOptions } from "@/components/admin/ConfirmDialog";

/**
 * A question asked over an open sheet. On a touch screen the tap that answers it also reaches the sheet behind as a
 * tap outside, once the question is gone, and would close it: `keepOpen` ignores a close from that same tap.
 */
export function useSheetConfirm() {
  const confirm = useConfirm();
  const asking = useRef(false);
  return {
    ask: async (options: ConfirmOptions) => {
      asking.current = true;
      try {
        return await confirm(options);
      } finally {
        setTimeout(() => { asking.current = false; }, 0);
      }
    },
    keepOpen: (close: () => void) => () => { if (!asking.current) close(); },
  };
}
