import type { CustomerPermission } from "convex/shared/customerPermissions";

/* Apart from the rule itself: every staff page loads that, and only the customer pages say these words. */

/** The words in Settings, in the order of the table there. */
export const CUSTOMER_PERMISSION_GROUPS: readonly { label: string; permissions: readonly { key: CustomerPermission; label: string }[] }[] = [
  { label: 'Care', permissions: [
    { key: 'care', label: 'Read care notes' },
    { key: 'treat', label: 'Use the body map and start treatments' },
    { key: 'note', label: 'Write notes' },
  ] },
  { label: 'Health', permissions: [
    { key: 'healthSee', label: 'See health results' },
    { key: 'healthAdd', label: 'Add health results' },
  ] },
  { label: 'Files', permissions: [
    { key: 'photoSee', label: 'See photos' },
    { key: 'photoAdd', label: 'Take photos' },
    { key: 'forms', label: 'Open and sign forms' },
    { key: 'ids', label: 'See and add guest registration' },
    { key: 'del', label: 'Delete files' },
  ] },
  { label: 'Front desk', permissions: [
    { key: 'book', label: 'Add bookings and check in' },
    { key: 'money', label: 'See money, take payments, send receipts' },
    { key: 'refund', label: 'Refund, fix and cancel receipts' },
    { key: 'openAll', label: 'Open any customer' },
  ] },
  { label: 'Setup', permissions: [{ key: 'setup', label: 'Change these settings' }] },
];
/** One permission in those words. */
export const permissionLabel = (key: string) => CUSTOMER_PERMISSION_GROUPS.flatMap((group) => group.permissions).find((item) => item.key === key)?.label ?? key;
