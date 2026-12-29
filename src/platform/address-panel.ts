import type { Href } from "./href";
import { goBack, openedOver } from "./panel-history";

type Replace = { replace: (href: Href, options?: { scroll?: boolean; ignoreBlocker?: boolean; onlyWhileOn?: string }) => void };

/** The path and search of an app address, whatever the order or spelling of its params. */
function plain(href: string) {
  const url = new URL(href, window.location.href);
  url.searchParams.sort();
  return `${url.pathname.replace(/(.)\/+$/, "$1")}?${url.searchParams}`;
}

/**
 * Closes a panel that stands in the address (`?booking=`, `?compare=`), or drops a one-time flag that opened one
 * (`?new=1`): `href` is the page's address without it. Opened by a link or a push on this same page, the entry
 * below already has that address, so this goes back to it; a replace would leave the page in history twice, and
 * the next Back would do nothing. Opened from elsewhere, it is a replace. Pages never keep track themselves.
 */
export function closeAddressPanel(router: Replace, href: Href, options: { ignoreBlocker?: boolean; onlyWhileOn?: string } = {}) {
  const here = plain(window.location.href);
  // Pressed again before the page has drawn that it closed.
  if (here === plain(href)) return;
  const over = openedOver();
  const onPage = !options.onlyWhileOn || plain(options.onlyWhileOn).split("?")[0] === here.split("?")[0];
  if (over !== undefined && onPage && plain(over) === plain(href)) goBack({ unasked: options.ignoreBlocker });
  else router.replace(href, { scroll: false, ...options });
}
