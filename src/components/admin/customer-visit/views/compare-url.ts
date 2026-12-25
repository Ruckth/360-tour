import { useEffect } from "react";
import { withSearch, type AppHref } from "@/platform/href";
import { usePagePathname, usePageSearchParams, useRouter } from "@/platform/navigation";

// Opened here with a push, so closing goes back over that entry. Opened from a link or a refresh, there is
// nothing to go back to.
let pushed: string | null = null;

/** `?compare=` says whether Compare is open, so Back closes it. */
export function useCompareUrl() {
  const router = useRouter();
  const pathname = usePagePathname();
  const search = usePageSearchParams();
  const param = search.get("compare");
  const href = (value: string | null) => {
    const next = new URLSearchParams(search.toString());
    if (value) next.set("compare", value); else next.delete("compare");
    return withSearch(pathname as AppHref, next.toString());
  };
  useEffect(() => { if (!param) pushed = null; }, [param]);
  return {
    param,
    open(value: string) {
      pushed = value;
      router.push(href(value), { scroll: false });
    },
    close() {
      if (pushed !== null && pushed === param) {
        pushed = null;
        window.history.back();
      } else router.replace(href(null), { scroll: false });
    },
  };
}
