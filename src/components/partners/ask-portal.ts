import { api } from "convex/_generated/api";
import type { PortalFilter } from "convex/shared/partnerPortal";
import { firstPage } from "@/shared/convex/first-page";
import type { AskEarly } from "@/shared/convex/kept-queries";

/*
 * What a page of the portal reads, asked together with whether this sign-in is a partner's (PartnerShell): one wait
 * instead of four in a row. The server answers each only to the partner itself; for anybody else it refuses, nothing of
 * it shows, and the shell says why they are not linked. The pages take their arguments from here.
 */

/** The chart reads 7 or 30 days; the server sends twice the longest so each period has one to compare. */
export const EARNINGS_DAYS = 30;
export const CUSTOMERS_PAGE = 25;
export const FIRST_FILTER: PortalFilter = "all";

/** When this browser last opened Home, for "Since your last visit". Only a time is kept. */
const SEEN_KEY = "partnerHomeSeenAt";
export function readSeen(): number | null {
  try {
    const value = Number(localStorage.getItem(SEEN_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}
export function writeSeen(at: number) {
  try {
    localStorage.setItem(SEEN_KEY, String(at));
  } catch {
    // Storage blocked: every visit shows the latest events.
  }
}
export const homeArgs = (seen: number | null) => (seen === null ? {} : { since: seen });

const PAGES: Record<string, (ask: AskEarly) => void> = {
  "/partners": (ask) => {
    ask(api.marketing.portal.home, homeArgs(readSeen()));
    ask(api.marketing.portal.links, {});
  },
  "/partners/earnings": (ask) => ask(api.marketing.portal.series, { days: EARNINGS_DAYS }),
  "/partners/customers": (ask) => {
    ask(api.marketing.portal.customers, firstPage({ filter: FIRST_FILTER }, CUSTOMERS_PAGE));
    ask(api.marketing.portal.terms, {});
  },
  "/partners/settings": (ask) => ask(api.marketing.portal.terms, {}),
  "/partners/payouts": (ask) => ask(api.marketing.statements.portalStatements, {}),
  "/partners/media-kit": (ask) => ask(api.marketing.portal.mediaKit, {}),
};

/** `pathname`: the page the portal opens on. */
export function askPortal(ask: AskEarly, pathname: string) {
  ask(api.auth.partners.status, {});
  ask(api.marketing.partnerProfiles.me, {});
  PAGES[pathname]?.(ask);
}
