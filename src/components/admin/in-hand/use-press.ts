import { useRef, useState } from "react";
import { errorText } from "@/shared/format/errors";

/**
 * The bar's one save: a second press while it is on its way does nothing, and what went wrong is said in the bar.
 * Once it is saved the bar closes, so it stays busy until then.
 */
export function usePress() {
  const busy = useRef(false), [saving, setSaving] = useState(false), [error, setError] = useState("");
  return {
    saving, error, setError,
    press: async (failed: string, save: () => Promise<void>) => {
      if (busy.current) return;
      busy.current = true;
      setSaving(true);
      setError("");
      try {
        await save();
      } catch (failure) {
        busy.current = false;
        setSaving(false);
        setError(errorText(failure, failed));
      }
    },
  };
}
