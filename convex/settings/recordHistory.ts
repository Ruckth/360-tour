import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { authenticatedQuery, canCustomer, requireAdmin, requireMarketingPermission, requireOwner, requireStaff, staffAccess } from '../auth/model';
import { canReadStockPolicyHistory, stockCountHistoryAccess } from '../commerce/model';
import { canSeeCustomerStays, canSeeCustomerTags, hasOwnList, onlyToday, openCustomer, reachesContact, requireCustomerSection, seesContacts, withoutContacts, withoutMergeDetails, withoutStayCounts, withoutTagNames } from '../pos/model';
import { canReadMarketingPersonalData, redactMarketingHistoryValue } from '../shared/marketingPrivacy';
import { isGuestContact, withoutContactFields } from '../shared/customerPermissions';
import { refuse } from '../shared/refuse';

/** Histories kept per customer, whose id is the customer's. */
const ONE_CUSTOMER = ['customer', 'customerOccasions', 'customerPreferences'];
/** Histories of what the resort offers and how it is set up: they name no guest. */
const SET_UP = ['settings', 'property', 'room', 'service', 'serviceAddOn', 'stayAddOn', 'staff', 'roster', 'timeOff', 'googleReviews', 'notificationSettings', 'loyaltyProgram', 'affiliateProgram'];
/** Every other history about customers: their links, follow-ups, requests, accounts, invites and messages consent. */
const ABOUT_CUSTOMERS = /^customer|^bookingCustomer$|^conversationCustomer$|^referralInviter$|^smsConsent$/;

