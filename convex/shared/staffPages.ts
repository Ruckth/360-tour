/**
 * The staff pages: each one's address, menu label, the right it takes and the word Ask AI picks it with.
 * The menu, the page guard, Ask AI and the guides all read this list. The menu's order, icons and search words
 * are in src/components/admin/admin-routes.ts.
 */

/** `ownerSettings`: a Settings tab whose saves need the owner. */
export type StaffPageRight =
  | 'operations' | 'stock' | 'stockCosts' | 'checkout' | 'customers' | 'chats' | 'bookings' | 'stayAddOns' | 'marketing' | 'marketingSpend' | 'owner' | 'ownerSettings' | 'staffPay';

type Row = {
  href: string; label: string; right: StaffPageRight; ai?: string;
  /** Legacy resort records: the menu also asks for work at the resort's own branch. */
  resortDesk?: true;
  /** Another address that opens and closes with this page. */
  under?: string;
};

const PAGES = [
  { href: '/admin/today', label: 'Today', right: 'operations', ai: 'today' },
  { href: '/admin/chats', label: 'Chats', right: 'chats', ai: 'chats', resortDesk: true },
  { href: '/admin/hotel', label: 'Bookings', right: 'bookings', ai: 'hotel', resortDesk: true },
  { href: '/admin/hotel/stay-addons', label: 'Stay add-ons', right: 'stayAddOns', ai: 'stay-addons', resortDesk: true },
  { href: '/admin/staff/calendar', label: 'Calendar', right: 'operations', ai: 'calendar' },
  { href: '/admin/staff/roster', label: 'Roster', right: 'operations', ai: 'roster' },
  // Therapist profiles (who performs services); staff logins and access live in Settings → Team.
  { href: '/admin/staff/staff', label: 'Therapists', right: 'operations', ai: 'therapists' },
  { href: '/admin/staff/services', label: 'Services', right: 'operations', ai: 'services' },
  // Spa add-ons such as Hot stones; never "Extras" on screen.
  { href: '/admin/staff/addons', label: 'Add-ons', right: 'operations', ai: 'spa-addons' },
  // Gift vouchers now; session packages come here too.
  { href: '/admin/staff/packages', label: 'Packages & vouchers', right: 'operations', ai: 'vouchers' },
  // Owner only, while staff pay is switched on. Staff profiles go with it.
  { href: '/admin/staff/pay', label: 'Pay', right: 'staffPay', ai: 'pay', under: '/admin/staff/profile' },
  // Receipts belong to checkout.
  { href: '/admin/checkout', label: 'Checkout', right: 'checkout', ai: 'checkout', under: '/admin/receipt' },
  { href: '/admin/transfers', label: 'Guest transfers', right: 'checkout', ai: 'guest-transfers' },
  // Reached from the till's ⋯ menu and from Today, not from the menu. One drawer, at the resort.
  { href: '/admin/cash-count', label: 'End-of-day count', right: 'checkout', resortDesk: true },
  { href: '/admin/customers', label: 'Customers', right: 'customers', ai: 'customers' },
  { href: '/admin/stock/balances', label: 'Balances', right: 'stock', ai: 'balances' },
  { href: '/admin/stock/counts', label: 'Counts', right: 'stock', ai: 'counts' },
  { href: '/admin/stock/activity', label: 'Activity', right: 'stock', ai: 'activity' },
  { href: '/admin/stock/valuation', label: 'Valuation', right: 'stockCosts', ai: 'valuation' },
  { href: '/admin/stock/products', label: 'Products', right: 'stock', ai: 'products' },
  { href: '/admin/stock/purchasing', label: 'Purchasing', right: 'stock', ai: 'purchasing' },
  { href: '/admin/stock/expansion', label: 'Transfers & Lots', right: 'stock', ai: 'stock-lots' },
  { href: '/admin/questions', label: 'Business facts', right: 'operations', ai: 'facts' },
  { href: '/admin/properties', label: 'Properties', right: 'operations', ai: 'villas' },
  // Leads are people without a visit to link them to: they open and close with Chats.
  { href: '/admin/leads', label: 'Leads', right: 'chats', ai: 'leads', resortDesk: true },
  { href: '/admin/marketing/dashboard', label: 'Dashboard', right: 'marketing', ai: 'marketing' },
  { href: '/admin/marketing/profitability', label: 'Profitability', right: 'marketingSpend', ai: 'profit' },
  { href: '/admin/marketing/campaigns', label: 'Campaigns', right: 'marketing', ai: 'campaigns' },
  { href: '/admin/marketing/links', label: 'Links & QR', right: 'marketing', ai: 'links' },
  { href: '/admin/marketing/coupons', label: 'Coupons', right: 'marketing', ai: 'coupons' },
  { href: '/admin/marketing/affiliates', label: 'Affiliates', right: 'marketing', ai: 'affiliates' },
  // Reached from inside Marketing, not from the menu.
  { href: '/admin/marketing/access', label: 'Access', right: 'marketing' },
  // Ask AI runs owner-only tasks (convex/concierge/staffTasks). It has no word of its own: people are there.
  { href: '/admin/ask-ai', label: 'Ask AI', right: 'owner' },
  { href: '/admin/settings', label: 'Business', right: 'operations', ai: 'business' },
  { href: '/admin/settings?tab=bookingRules', label: 'Booking rules', right: 'operations', ai: 'booking-rules' },
  { href: '/admin/settings?tab=checkoutRules', label: 'Checkout rules', right: 'operations', ai: 'checkout-rules' },
  { href: '/admin/settings?tab=guestPayments', label: 'Guest payments', right: 'ownerSettings', ai: 'guest-payments' },
  { href: '/admin/settings?tab=website', label: 'Website', right: 'ownerSettings', ai: 'website' },
  { href: '/admin/settings?tab=ai', label: 'AI assistant', right: 'operations', ai: 'ai' },
  { href: '/admin/settings?tab=notifications', label: 'Notifications', right: 'operations', ai: 'notifications' },
  { href: '/admin/settings?tab=channels', label: 'Channels', right: 'operations', ai: 'channels' },
  { href: '/admin/settings?tab=team', label: 'Team', right: 'ownerSettings', ai: 'team' },
  { href: '/admin/settings?tab=branches', label: 'Branches', right: 'ownerSettings', ai: 'branches' },
] as const satisfies readonly Row[];

