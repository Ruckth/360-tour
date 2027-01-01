import type { AppHref } from "@/platform/href";
import { withSearch } from "@/platform/href";
import { usePathname, useRouter, useSearchParams } from "@/platform/navigation";
import { useEffect, useState } from "react";

/**
 * `?new=1` (admin search's "New …"): opens the form once the page is ready for it, then drops the
 * parameter, so Back or a reload doesn't open it again. `open` may only set the caller's own state.
 */
export function useOpenNewFromLink(ready: boolean, open: () => void) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const asked = params.get("new") === "1";
  const [opened, setOpened] = useState(false);
  if (asked && ready && !opened) {
    setOpened(true);
    open();
  } else if (!asked && opened) {
    setOpened(false);
  }
  useEffect(() => {
    if (!asked || !opened) return;
    const rest = new URLSearchParams(params.toString());
    rest.delete("new");
    // Read by the new form as it opens, and only then.
    for (const read of ["at", "service", "minutes", "people", "chat", "customer"]) rest.delete(read);
    // Only the parameter goes; the form that just opened has nothing to lose yet.
    router.replace(withSearch(pathname as AppHref, rest), { scroll: false, ignoreBlocker: true, onlyWhileOn: pathname as AppHref });
  }, [asked, opened, params, pathname, router]);
}
