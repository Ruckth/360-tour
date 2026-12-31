import { useCallback, useState } from "react";
import { closeAddressPanel } from "@/platform/address-panel";
import { withSearch, type AppHref } from "@/platform/href";
import { usePagePathname, usePageSearchParams, usePathname, useRouter, useSearchParams } from "@/platform/navigation";

/** What to write into the page's search; null takes a value out. Leave a default out: the address stays short. */
export type AddressPatch = Record<string, string | null | undefined>;

/** A record's id in an address. Anything else there is ignored; the server still decides who may see the record. */
export const recordId = (value: string | null | undefined) => (value && /^[\w-]{1,64}$/.test(value) ? value : null);

function patched(search: string, patch: AddressPatch) {
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries(patch)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  return params;
}

/**
 * The page's own view in its address: which week, tab or filter is shown. Writes replace the entry, so
 * Back never steps through them, and are built on the newest address, so two quick ones don't undo
 * each other. Ids, dates and picks from a list only: never a name, phone, email or typed note.
 */
export function useAddress() {
  const router = useRouter();
  const pathname = usePagePathname();
  const params = usePageSearchParams();
  const href = useCallback((patch: AddressPatch) => withSearch(pathname as AppHref, patched(router.latestLocation().search, patch)), [router, pathname]);
  // The page's own state, which no unsaved work depends on: a caller that would lose typed work asks first.
  const options = { scroll: false, ignoreBlocker: true, onlyWhileOn: pathname };
  const write = useCallback((patch: AddressPatch) => {
    // An address that already says this is left alone.
    const now = router.latestLocation().search;
    if (patched(now, patch).toString() !== new URLSearchParams(now).toString()) router.replace(href(patch), { scroll: false, ignoreBlocker: true, onlyWhileOn: pathname });
  }, [router, pathname, href]);
  return {
    params,
    /** For a link drawn on the page: the shown address with the patch. Safe while rendering, unlike `href`. */
    linkTo: (patch: AddressPatch) => withSearch(pathname as AppHref, patched(params.toString(), patch)),
    write,
    /** Opens a record: one more entry, or the same one when a record is open already. */
    open(name: string, id: string, also: AddressPatch = {}) {
      const there = new URLSearchParams(router.latestLocation().search).get(name);
      const next = href({ ...also, [name]: id });
      if (there) router.replace(next, options);
      else router.push(next, options);
    },
    /** For ×, Escape and Back alike (see `address-panel.ts`). */
    close(name: string, also: AddressPatch = {}) {
      if (!new URLSearchParams(router.latestLocation().search).has(name)) return;
      closeAddressPanel(router, href({ ...also, [name]: null }), { ignoreBlocker: true, onlyWhileOn: pathname });
    },
  };
}

/**
 * The record a page has open, kept in its address (`?booking=`), so a refresh, a second tab and a pasted
 * link open it again. It is open at once on `open`, and follows the address on Back, Forward and links.
 * `byLink`: the address brought it, not a press on this page, so the page may have to go to it.
 */
export function useRecordInAddress(name: string) {
  const address = useAddress();
  const search = useSearchParams();
  const here = usePathname().replace(/(.)\/+$/, "$1") === usePagePathname();
  const inAddress = recordId(search.get(name));
  const [state, setState] = useState(() => ({ seen: inAddress, id: inAddress, byLink: true }));
  // While another page loads, the address is already that page's.
  if (here && state.seen !== inAddress) setState(state.id === inAddress ? { ...state, seen: inAddress } : { seen: inAddress, id: inAddress, byLink: true });
  return {
    id: state.id,
    byLink: state.byLink,
    href: (id: string) => address.linkTo({ [name]: id }),
    open(id: string, also?: AddressPatch) {
      setState((now) => ({ ...now, id, byLink: false }));
      address.open(name, id, also);
    },
    close(also?: AddressPatch) {
      setState((now) => ({ ...now, id: null, byLink: false }));
      address.close(name, also);
    },
  };
}

/**
 * One choice of a page's view (a tab, a filter, a week), kept in its address and left out while it is the
 * default. It follows the address on Back and links. `valid` refuses what a typed address may say.
 */
export function useViewInAddress<Value extends string>(name: string, fallback: Value, valid: (value: string) => boolean) {
  const { params, write } = useAddress();
  const read = params.get(name);
  const inAddress = read !== null && valid(read) ? (read as Value) : fallback;
  const [state, setState] = useState(() => ({ seen: inAddress, value: inAddress, sent: [] as Value[] }));
  if (state.seen !== inAddress) {
    // The address may still be catching up with typing: a value this page sent never replaces a newer one.
    const at = state.sent.indexOf(inAddress);
    setState(at < 0 ? { seen: inAddress, value: inAddress, sent: [] } : { ...state, seen: inAddress, sent: state.sent.slice(at + 1) });
  }
  const set = useCallback((value: Value) => {
    setState((now) => ({ ...now, value, sent: [...now.sent, value] }));
    write({ [name]: value === fallback ? null : value });
  }, [name, fallback, write]);
  return [state.value, set] as const;
}
