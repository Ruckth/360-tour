import { withSearch, type AppHref } from "@/platform/href";
import { closeAddressPanel } from "@/platform/address-panel";
import { usePagePathname, usePageSearchParams, useRouter } from "@/platform/navigation";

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
  return {
    param,
    open(value: string) {
      router.push(href(value), { scroll: false });
    },
    close() {
      closeAddressPanel(router, href(null));
    },
  };
}
