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
  capabilities: Pick<ReturnType<typeof staffCapabilities>, 'customers' | 'approve' | 'chats'>;
  /** Service finance access (marketing `serviceFinance`): owners and Finance grants. */
  finance: boolean;
};

export const CUSTOMER_SECTIONS = [
  'directory', 'contact', 'edit', 'merge', 'stays', 'due', 'money', 'adjustCredit', 'finance',
  'consent', 'chats', 'tagsView', 'tagsEdit', 'tagsManage', 'quickView',
] as const;
export type CustomerSection = (typeof CUSTOMER_SECTIONS)[number];

export const customerLensValidator = v.object({
  directory: v.boolean(), contact: v.boolean(), edit: v.boolean(), merge: v.boolean(), stays: v.boolean(),
  due: v.boolean(), money: v.boolean(), adjustCredit: v.boolean(), finance: v.boolean(), consent: v.boolean(),
  chats: v.boolean(), tagsView: v.boolean(), tagsEdit: v.boolean(), tagsManage: v.boolean(), quickView: v.boolean(),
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
 * Branch staff see no section yet: their Checkout quick view and tag edits come later.
 */
export function customerLens(viewer: CustomerViewer): CustomerLens {
  // Who works with customers company-wide. A "manager with branches" rule changes this line only.
  const wide = viewer.companyScope && viewer.capabilities.customers;
  const manages = wide && (viewer.role === 'owner' || viewer.role === 'manager');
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
    tagsView: wide,
    tagsEdit: wide,
    tagsManage: manages,
    quickView: wide,
  };
}
