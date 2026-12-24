import type { AppHref } from "@/platform/href";
import { api } from "convex/_generated/api";
import { marketingCapabilities } from "convex/shared/marketingAccess";
import { useQuery } from "convex/react";
import { Link2, Megaphone, Plus, TicketPercent, type LucideIcon } from "lucide-react";
import Link from "@/platform/link";
import { adminCouponPath } from "@/components/admin/admin-routes";
import type { StaffAccessView } from "@/components/admin/admin-access";

const SHOWN = 5;
const linkClass = "flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:min-h-11";
const headingClass = "px-2 text-xs font-medium text-sidebar-foreground/70";
const STATUS_WORD: Record<string, string> = { draft: "Draft", paused: "Paused", archived: "Archived", ended: "Ended" };

/** The create actions search offers, and the words that find them. */
const ACTIONS: { label: string; href: AppHref; words: readonly string[] }[] = [
  { label: "New coupon", href: adminCouponPath("new"), words: ["new", "create", "add", "make", "coupon", "code", "discount", "promo", "voucher", "offer"] },
  { label: "New link", href: "/admin/marketing/links?new=1", words: ["new", "create", "add", "make", "link", "url", "qr", "tracking", "short"] },
];

/** Create actions whose words start with every typed word ("new", "new co", "link"). */
export function marketingActionsFor(query: string) {
  const typed = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return [];
  return ACTIONS.filter((action) => typed.every((word) => action.words.some((candidate) => candidate.startsWith(word))));
}

/** Whether this person may make coupons and links (Marketing lead or editor, or an owner). */
export const canDraftMarketing = (access: Pick<StaffAccessView, "capabilities" | "marketingRole">) =>
  access.capabilities.marketing && marketingCapabilities(access.marketingRole).draft;

/** "New coupon" and "New link" for people who can make them, when the search asks for them. */
export function MarketingSearchActions({ text, onOpen }: { text: string; onOpen: () => void }) {
  const actions = marketingActionsFor(text);
  if (!actions.length) return null;
  return (
    <section aria-label="Create" className="grid">
      <h3 className={headingClass}>Create</h3>
      {actions.map((action) => (
        <Link key={action.href} href={action.href} className={linkClass} onClick={onOpen}>
          <Plus aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{action.label}</span>
        </Link>
      ))}
    </section>
  );
}

function Results<T extends { _id: string }>({ label, icon: Icon, rows, href, title, status, onOpen }: {
  label: string;
  icon: LucideIcon;
  rows: readonly T[];
  href: (row: T) => AppHref;
  title: (row: T) => string;
  status: (row: T) => string;
  onOpen: () => void;
}) {
  if (!rows.length) return null;
  return (
    <section aria-label={label} className="grid">
      <h3 className={headingClass}>{label}</h3>
      {rows.slice(0, SHOWN).map((row) => (
        <Link key={row._id} href={href(row)} className={linkClass} onClick={onOpen}>
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{title(row)}</span>
          {STATUS_WORD[status(row)] ? <span className="shrink-0 text-xs text-sidebar-foreground/70">{STATUS_WORD[status(row)]}</span> : null}
        </Link>
      ))}
    </section>
  );
}

/**
 * Coupons by code, links by slug or name and campaigns by name, from Marketing's bounded search
 * (Marketing access only). A coupon opens its page, a link opens Links filtered to it, and a campaign
 * opens its results on the Dashboard.
 */
export function MarketingSearchResults({ text, onOpen }: { text: string; onOpen: () => void }) {
  const result = useQuery(api.marketing.touchpoints.search, { query: text });
  if (result === undefined) return <p role="status" className="px-2 text-xs text-sidebar-foreground/70">Searching marketing…</p>;
  return (
    <>
      <Results label="Coupons" icon={TicketPercent} rows={result.coupons} onOpen={onOpen}
        href={(coupon) => adminCouponPath(coupon._id)} title={(coupon) => coupon.code} status={(coupon) => coupon.status} />
      <Results label="Links" icon={Link2} rows={result.links} onOpen={onOpen}
        href={(link) => `/admin/marketing/links?q=${encodeURIComponent(link.slug)}`} title={(link) => `/${link.slug} · ${link.name}`} status={(link) => link.status} />
      <Results label="Campaigns" icon={Megaphone} rows={result.campaigns} onOpen={onOpen}
        href={(campaign) => `/admin/marketing/dashboard?breakdown=campaign&campaign=${encodeURIComponent(campaign._id)}`} title={(campaign) => campaign.name} status={(campaign) => campaign.status} />
    </>
  );
}