export type StaffPageHref = (typeof PAGES)[number]['href'];
export type StaffPage = Row;
export const STAFF_PAGES: readonly StaffPage[] = PAGES;

export const staffPageLabel = (href: StaffPageHref): string => PAGES.find(page => page.href === href)!.label;

/** The page an address belongs to: itself, the listed page it is nested under, else its section's first. */
export function staffPageAt(href: string): StaffPage | undefined {
  const exact = STAFF_PAGES.find(page => page.href === href);
  if (exact) return exact;
  const path = href.split('?')[0];
  if (!path.startsWith('/admin/')) return undefined;
  const nested = STAFF_PAGES.flatMap(page => [page.href, page.under ?? []].flat().map(root => ({ page, root })))
    .filter(({ root }) => path === root || path.startsWith(`${root}/`))
    .sort((a, b) => b.root.length - a.root.length)[0]?.page;
  const section = path.split('/')[2];
  return nested ?? STAFF_PAGES.find(page => page.href.split(/[/?]/)[2] === section);
}

/** What a person has, as far as the caller knows it. Anything left out counts as not held. */
export type PageViewer = {
  can: Partial<Record<'operations' | 'checkout' | 'customers' | 'chats' | 'bookings' | 'manageTeam' | 'marketing' | 'marketingSpend' | 'stock' | 'stockCosts' | 'staffPay', boolean>>;
  /** Customers are company-wide data until they carry a branch. */
  companyScope: boolean;
  /** Their own list opens customer pages: the list and the pages behind it, never the shared tag list. */
  customerPages?: boolean;
  /** `false` closes the resort desk pages. Left out, the page itself answers (the page guard). */
  resortDesk?: boolean;
};

/** Whether this person opens a page. `path` is the address asked for, when it is one nested under the page. */
export function opensStaffPage(page: StaffPage, { can, companyScope, customerPages, resortDesk }: PageViewer, path: string = page.href): boolean {
  if (page.resortDesk && resortDesk === false) return false;
  switch (page.right) {
    // Only people who hold a stock role read stock, whatever their desk role; the owner always does.
    case 'stock': return can.manageTeam === true || can.stock === true;
    case 'stockCosts': return can.manageTeam === true || can.stockCosts === true;
    // The catalogue is the resort's set-up; the page sits inside the hotel desk.
    case 'stayAddOns': return can.operations === true && can.bookings === true;
    case 'customers': return (can.customers === true && companyScope) || (customerPages === true && !/^\/admin\/customers\/tags(\/|$)/.test(path));
    case 'owner': return can.manageTeam === true;
    case 'ownerSettings': return can.operations === true && can.manageTeam === true;
    default: return can[page.right] === true;
  }
}