export const list = authenticatedQuery({
 args: { entityType: v.string(), entityId: v.optional(v.string()), paginationOpts: paginationOptsValidator },
 handler: async (ctx, args) => {
  // Partner sign-ins and payout/tax changes are partner records: marketing access, redacted like the rest.
  // Statements too, in full only for payouts roles; their history never holds a tax ID or account number.
  const marketing = ['marketingCampaign','marketingLink','coupon','marketingSpend','marketingAffiliate','partnerAccount','partnerPayoutProfile','affiliateStatement'].includes(args.entityType);
  let fullDetail = true;
  // A blind stock count's rows keep who and when for staff who aren't leads, not their payloads.
  let countPayloads = true;
  if (marketing) {
   const access = await requireMarketingPermission(ctx, ['marketingSpend', 'affiliateStatement', 'partnerPayoutProfile'].includes(args.entityType) ? 'sales' : 'view');
   fullDetail = args.entityType === 'affiliateStatement' ? access.capabilities.payouts : canReadMarketingPersonalData(access);
  }
  // Guest payment settings hold the resort's bank account, owner-only like the settings themselves (W1a).
  // Staff pay (programme, plans, requests, months, commission sources) holds salaries and terms: owner-only.
  else if (['staffGrant', 'visitTeam', 'cashierRules', 'marketingGrant', 'branch', 'guestPayments', 'staffPayProgramme', 'staffPayPlan', 'staffPayRequest', 'staffPayMonth', 'commissionSource'].includes(args.entityType)) await requireOwner(ctx);
  // A stay's customer link (and every stay's, with no entityId) is Customers data: company-wide staff only.
  // Follow-ups and chat or review customer links (Customers Phase 4a), and occasions (4b), are Customers data too.
  else if (['bookingCustomer', 'customerFollowUp', 'conversationCustomer', 'customerOccasions'].includes(args.entityType)) requireCustomerSection(await requireStaff(ctx, 'customers'), 'directory');
  // A customer tag's own history (created, renamed, archived, merged), with who did it: whoever shapes the
  // tag list (the lens's tagsManage). Front desk sees tags since PR 6, but not who changed the list.
  else if (args.entityType === 'customerTag') requireCustomerSection(await requireStaff(ctx, 'checkout'), 'tagsManage');
  // Stock mode reasons and actors: the owner, or a stock role at that branch.
  else if (args.entityType === 'stockBranchPolicy') {
   if (!await canReadStockPolicyHistory(ctx, await requireStaff(ctx, 'checkout'), args.entityId)) refuse('not_authorized', 'Not authorized');
  }
  // A stock count's history: the owner, or a stock role at the round's branch.
  else if (args.entityType === 'stockCount') {
   const access = await stockCountHistoryAccess(ctx, await requireStaff(ctx, 'checkout'), args.entityId);
   if (!access) refuse('not_authorized', 'Not authorized');
   countPayloads = access.payloads;
  }
  else await requireAdmin(ctx);
  // Someone with their own list reads the history of one customer they may open, with `book`, and no other customer history.
  const reader = ABOUT_CUSTOMERS.test(args.entityType) ? await requireStaff(ctx, 'operations') : null;
  if (reader && hasOwnList(reader)) {
   const customerId = ONE_CUSTOMER.includes(args.entityType) && args.entityId ? ctx.db.normalizeId('customers', args.entityId) : null;
   if (!customerId) refuse('not_authorized', 'Not authorized');
   await openCustomer(ctx, reader, 'edit', customerId);
  }
  // Merge rows on a customer carry how many stays moved; staff without company scope don't see it.
  const viewer = args.entityType === 'customer' ? reader : null;
  const hideStays = viewer !== null && !canSeeCustomerStays(viewer);
  // Tag rows name tags, which are Customers data (the lens's tagsView).
  // Someone who works only at another branch reads no phone, email or notes of the resort's guests.
  const contacts = !reader || await seesContacts(ctx, reader);
  const hideTags = viewer !== null && !canSeeCustomerTags(viewer);
  if (!Number.isInteger(args.paginationOpts.numItems) || args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 100) refuse('refused', 'Page size must be 1–100');
  const entityId = args.entityId;
  const page = entityId === undefined
   ? await ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', args.entityType))
    .order('desc').paginate(args.paginationOpts)
   : await ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', args.entityType).eq('entityId', entityId))
    .order('desc').paginate(args.paginationOpts);
  if (!countPayloads) return { ...page, page: page.page.map(row => ({ ...row, before: undefined, after: undefined })) };
  const own = viewer !== null && hasOwnList(viewer);
  // A stay's, an appointment's or a bill's history holds how to reach its guest: for someone with their own list by the
  // same rule as the record: "book" and reach (a bill, and every record's rows at once, with "Open any customer").
  const desk = fullDetail && !viewer ? await staffAccess(ctx) : null;
  // Someone who works only at another branch reads those of no guest; what the resort set up reads as it always did.
  const away = desk?.role && !hasOwnList(desk) && !SET_UP.includes(args.entityType) && !await seesContacts(ctx, desk);
  if (desk && (away || hasOwnList(desk))) {
   const open = away ? false : entityId !== undefined && (args.entityType === 'booking' || args.entityType === 'appointment')
    ? await reachesContact(ctx, desk, args.entityType === 'booking' ? 'bookings' : 'appointments', entityId) : !onlyToday(desk) && canCustomer(desk, 'book');
   if (!open) return { ...page, page: page.page.map(row => ({
    ...row, before: withoutContactFields(row.before), after: withoutContactFields(row.after),
    ...(row.appointmentAudit ? { appointmentAudit: { ...row.appointmentAudit, changes: row.appointmentAudit.changes.filter(change => !isGuestContact(change.field)) } } : {}),
   })) };
  }
  if (hideStays || hideTags || own || !contacts) return { ...page, page: page.page.map(row => {
   const seen = !contacts ? withoutContacts(row) : own ? withoutMergeDetails(row) : row;
   const shown = hideTags ? withoutTagNames(seen) : seen;
   return hideStays ? { ...shown, before: withoutStayCounts(shown.before), after: withoutStayCounts(shown.after) } : shown;
  }) };
  if (fullDetail) return page;
  return { ...page, page: page.page.map(row => ({
   ...row, actor: 'Staff', reason: undefined,
   ...(row.before !== undefined ? { before: redactMarketingHistoryValue(row.before) } : {}),
   ...(row.after !== undefined ? { after: redactMarketingHistoryValue(row.after) } : {})
  })) };
 }
});
