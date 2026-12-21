import { v, type Infer } from 'convex/values';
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
};

export const CUSTOMER_SECTIONS = [
  'directory', 'contact', 'edit', 'merge', 'stays', 'due', 'money', 'adjustCredit', 'finance',
  'consent', 'chats', 'tagsView', 'tagsEdit', 'tagsManage', 'quickView',
  // Checkout's quick view (Customers redesign PR 6): its own sections, so opening it to branch staff
  // never widens the Customers pages' stays, due or contact for them.
  'quickContact', 'quickStays', 'quickDue', 'quickBalances',
] as const;
export type CustomerSection = (typeof CUSTOMER_SECTIONS)[number];

export const customerLensValidator = v.object({
  directory: v.boolean(), contact: v.boolean(), edit: v.boolean(), merge: v.boolean(), stays: v.boolean(),
  due: v.boolean(), money: v.boolean(), adjustCredit: v.boolean(), finance: v.boolean(), consent: v.boolean(),
  chats: v.boolean(), tagsView: v.boolean(), tagsEdit: v.boolean(), tagsManage: v.boolean(), quickView: v.boolean(),
  quickContact: v.boolean(), quickStays: v.boolean(), quickDue: v.boolean(), quickBalances: v.boolean(),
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
 * - quickContact: full phone and email, as Checkout search (browseCustomers) gives every role but cashiers;
 * - quickStays: current and upcoming stays and visits, no money (Add booking already lists them);
 * - quickDue: open bills at the viewer's branches with what is due, priced live;
 * - quickBalances: credit usable at the viewer's branches and package sessions left.
 */
export function customerLens(viewer: CustomerViewer): CustomerLens {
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
    quickContact: desk && viewer.role !== 'cashier',
    quickStays: desk,
    quickDue: desk,
    quickBalances: desk,
  };
}
