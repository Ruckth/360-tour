import { v, type Infer } from 'convex/values';
import type { CustomerPermission } from './customerPermissions';
import type { StaffRole, staffCapabilities } from './staffTypes';

/**
 * Which parts of a customer a viewer may see: one pure rule for every customer endpoint and screen.
 * The server builds the viewer from its staff access plus whether the person has service finance
 * access (a Marketing grant); the browser reads the same flags through pos.customers.customerLens.
 */
export type CustomerViewer = {
  role: StaffRole;
  companyScope: boolean;
  capabilities: Pick<ReturnType<typeof staffCapabilities>, 'checkout' | 'customers' | 'approve' | 'chats'>;
  /** Service finance access (marketing `serviceFinance`): owners and Finance grants. */
  finance: boolean;
  /** False for someone who works only at another branch: customers belong to the resort, so no phone or email. */
  atResort?: boolean;
  /** Only for someone with their own list: the switches that are on for them, and whether the visit page is on. */
  own?: { permissions: readonly CustomerPermission[]; visitOn: boolean };
};

export const CUSTOMER_SECTIONS = [
  'directory', 'contact', 'edit', 'merge', 'stays', 'due', 'money', 'adjustCredit', 'finance',
  'consent', 'chats', 'tagsView', 'tagsEdit', 'tagsManage', 'quickView',
  // Company-wide work about one customer: To chase, linking stays, the guest's own account and data requests.
  'queues',
  // What the guest told the resort in their own account: pillow, occasion, dietary needs.
  'wishes',
  // Checkout's quick view (Customers redesign PR 6): its own sections, so opening it to branch staff
  // never widens the Customers pages' stays, due or contact for them.
  'quickContact', 'quickStays', 'quickDue', 'quickBalances',
] as const;
export type CustomerSection = (typeof CUSTOMER_SECTIONS)[number];

export const customerLensValidator = v.object({
  directory: v.boolean(), contact: v.boolean(), edit: v.boolean(), merge: v.boolean(), stays: v.boolean(),
  due: v.boolean(), money: v.boolean(), adjustCredit: v.boolean(), finance: v.boolean(), consent: v.boolean(),
  chats: v.boolean(), tagsView: v.boolean(), tagsEdit: v.boolean(), tagsManage: v.boolean(), quickView: v.boolean(),
  quickContact: v.boolean(), quickStays: v.boolean(), quickDue: v.boolean(), quickBalances: v.boolean(), queues: v.boolean(), wishes: v.boolean(),
});
export type CustomerLens = Infer<typeof customerLensValidator>;

/**
 * Today's rules, gathered in one place:
 * - Customers is company-wide data until customers carry a branch, so the Customers pages and every
 *   section on them need company scope (owners today) and the customers capability.
 * - Stays follow the same rule (canSeeCustomerStays before the lens).
 * - Adjusting credit also needs `approve` (a manager's decision).
 * - VIP, the value score and margin also need service finance access (canSeeFinance before the lens).
 * - Chats also need the chats capability; merge and tag management stay with owners and managers.
 * Front desk (D1, D2: anyone at a till, branch staff included) gets Checkout's quick view and nothing
 * of the Customers pages: tags to see and to add or remove from the shared list (never to create or
 * shape it), and the quick view's own sections. Those are separate flags, so `stays`, `due` and
 * `contact` (and every reader that asks them) stay exactly as they were for branch staff:
 * - quickContact: full phone and email, as Checkout search (browseCustomers) gives every role but cashiers, at the resort;
 * - quickStays: current and upcoming stays and visits, no money (Add booking already lists them);
 * - quickDue: open bills at the viewer's branches with what is due, priced live;
 * - quickBalances: credit usable at the viewer's branches and package sessions left.
 */
export function customerLens(viewer: CustomerViewer): CustomerLens {
  const today = deskLens(viewer);
  if (!viewer.own) return today;
  const own = listLens(viewer.own.permissions);
  // `book` is about the resort's guests: at another branch it opens nobody's phone, email or details to change.
  const listed = viewer.atResort === false ? { ...own, contact: false, edit: false, consent: false, quickContact: false } : own;
  if (viewer.own.visitOn) return listed;
  // The page is off: what the list opened goes, what it closed stays closed.
  return Object.fromEntries(CUSTOMER_SECTIONS.map(section => [section, today[section] && listed[section]])) as CustomerLens;
}

/**
 * Someone with their own list (shared/customerPermissions): the list decides, never the role. Which
 * customers it is about is a separate rule (pos/private/customerScope). Merging, adjusting credit,
 * chats, value scores, the queues and the shared tag list are company-wide work and stay outside every list.
 */
function listLens(permissions: readonly CustomerPermission[]): CustomerLens {
  const any = permissions.length > 0, book = permissions.includes('book'), money = permissions.includes('money');
  return {
    directory: any, contact: book, edit: book, merge: false, stays: any, due: money, money, adjustCredit: false, finance: false,
    consent: book, chats: false, tagsView: any, tagsEdit: book, tagsManage: false,
    quickView: money, quickContact: money && book, quickStays: money, quickDue: money, quickBalances: money,
    queues: false, wishes: book || permissions.includes('care'),
  };
}

function deskLens(viewer: CustomerViewer): CustomerLens {
  // Who works with customers company-wide. A "manager with branches" rule changes this line only.
  const wide = viewer.companyScope && viewer.capabilities.customers;
  const manages = wide && (viewer.role === 'owner' || viewer.role === 'manager');
  // Who works a till: every desk role. Customers carry no branch, so this is the access Checkout search gives.
  const desk = viewer.capabilities.checkout;
  return {
    directory: wide,
    contact: wide,
    edit: wide,
    merge: wide && viewer.role === 'owner',
    stays: wide,
    due: wide,
    money: wide,
    adjustCredit: wide && viewer.capabilities.approve,
    finance: wide && viewer.finance,
    consent: wide,
    chats: wide && viewer.capabilities.chats,
    tagsView: wide || desk,
    tagsEdit: wide || desk,
    tagsManage: manages,
    quickView: desk,
    quickContact: desk && viewer.role !== 'cashier' && viewer.atResort !== false,
    quickStays: desk,
    quickDue: desk,
    quickBalances: desk,
    queues: wide,
    wishes: wide,
  };
}
