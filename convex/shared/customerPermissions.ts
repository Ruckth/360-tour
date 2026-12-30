import { v, type Infer } from 'convex/values';

type Role = 'owner' | 'manager' | 'cashier' | null;

/**
 * What one person may do on the customer visit page: a list of switches per person, never a role.
 * Pure, so Settings, the page and the server read the same rule.
 *
 * `staffGrants.customerAccess` holds the list, with the person's desk switches (readAccess). Absent and empty differ: absent = today's rules (nothing
 * new opens, nothing old closes), empty = nothing. The owner always has every switch.
 */
export const CUSTOMER_PERMISSIONS = [
  'care', 'treat', 'note', 'healthSee', 'healthAdd', 'photoSee', 'photoAdd', 'forms', 'ids', 'del', 'book', 'money', 'refund', 'setup', 'openAll',
] as const;
export type CustomerPermission = (typeof CUSTOMER_PERMISSIONS)[number];
export const customerPermission = v.union(...CUSTOMER_PERMISSIONS.map(key => v.literal(key)));
/** A stored or sent list. Clean it with cleanCustomerAccess before saving. */
export const customerAccessList = v.array(customerPermission);

/**
 * The desk switches of one person, stored in the same list and set in Team. Only what differs from the role is
 * stored, so everyone keeps what their role opens until an owner switches it: managers have `bookings` and
 * `approve`, cashiers have neither. `today` marks a list that holds desk switches only: on customers their
 * role's own rules still count, as without a list. Read and write them with readAccess and storeAccess.
 */
const DESK_MARKS = ['today', 'noTill', 'bookings', 'noBookings', 'approve', 'noApprove'] as const;
type DeskMark = (typeof DESK_MARKS)[number];
export const storedAccessList = v.array(v.union(...[...CUSTOMER_PERMISSIONS, ...DESK_MARKS].map(key => v.literal(key))));
export type StoredAccess = readonly (CustomerPermission | DeskMark)[];

/** `noTill`: own work only. `bookings`: stays, check-in and the guest register. `approve`: refunds and discounts, their own and what others ask for. */
export const deskSwitches = v.object({ noTill: v.boolean(), bookings: v.boolean(), approve: v.boolean() });
export type DeskSwitches = Infer<typeof deskSwitches>;
export type DeskSwitch = 'bookings' | 'approve';

/** What a role opens before an owner switched anything. */
export function roleDesk(role: Role): DeskSwitches {
  const leads = role === 'owner' || role === 'manager';
  return { noTill: false, bookings: leads, approve: leads };
}

/** A stored list as its two parts: the customer page list (absent = the role's own rules) and the desk switches. */
export function readAccess(role: Role, stored: StoredAccess | undefined): { list?: CustomerPermission[]; desk: DeskSwitches } {
  const desk = roleDesk(role);
  if (role === 'owner' || role === null || !stored) return { desk };
  // A manager runs the till: "No till" counts for a cashier only.
  desk.noTill = role === 'cashier' && stored.includes('noTill');
  desk.bookings = !desk.noTill && (role === 'manager' ? !stored.includes('noBookings') : stored.includes('bookings'));
  desk.approve = !desk.noTill && (role === 'manager' ? !stored.includes('noApprove') : stored.includes('approve'));
  return { desk, ...(stored.includes('today') ? {} : { list: CUSTOMER_PERMISSIONS.filter(key => stored.includes(key)) }) };
}

/** The list to store, or undefined when nothing differs from the role. Someone without the till always has a customer list, empty at first. */
export function storeAccess(role: 'manager' | 'cashier', list: readonly CustomerPermission[] | undefined, desk: DeskSwitches): (CustomerPermission | DeskMark)[] | undefined {
  if (role === 'cashier' && desk.noTill) return [...cleanCustomerAccess(list ?? []).filter(key => key !== 'money' && key !== 'refund'), 'noTill'];
  const marks: DeskMark[] = role === 'manager'
    ? [...(desk.bookings ? [] : ['noBookings' as const]), ...(desk.approve ? [] : ['noApprove' as const])]
    : [...(desk.bookings ? ['bookings' as const] : []), ...(desk.approve ? ['approve' as const] : [])];
  if (list) return [...cleanCustomerAccess(list), ...marks];
  return marks.length ? ['today', ...marks] : undefined;
}

/** Someone the till is closed to: "No till" in Team, or a customer page list without `money`. */
export function withoutTill(role: Role, stored: StoredAccess | undefined): boolean {
  const { list, desk } = readAccess(role, stored);
  return desk.noTill || closesDesk(role, list);
}

/**
 * What a customer page list takes from someone's desk role, for Team to say: a list means the same with the page
 * on or off, and while it is off only Team can take it back. Nothing for "No till", which Team set itself.
 */
export function listCloses(role: Role, stored: StoredAccess | undefined): 'till' | 'bookings' | undefined {
  const { list, desk } = readAccess(role, stored);
  if (!list || desk.noTill) return undefined;
  return closesDesk(role, list) ? 'till' : desk.bookings && !list.includes('book') ? 'bookings' : undefined;
}

/** Managers run the branch: these stay on for them and Settings shows them locked. */
export const MANAGER_LOCKED: readonly CustomerPermission[] = ['money', 'refund'];

/**
 * The switches that are on for a person. Without a list only the owner has any: the new page stays
 * closed to everyone else until the owner gives them a list. (What a person without a list may do on
 * today's screens is `staffCapabilities` and `customerLens`, not this.)
 */
export function customerPermissionsFor(role: Role, list: readonly CustomerPermission[] | undefined): CustomerPermission[] {
  if (role === 'owner') return [...CUSTOMER_PERMISSIONS];
  if (role === null || !list) return [];
  const on = CUSTOMER_PERMISSIONS.filter(key => list.includes(key) || role === 'manager' && MANAGER_LOCKED.includes(key));
  return on.includes('money') ? on : on.filter(key => key !== 'refund');
}

/** Refunding is Checkout's: a list with `refund` and no `money` is never saved, and one found stored opens no refund. */
export const loneRefund = (list: readonly CustomerPermission[]) => list.includes('refund') && !list.includes('money');
export const LONE_REFUND = '“Refund, fix and cancel receipts” needs “See money, take payments, send receipts”. Turn on both, or neither.';

/** The switches this person can't lose: all of the owner's, and a manager's own two. */
export const lockedPermissions = (role: Role): CustomerPermission[] => role === 'owner' ? [...CUSTOMER_PERMISSIONS] : role === 'manager' ? [...MANAGER_LOCKED] : [];

/** A list without `money` closes the till and every other desk area. Never for owners, managers or people without a list. */
export function closesDesk(role: Role, list: readonly CustomerPermission[] | undefined): boolean {
  return role !== null && role !== 'owner' && list !== undefined && !customerPermissionsFor(role, list).includes('money');
}

/**
 * A first list that keeps what this person can do today, so starting one takes nothing away; the owner
 * then switches things on or off. `refunds`: the shop's rules let every cashier refund, fix and void.
 */
export function startingAccess(role: 'manager' | 'cashier', today: { registersGuests: boolean; refunds: boolean }): CustomerPermission[] {
  return cleanCustomerAccess(['book', 'money', 'openAll', ...(role === 'manager' || today.refunds ? ['refund' as const] : []), ...(today.registersGuests ? ['ids' as const] : [])]);
}

/** The list to save: each switch once, in the fixed order, so equal lists compare equal. */
export function cleanCustomerAccess(list: readonly CustomerPermission[]): CustomerPermission[] {
  return CUSTOMER_PERMISSIONS.filter(key => list.includes(key));
}

/** For someone who may not see how to reach a guest: what a change to it answers, and what the form says. */
export const CONTACT_HIDDEN = 'You can\'t see this guest\'s phone or email, so you can\'t change them.';
export const CONTACT_NOT_SHOWN = 'You can’t see this guest’s phone, email or notes.';

/** What a stay, an appointment or its history holds about reaching the guest or about them, beside their name. */
const GUEST_CONTACT: ReadonlySet<string> = new Set([
  'guestPhone', 'guestPhoneDigits', 'guestPhoneLast4', 'guestEmail', 'guestEmailNormalized', 'phone', 'phoneE164', 'email', 'visitorPhone', 'visitorPhoneDigits', 'visitorPhoneLast4', 'visitorEmail',
  'notes', 'adminNotes', 'accessToken', 'checkoutRequest', 'stripeCheckoutUrl',
]);
export const isGuestContact = (field: string) => GUEST_CONTACT.has(field);

/** A stay or an appointment with its guest's name and no way to reach them. The phone is a required field, so it is empty and `contactHidden` says why. */
export function withoutGuestContact<T extends { guestPhone: string }>(row: T): T & { contactHidden?: true } {
  return { ...withoutContactFields(row) as T, guestPhone: '', contactHidden: true };
}

/** Any stored value (a history row's before and after) without those fields, however deep. */
export function withoutContactFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutContactFields);
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).filter(([field]) => !GUEST_CONTACT.has(field)).map(([field, child]) => [field, withoutContactFields(child)]));
}
