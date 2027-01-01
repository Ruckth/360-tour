// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Id } from '../../convex/_generated/dataModel';
import { hasVisitToday } from '../../convex/pos/private/customerScope';
import schema from '../../convex/schema';
import { CUSTOMER_PERMISSIONS } from '../../convex/shared/customerPermissions';
import { CANARY, GIFT_CODE, SWITCHES, VISIT_SWITCHES, ask, canaryWorld, marksIn, publicEndpoints, questions, secondRead, type Client, type Endpoint, type Mark } from '../support/customer-canary';
import { onClock, type StockClock } from '../support/stock-clock';
import './convex-components';

/**
 * What each person learns about one customer who isn't here today, from every function a browser can call.
 * The customer's details sit in every table that can hold them (tests/support/customer-canary.ts), and each
 * function is asked in every way its arguments allow, so it doesn't matter through which table they come back.
 */
const modules = import.meta.glob(['../../convex/**/*.ts', '!../../convex/**/*.test.ts', '!../../convex/**/*.test-support.ts']);

/** Prices guests see on the website, and the terms of a coupon: no customer's money. */
const PRICES = ['marketing/queries:catalog', 'marketing/queries:getCoupon', 'marketing/queries:listCampaignCoupons'];

/**
 * N: the customer's name. C: a phone or email. E: only its last digits. W: their words, or words about them. G: answers only `care` opens. $: any sum.
 * Someone with an empty list sees none of it anywhere, so they have no column.
 *
 * Does a new function show up as "not in the table"? Add its row, with only what each person may see:
 *                                                          the     everything  everything      a manager
 *                                                          owner   but money   but openAll     with an empty list
 * A fifth cell: a manager with only `book`, where that opens more than the empty list.
 */
const ROWS = table(`
  bookings/admin:bookingFinancials                          $     -     -     $
  bookings/admin:bookingHistory                             NCW$  -     -     N$
  bookings/admin:findGuests                                 NC    -     -     -
  bookings/admin:findStays                                  NC$   -     -     N$
  bookings/admin:getForAdmin                                NCW$  -     -     N$
  bookings/admin:listCalendarProperties                     $     -     -     $
  bookings/admin:listForAdmin                               NC$   -     -     N$
  bookings/admin:searchAttachableStays                      N     -     -     N
  bookings/admin:searchBookings                             NC$   -     -     N$
  bookings/bookings:getById                                 $     -     -     $
  bookings/calendar/siteStays:today                         N     -     -     N
  bookings/guestEmailDelivery:failed                        N     -     -     N
  bookings/guestLinks:bookingCustomer                       NE    -     -     -
  bookings/guestLinks:customerStays                         N     N     -     -
  bookings/guestLinks:linkGuestCustomer                     NE    -     -     -
  bookings/guestLinks:linkReviewQueue                       NCE   -     -     -
  bookings/guestLinks:staySuggestions                       N     -     -     -
  bookings/occupantRegistration:openForEdit                 N     N     -     -
  bookings/occupantRegistration:revealDocumentNumber        W     W     -     -
  bookings/payments/stripe:hostedPaymentIssues              $     -     -     $
  bookings/payments/stripe:pendingCaptureReviews            $     -     -     $
  bookings/stayAddOns:listStayAddOns                        $     -     -     $
  bookings/transferChecks:queue                             N$    -     N$    N$
  bookings/transferChecks:waiting                           N$    -     N$    N$
  catalog/properties:adminList                              $     -     -     $
  commerce/history:guestPage                                N$    -     -     -
  commerce/history:staffPage                                N$    -     -     -
  commerce/purchasing:holds                                 $     -     $     $
  commerce/purchasing:order                                 $     -     $     $
  commerce/purchasing:orderReceipts                         $     -     $     $
  commerce/purchasing:orders                                $     -     $     $
  commerce/purchasing:receipt                               $     -     $     $
  commerce/purchasing:receipts                              $     -     $     $
  commerce/purchasing:request                               $     -     $     $
  commerce/packages:packageServices                         $     -     -     $
  commerce/stock:getProduct                                 $     -     $     $
  commerce/stock:listBalances                               $     -     $     $
  commerce/stock:listProducts                               $     -     $     $
  commerce/vouchers:forSale                                 $     -     $     $
  commerce/vouchers:products                                $     -     -     $
  marketing/affiliateOverview:overview                      $     -     $     $
  marketing/affiliates:getCredit                            N$    -     $     $
  marketing/affiliates:listCredits                          N$    -     $     $
  marketing/invites:forCustomer                             $     -     -     -
  marketing/invites:listInviters                            N     N     -     -
  marketing/profitability:findCustomers                     NE    -     -     -
  marketing/profitability:report                            N$    -     $     $
  marketing/profitability:suggestCustomers                  NE    -     -     -
  marketing/program:current                                 N$    -     N$    N$
  marketing/queries:catalog                                 $     $     $     $
  marketing/queries:getCoupon                               N$    $     $     $
  marketing/queries:listCampaignCoupons                     $     $     $     $
  marketing/referralLedger:list                             N$    -     $     $
  marketing/referralLedger:partnerBalances                  $     -     $     $
  marketing/report:dayMoney                                 N$    -     $     $
  marketing/report:getReport                                N$    -     $     $
  marketing/report:givenAway                                $     -     $     $
  marketing/report:listSpend                                $     -     $     $
  marketing/statements:printData                            $     -     $     $
  marketing/statements:run                                  $     -     $     $
  messaging/adminChat:getSessionDetail                      NCW   -     -     -
  messaging/adminChat:listSessions                          NCW   -     -     -
  messaging/adminChat:listTranscriptMessages                W     -     -     -
  messaging/leads:exportRows                                C     -     -     -
  messaging/leads:list                                      C     -     -     -
  messaging/smsPilot:listConsentedContacts                  NC    -     -     -
  messaging/smsPilot:recordSmsConsent                       C     -     -     -
  notifications/admin:problems                              NC    -     -     N
  notifications/admin:upcoming                              N     -     -     N
  pos/catalog:stableCatalog                                 $     -     $     $
  pos/commands/returnItems:get                              $     -     $     $
  pos/commands/returnItems:toPay                            $     -     -     $
  pos/customerConsent:customerConsent                       W     W     -     -
  pos/customerCredit:adjustCredit                           $     -     -     -
  pos/customerCredit:creditOptions                          $     -     -     -
  pos/customerFollowUps:chaseQueue                          NE$   -     -     -
  pos/customerFollowUps:customerChase                       $     -     -     -
  pos/customerHistory:customerBalances                      N$    -     -     -
  pos/customerHistory:customerTimeline                      N$    -     -     -
  pos/customerHistory:customerTransactionPayments           $     -     -     -
  pos/customerHistory:customerTransactions                  $     -     -     -
  pos/customerHistory:customerUnpaid                        $     -     -     -
  pos/customerLinks:chatSuggestions                         N     -     -     -
  pos/customerMoney:balances                                N$    -     -     -
  pos/customerMoney:payments                                $     -     -     -
  pos/customerMoney:refundTargets                           $     -     -     -
  pos/customerMoney:transactions                            $     -     -     -
  pos/customerMoney:unpaid                                  $     -     -     -
  pos/customerLinks:conversationChoices                     NE    -     -     -
  pos/customerLinks:conversationCustomer                    NE    -     -     -
  pos/customerLinks:customerConversations                   N     -     -     -
  pos/customerSearch:customerSuggest                        NE    NE    -     -
  pos/customerValue:customerValue                           $     -     -     -
  pos/customerValue:listCustomerValues                      NE$   NE    -     -
  pos/customers:browseCustomers                             NC    -     -     -
  pos/customers:contactMatches                              NE    NE    -     -
  pos/customers:customerHistory                             NCW   NCW   -     -
  pos/customers:customerMoney                               $     -     -     -
  pos/customers:customerOpenBills                           $     -     -     -
  pos/customers:customerQuickView                           NCE   -     -     -
  pos/customers:getCustomer                                 NCW   NCW   -     -
  pos/customers:listCustomerOrders                          $     -     -     -
  pos/customers:listCustomers                               NE$   NE    -     -
  pos/customers:payerPreview                                N     -     -     -
  pos/customers:searchCustomers                             NC    -     -     -
  pos/guestAccount:linkStatus                               C     -     -     -
  pos/guestProfileOptions:forCustomer                       W     W     -     -
  pos/loyalty:program                                       $     -     -     $
  pos/memberships:customerMembership                        N     -     -     -
  pos/memberships:listPlans                                 $     -     -     $
  pos/onlinePayments:issues                                 $     -     $     $
  pos/orderHistoryPages:appointmentRefunds                  $     -     $     $
  pos/orderHistoryPages:audit                               $     -     $     $
  pos/orderHistoryPages:bookingRefunds                      $     -     $     $
  pos/orderHistoryPages:corrections                         NC$   -     -     N$
  pos/orderHistoryPages:orderRefunds                        $     -     $     $
  pos/payDesk:waitingBills                                  $     -     $     $
  pos/orders:appointmentFees                                $     -     -     $
  pos/orders:getOrder                                       NC$   -     N$    N$
  pos/orders:listOpenOrders                                 N$    -     N$    N$
  pos/orders:listPaidOrders                                 N$    -     -     N$
  pos/orders:listOrders                                     N$    -     -     N$
  pos/orders:ordersForBooking                               $     -     -     $
  pos/sourceReads:linkCandidates                            N$    -     -     N$
  pos/sourceReads:listAttachable                            N$    -     -     N$
  pos/sourceReads:listStayReferences                        N$    -     $     $
  pos/staffApprovals:create                                 -     -     $     -
  pos/staffApprovals:detail                                 N$    -     -     N$
  pos/staffApprovals:forOrder                               N$    -     N$    N$
  pos/staffApprovals:recentExpired                          $     -     -     $
  services/addOns:listAddOns                                $     -     -     $
  services/admin:getAppointmentFinancials                   $     -     -     $
  services/admin:listAppointmentHistoryPage                 NCW   -     -     N
  services/admin:listSchedule                               NCW$  -     -     N$
  services/admin:listServices                               $     -     -     $
  services/admin:unclosedVisits                             N     -     -     N
  services/admin:searchAppointments                         N     -     -     N
  services/cover:coverPlan                                  NC    -     -     N
  services/chatTimes:guest                                  NC    -     -     -
  services/guests:guestContact                              C     -     -     -
  services/guests:guestsToBook                              NE    -     -     -     N
  services/guests:savedGuest                                NE    -     -     -
  services/guests:waitingGuest                              NCE   -     -     -
  services/waiting:fitsNow                                  N     -     -     -     N
  services/waiting:waitingList                              NCW   -     -     -     N
  services/intake:appointmentDetails                        WG    -     -     -
  services/pay/plans:forStaff                               $     -     -     -
  services/pay/plans:team                                   $     -     -     -
  services/pay/programme:current                            $     -     -     -
  services/payments/stripe:pendingCaptureReviews            $     -     -     $
  settings/recordHistory:list                               NCW$  -     -     N$
  pos/cashCounts:day                                        $     -     -     $
  pos/customerCompanies:list                                NC    -     -     -
  pos/packages:detail                                       N$    -     -     -
  pos/taxDocuments:get                                      NC$   -     -     -
  pos/taxDocuments:list                                     NC$   -     -     -
  pos/vouchers:detail                                       N$    -     N$    N$
  pos/vouchers:onOrder                                      $     -     -     -
  pos/vouchers:openSlip                                     N$    -     N$    N$
  pos/vouchers:owed                                         $     -     -     -
  pos/vouchers:sold                                         N$    -     -     $
  visits/access:seeAsPage                                   NW    -     -     -
  visits/activities:options                                 N     N     -     -
  visits/answers:compare                                    W     W     -     -
  visits/answers:last                                       NW    NW    -     -
  visits/answers:prepare                                    NWG   NWG   -     -
  visits/care:current                                       W     W     -     -
  visits/care:history                                       W     W     -     -
  visits/day:bookOptions                                    $     -     -     -
  visits/day:contact                                        C     C     -     -
  visits/day:createCustomer                                 NE    NE    -     -
  visits/day:list                                           N     N     -     -
  visits/erasure:preview                                    $     -     -     -
  visits/files:list                                         NW    NW    -     -
  visits/files:open                                         NW    NW    -     -
  visits/health:open                                        W     W     -     -
  visits/health:results                                     W     W     -     -
  visits/pageLink:target                                    N     N     -     -
  visits/stay:balance                                       $     -     -     -
  visits/stay:details                                       W     W     -     -
  visits/visit:open                                         NWG   NWG   -     -
  visits/visit:pastBookings                                 WG    WG    -     -
  visits/warnings:list                                      W     W     -     -
`);
/**
 * What the day they are here adds to the rows above, for people who open only customers with a visit today. The
 * managers' own list never lacks money (MANAGER_LOCKED), so theirs opens the profile; whole contact is for "book".
 *                                                          all but  only  only  only  only  an empty
 *                                                          openAll  book  care  treat forms list
 */
/*
 * visits/day:list: the canary holds an unpaid online stay for today under a typed name. While they are away only
 * someone with `openAll` is told whose it is. visits/day:bookOptions shows the price list, to people with `money`.
 */
const HERE_ROWS = `
  bookings/admin:bookingHistory                             -     CW    -     -     -     -
  bookings/admin:getForAdmin                                -     CW    -     -     -     -
  bookings/admin:listForAdmin                               -     C     -     -     -     -
  bookings/admin:findStays                                  -     C     -     -     -     -
  bookings/admin:searchBookings                             -     C     -     -     -     -
  bookings/guestLinks:customerStays                         N     N     N     N     N     N
  bookings/occupantRegistration:openForEdit                 N     -     -     -     -     -
  bookings/occupantRegistration:revealDocumentNumber        W     -     -     -     -     -
  commerce/history:guestPage                                $     $     $     $     $     $
  commerce/history:staffPage                                $     $     $     $     $     $
  marketing/invites:forCustomer                             -     $     $     $     $     $
  notifications/admin:problems                              -     C     -     -     -     -
  pos/customerCompanies:list                                NC    NC    NC    NC    NC    NC
  pos/customerConsent:customerConsent                       W     W     -     -     -     -
  pos/customerHistory:customerBalances                      N$    N$    N$    N$    N$    N$
  pos/customerHistory:customerTimeline                      N$    N$    -     -     -     -
  pos/customerHistory:customerTransactionPayments           $     $     $     $     $     $
  pos/customerHistory:customerTransactions                  $     $     $     $     $     $
  pos/customerHistory:customerUnpaid                        $     $     $     $     $     $
  pos/customerMoney:balances                                N$    N$    N$    N$    N$    N$
  pos/customerMoney:payments                                $     $     $     $     $     $
  pos/customerMoney:refundTargets                           -     $     $     $     $     $
  pos/customerMoney:transactions                            $     $     $     $     $     $
  pos/customerMoney:unpaid                                  $     $     $     $     $     $
  pos/customerSearch:customerSuggest                        NE    NE    NE    NE    NE    NE
  pos/customerValue:customerValue                           $     $     $     $     $     $
  pos/customers:browseCustomers                             NCE   NC    NE    NE    NE    NE
  pos/customers:contactMatches                              NE    NE    -     -     -     -
  pos/customers:customerHistory                             NCW   NCW   -     -     -     -
  pos/customers:customerMoney                               $     $     $     $     $     $
  pos/customers:customerOpenBills                           $     $     $     $     $     $
  pos/customers:customerQuickView                           NCE   NCE   NE    NE    NE    NE
  pos/customers:getCustomer                                 NCW   NCW   NEW   NE    NE    NE
  pos/customers:listCustomerOrders                          $     $     $     $     $     $
  pos/customers:listCustomers                               NE$   NE$   NE$   NE$   NE$   NE$
  pos/customers:payerPreview                                N     N     N     N     N     N
  pos/customers:searchCustomers                             NCE   NC    NE    NE    NE    NE
  pos/guestProfileOptions:forCustomer                       W     W     W     -     -     -
  pos/memberships:customerMembership                        N     N     N     N     N     N
  pos/orderHistoryPages:corrections                         -     C     -     -     -     -
  pos/orders:getOrder                                       C     C     -     -     -     -
  pos/packages:detail                                       N$    N$    N$    N$    N$    N$
  pos/sourceReads:listAttachable                            N$    -     -     -     -     -
  pos/sourceReads:listStayReferences                        N     N     N     N     N     N
  pos/taxDocuments:get                                      NC$   NC$   NC$   NC$   NC$   NC$
  pos/taxDocuments:list                                     NC$   NC$   NC$   NC$   NC$   NC$
  services/admin:listAppointmentHistoryPage                 -     CW    -     -     -     -
  services/admin:listSchedule                               -     CW    -     -     -     -
  services/guests:guestContact                              -     C     -     -     -     -
  services/guests:guestsToBook                              -     E     -     -     -     -
  services/guests:savedGuest                                -     NE    -     -     -     -
  services/guests:waitingGuest                              -     NCE   -     -     -     -
  services/waiting:waitingList                              -     CW    -     -     -     -
  services/intake:appointmentDetails                        -     -     WG    W     -     -
  settings/recordHistory:list                               -     CW    -     -     -     -
  visits/activities:options                                 N     -     -     -     -     -
  visits/answers:compare                                    W     -     W     -     W     -
  visits/answers:last                                       NW    -     NW    -     NW    -
  visits/answers:prepare                                    NWG   -     NWG   NW    N     -
  visits/care:current                                       W     -     W     W     -     -
  visits/care:history                                       W     -     W     W     -     -
  pos/vouchers:onOrder                                      $     $     $     $     $     $
  pos/vouchers:sold                                         -     N     N     N     N     N
  visits/day:bookOptions                                    $     $     -     -     -     -
  visits/day:contact                                        C     C     -     -     -     -
  visits/day:list                                           N     N     N     N     N     N
  visits/day:next                                           -     -     N     -     N     N
  visits/files:list                                         NW    -     -     -     -     -
  visits/files:open                                         NW    -     -     -     -     -
  visits/health:open                                        W     -     -     -     -     -
  visits/health:results                                     W     -     -     -     -     -
  visits/pageLink:target                                    N     N     N     N     N     N
  visits/pageLink:today                                     N     N     N     N     N     N
  visits/stay:balance                                       $     $     $     $     $     $
  visits/stay:details                                       W     W     W     -     -     -
  visits/visit:open                                         NWG   NW    NW    NW    N     N
  visits/visit:pastBookings                                 WG    -     WG    W     -     -
  visits/warnings:list                                      W     -     W     -     -     -
`;

/** A tax paper names its buyer in full, with the email it goes to: that is the paper, and it opens with `money` and reach. */
const PAPERS = ['pos/customerCompanies:list', 'pos/taxDocuments:get', 'pos/taxDocuments:list'];
/** A bill anyone at the till can be asked to take money for keeps its name, also when its customer isn't here; so does a voucher somebody hands over. */
const PAYABLE = ['bookings/transferChecks:queue', 'bookings/transferChecks:waiting', 'marketing/program:current', 'pos/orders:getOrder', 'pos/orders:listOpenOrders', 'pos/staffApprovals:forOrder', 'pos/vouchers:detail', 'pos/vouchers:openSlip'];

/**
 * Not people but the records themselves, which keep what is written on them until the erasing gets there: the hotel's
 * stays (a typed name on another site's stay too) and visits, bills with their own sources, invite rewards, chats and email sign-ups, and their histories.
 */
const RECORDS = `
  bookings/admin:bookingHistory bookings/admin:getForAdmin bookings/admin:listForAdmin bookings/calendar/siteStays:today bookings/guestEmailDelivery:failed bookings/guestLinks:bookingCustomer
  bookings/transferChecks:queue bookings/transferChecks:waiting services/admin:listAppointmentHistoryPage services/admin:listSchedule services/intake:appointmentDetails settings/recordHistory:list
  pos/orders:getOrder pos/orders:listOpenOrders pos/orders:listOrders pos/orders:listPaidOrders pos/orderHistoryPages:corrections pos/sourceReads:linkCandidates pos/sourceReads:listAttachable
  marketing/affiliates:getCredit marketing/affiliates:listCredits marketing/program:current marketing/queries:getCoupon marketing/referralLedger:list marketing/report:getReport marketing/profitability:report
  messaging/adminChat:getSessionDetail messaging/adminChat:listSessions messaging/adminChat:listTranscriptMessages messaging/leads:exportRows messaging/leads:list
  pos/guestAccount:linkStatus`.trim().split(/\s+/);

/** Functions that answered nobody here, and don't turn a list away first. What they could tell, and to whom: */
const NOT_ASKED: Record<string, string> = {
  // Not a member of staff's to call: these answer a guest or partner about themselves, by their own sign-in, link or code.
  'a partner by their own sign-in or invite link': `auth/partners:claim
    marketing/partnerProfiles:acceptTerms marketing/partnerProfiles:me marketing/partnerProfiles:setLocale marketing/partnerProfiles:setPayout marketing/partnerProfiles:setTax
    marketing/portal:customers marketing/portal:ensureLink marketing/portal:home marketing/portal:links marketing/portal:mediaKit marketing/portal:series marketing/portal:terms
    marketing/statements:portalPrintData marketing/statements:portalStatement marketing/statements:portalStatements`,
  'a guest who signed in and connected their own profile': `pos/guestAccount:bookingHistory pos/guestAccount:setConsent pos/guestAccount:setOccasions pos/guestAccount:updateName pos/guestAccount:withdrawAll
    pos/guestBookingActions:cancelBooking pos/guestBookingActions:requestBookingChange pos/guestContacts:confirm pos/guestContacts:start pos/guestEnrollment:enroll
    pos/guestPrivacy:requestDeletion pos/guestProfileOptions:save`,
  'a guest by the secret of their own chat, booking, summary or payment link': `messaging/chat:closeSession messaging/chat:createBrowserHandoff messaging/chat:getMessages messaging/chat:getSession
    messaging/chat:identifyVisitor messaging/chat:requestCallback messaging/chat:sendMessage messaging/chat:setServiceWhatsapp messaging/chat:touchSession
    messaging/chatSuggestions:markClicked messaging/chatSuggestions:markShown messaging/chatSuggestions:nextForSession
    bookings/bookings:confirmProposal bookings/bookings:create bookings/bookings:resumeGuestBooking pos/guestPay:cancelOpenAttempt pos/guestPay:markTransferSent pos/guestPay:startTransfer
    notifications/lineGuest:makeCode`,
  'a guest paying online, which is not set up here': 'bookings/payments/stripe:createCheckout services/payments/stripe:createCheckout pos/guestPay:startGateway',
  'anyone on the website, about a coupon and a villa': 'marketing/public:previewCoupon',
  // Own pay only, no customer in it (convex/visitPagePay.test.ts): needs staff pay on and a login linked to a team record.
  'a team member about their own pay': 'services/pay/me:summary services/pay/me:lines',
  // Refused here for what was typed, after the check of who asks.
  'a save about coupons, the partner programme or a scan count, without a customer in it': `marketing/commands/assignCoupon:assignCoupon marketing/commands/changeCouponEnd:changeCouponEnd
    marketing/commands/setCouponStatus:setCouponStatus marketing/partnerKit:add marketing/program:save marketing/program:undo settings/guestDocumentScanStats:record`,
  'a save about a customer that answers with an id or a revision only': `bookings/occupantRegistration:confirmRegistration
    pos/customerConsent:recordConsent pos/customerConsent:setOccasions pos/customerConsent:withdrawConsent`,
  // The page's own actions, which the sample visit can't take: it has no stay, no tick step, nothing running and is not today.
  'an action of the visit page that the sample visit can\'t take': `visits/stay:handKey
    visits/visit:arrive visits/visit:completeStep visits/visit:confirmRead visits/visit:finish visits/visit:skipStep visits/visit:start visits/visit:undoStep`,
  'a booking made or moved, refused here because the sample\'s time is past': `visits/day:bookNext visits/day:moveNext`,
  'a stop by a whole phone number or email, refused here because the sample types a name': 'visits/day:stopSharing',
};
const REFUSAL = /^(Not authorized|This customer isn't open to you|Your access doesn't include|Chat desk access required|Booking access denied|Ask someone who can open any customer)|_FORBIDDEN"/;

/** Managers with one switch each (`book`, `care`, `treat`, `forms`) see of someone who is away what the one with an empty list sees. */
const PEOPLE = ['owner', 'noMoney', 'noReach', 'manager', 'book', 'care', 'treat', 'forms', 'nothing'] as const;
/** Everyone with a list who may open only customers with a visit today. */
const NEAR = ['noReach', 'manager', 'book', 'care', 'treat', 'forms', 'nothing'] as const;
/** The managers with one switch each. */
const ONE_SWITCH: readonly string[] = ['book', 'care', 'treat', 'forms'];
type Person = (typeof PEOPLE)[number];
type Row = Record<Person, string>;
function table(text: string): Record<string, Row> {
  return Object.fromEntries(text.trim().split('\n').map(line => {
    const [name, ...cells] = line.trim().split(/\s+/), [owner, noMoney, noReach, manager, book = manager] = cells.map(cell => cell.replace('-', ''));
    return [name, { owner, noMoney, noReach, manager, book, care: manager, treat: manager, forms: manager, nothing: PRICES.includes(name) ? '$' : '' }];
  }));
}
const NOTHING: Row = { owner: '', noMoney: '', noReach: '', manager: '', book: '', care: '', treat: '', forms: '', nothing: '' };

/** What each person was shown by each function, and where; and the functions that never got past a refusal. */
type Cell = { marks: Set<string>; answered: boolean; refused: Set<string> };
const cells = <Value>(make: () => Value) => Object.fromEntries(PEOPLE.map(who => [who, make()])) as Record<Person, Value>;
const cell = (): Cell => ({ marks: new Set(), answered: false, refused: new Set() });
type Shown = Map<string, Record<Person, Cell>>;
/** On a day they are away, and the same questions on the day they are here. */
const away: Shown = new Map(), here: Shown = new Map();
const withoutSwitches: string[] = [];
/** With the page and erasing switched off: what the owner is still shown by each query of the table. And the erase preview, for each pair of switches. */
const ownerWithout = new Map<string, string>(), erasing: Record<string, string> = {};
/** Every function that said a voucher's full code, in an answer or a refusal, and to whom. */
const saidCode = new Map<string, Set<string>>();
/** What still shows a customer who is being erased, to the owner. */
const erased = new Map<string, string[]>();
/** Saves of the owner after which the customer has a visit today; and what a save shows someone with a list of the customer who was away. */
const brings = new Set<string>(), opened = new Map<string, Set<string>>();
const letters = (marks: Iterable<string>) => [...new Set([...marks].map(mark => mark[0] as Mark))].sort((a, b) => 'NCEWG$'.indexOf(a) - 'NCEWG$'.indexOf(b)).join('');
/** What this person was shown beyond their row, with the place in the answer. */
const beyond = (rows: Record<string, Row>, name: string, who: Person, marks: Iterable<string>) => [...marks].filter(mark => !(rows[name] ?? NOTHING)[who].includes(mark[0])).map(mark => `${name} shows ${who} ${mark}`);

beforeAll(async () => {
  const endpoints = await publicEndpoints(modules, '../../convex/');
  // Three shapes of the rows, so every kind of source, state and Marketing role comes by.
  for (const [shape, role] of [[0, 'viewer'], [1, 'manager'], [3, 'finance']] as const) {
    const clock: StockClock = { now: 0 };
    await onClock(clock, async () => {
      const world = await canaryWorld(convexTest(schema, modules), clock, shape);
      vi.stubGlobal('fetch', async () => { throw new Error('This test has no network.'); });
      for (const name of SWITCHES) vi.stubEnv(name, 'true');
      const stranger = await world.person(null);
      const people: Record<Person, Client> = {
        owner: await world.person('owner'),
        noMoney: await world.person('cashier', CUSTOMER_PERMISSIONS.filter(key => key !== 'money' && key !== 'refund'), role),
        noReach: await world.person('cashier', CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll'), role),
        manager: await world.person('manager', [], role),
        book: await world.person('manager', ['book'], role),
        care: await world.person('manager', ['care'], role),
        treat: await world.person('manager', ['treat'], role),
        forms: await world.person('manager', ['forms'], role),
        nothing: await world.person('cashier', [], role),
      };
      const asks = async (client: Client, endpoint: Endpoint, into: Cell, after?: Parameters<typeof ask>[3]) => {
        for (const args of questions(endpoint, world.ids)) {
          const answer = await ask(client, endpoint, args, after);
          if (JSON.stringify(answer).includes(GIFT_CODE)) saidCode.set(endpoint.name, (saidCode.get(endpoint.name) ?? new Set()).add(Object.keys(people).find(who => people[who as Person] === client) ?? 'stranger'));
          if ('refused' in answer) into.refused.add(answer.refused);
          else { into.answered = true; for (const mark of marksIn(answer.value, true)) into.marks.add(mark); }
        }
        return into;
      };
      const measure = async (into: Shown, who: readonly Person[], after?: (person: Person, endpoint: Endpoint) => Parameters<typeof ask>[3]) => {
        for (const endpoint of endpoints) {
          const row = into.get(endpoint.name) ?? cells(cell);
          into.set(endpoint.name, row);
          // While the customer is away a switch opens nothing, so `treat` and `forms` ask only the page's own functions then.
          const now = into === here || endpoint.name.startsWith('visits/') ? who : who.filter(person => person !== 'treat' && person !== 'forms');
          for (const person of now) await asks(people[person], endpoint, row[person], after?.(person, endpoint));
          // What a passer-by is shown too is on the website.
          if (now.some(person => row[person].marks.size)) for (const mark of (await asks(stranger, endpoint, cell())).marks) for (const person of now) row[person].marks.delete(mark);
        }
      };
      // The managers with one switch come by once: only the first shape tells them from the others.
      const first = shape === 0;
      await measure(away, first ? PEOPLE : PEOPLE.filter(who => !ONE_SWITCH.includes(who)), (who, { name }) => async ctx => {
        // The answer after every save, before it is undone: did it bring the customer here, and does it open them?
        if (who === 'owner') { if (await hasVisitToday(ctx, [world.ids.customers as Id<'customers'>])) brings.add(name); return; }
        if (who === 'noMoney') return;
        for (const mark of await secondRead(ctx, world.ids)) opened.set(`${name} by ${who}`, (opened.get(`${name} by ${who}`) ?? new Set()).add(mark));
      });
      if (!first) return;
      // A list keeps restricting when the customer page is switched off again; and the owner is shown only what isn't the page's own.
      for (const name of VISIT_SWITCHES) vi.stubEnv(name, 'false');
      vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'false');
      for (const endpoint of endpoints) if (endpoint.kind === 'query' && ROWS[endpoint.name]) for (const who of PEOPLE) {
        const { marks } = await asks(people[who], endpoint, cell());
        withoutSwitches.push(...beyond(ROWS, endpoint.name, who, marks));
        if (who === 'owner') ownerWithout.set(endpoint.name, letters(marks));
      }
      // Erasing has its own switch, on top of the page's.
      const erasePreview = endpoints.find(({ name }) => name === 'visits/erasure:preview')!;
      for (const [visit, erase] of [['true', 'true'], ['true', 'false'], ['false', 'true'], ['false', 'false']]) {
        for (const name of VISIT_SWITCHES) vi.stubEnv(name, visit);
        vi.stubEnv('CUSTOMER_ERASE_ENABLED', erase);
        for (const who of PEOPLE) erasing[`page ${visit}, erasing ${erase}, ${who}`] = letters((await asks(people[who], erasePreview, cell())).marks);
      }
      for (const name of [...VISIT_SWITCHES, 'CUSTOMER_ERASE_ENABLED']) vi.stubEnv(name, 'true');
      await world.arrive();
      await measure(here, NEAR);
      await world.erase();
      for (const endpoint of endpoints) if (endpoint.kind === 'query' && /[NCEWG]/.test(ROWS[endpoint.name]?.owner ?? '')) {
        const marks = [...(await asks(people.owner, endpoint, cell())).marks].filter(mark => mark[0] !== '$');
        if (marks.length) erased.set(endpoint.name, marks);
      }
    });
    vi.unstubAllEnvs(); vi.unstubAllGlobals();
  }
}, 300_000);

describe('the marks the sweep looks for', () => {
  const run = `k7${CANARY.money}x`.padEnd(64, 'a');
  const uuid = ['3f2a1c9e', '0199', '4b7a', '9c1d', '5e8f7a6b4c3d'].join('-');

  it('are found in a sum however it is written, and at the end of a number', () => {
    for (const sum of [CANARY.money, '76,543', 'THB 76 543.00', '7,654,300']) expect(marksIn(sum)).toEqual(['$ ']);
    expect(marksIn('ends 0199')).toEqual(['E ']);
  });

  it('are never made of digits that happen to sit in an id or a token', () => {
    for (const chance of [run, uuid, `/chat/76543${'b'.repeat(20)}`, 'https://x.example/api/storage/upload?token=0.8176543210987']) expect(marksIn(chance)).toEqual([]);
    expect(marksIn('https://x.example/pay?token=0.81&amount=76543')).toEqual(['$ ']);
  });

  it('are still found in a long run of letters and digits when they are a name, words, a phone or an email', () => {
    expect(marksIn(`guest_${CANARY.digits}_${'c'.repeat(20)}`)).toEqual(['C ']);
    expect(marksIn(`${'d'.repeat(20)}-${CANARY.email}`)).toEqual(['C ']);
  });
});

describe('a customer who is not here today, asked about through every public function', () => {
  it('shows nobody more than their row', () => {
    expect([...away].flatMap(([name, row]) => PEOPLE.flatMap(who => beyond(ROWS, name, who, row[who].marks)))).toEqual([]);
  });
  it('stays that way with the customer page switched off', () => {
    expect(withoutSwitches).toEqual([]);
    // The page's own functions, its papers and its money, and nothing else, answer the owner nothing now.
    const own = Object.keys(ROWS).filter(name => /^visits\/|^pos\/(taxDocuments|customerCompanies|customerMoney):|^pos\/customerCredit:creditOptions$/.test(name));
    expect([...ownerWithout].filter(([, shown]) => !shown).map(([name]) => name).sort()).toEqual(own.filter(name => ownerWithout.has(name)).sort());
    expect(own).toContain('visits/erasure:preview');
  });
  it('shows what erasing would take to the owner alone, and to nobody while erasing is switched off', () => {
    expect(Object.fromEntries(Object.entries(erasing).filter(([, shown]) => shown))).toEqual({
      'page true, erasing true, owner': '$',
      // They may still ask to be erased from the records it holds, after the page is switched off.
      'page false, erasing true, owner': '$',
    });
    expect(Object.keys(erasing)).toHaveLength(4 * PEOPLE.length);
  });
  it('leaves a customer being erased, and everyone merged into them, out of every list, search, suggestion and preview, also for the owner', () => {
    expect([...erased].filter(([name]) => !RECORDS.includes(name)).map(([name, marks]) => `${name} shows ${marks.join(', ')}`)).toEqual([]);
    expect(RECORDS.filter(name => !erased.has(name))).toEqual([]);
  });
  it('really brings each function in the table to an answer', () => {
    const columns = ['owner', 'noMoney', 'noReach', 'manager', 'nothing'] as const, of = (row: (who: Person) => string) => Object.fromEntries(columns.map(who => [who, row(who)]));
    expect(Object.fromEntries(Object.keys(ROWS).map(name => [name, of(who => letters(away.get(name)?.[who].marks ?? []))]))).toEqual(Object.fromEntries(Object.entries(ROWS).map(([name, row]) => [name, of(who => row[who])])));
  });
  it('has a table that keeps the rules: no sums without money, no contact and no words without reach', () => {
    const broken = Object.entries(ROWS).flatMap(([name, row]) => [
      ...(row.noMoney.includes('$') && !PRICES.includes(name) ? [`${name}: a sum without money`] : []),
      ...(['noReach', 'manager'] as const).filter(who => /[CEWG]/.test(row[who])).map(who => `${name}: contact or words for ${who}`),
      ...(row.noReach.includes('N') && !PAYABLE.includes(name) ? [`${name}: a name without reach`] : []),
    ]);
    expect(broken).toEqual([]);
  });
  it('turns a list away from every function that answered nobody here, or says why it is not asked', () => {
    const open = [...away].filter(([, row]) => !row.owner.answered && [...row.noMoney.refused, ...row.nothing.refused].some(message => !REFUSAL.test(message)));
    expect(open.map(([name]) => name).sort()).toEqual(Object.values(NOT_ASKED).flatMap(names => names.trim().split(/\s+/)).sort());
    // Finished, asked, and nobody but the owner gets an answer: the switches of the team, and a guest's own sign-in and requests as the desk sees them.
    const own = ['visits/access:people', 'visits/access:seeAs', 'visits/access:setPerson', 'visits/access:invite', 'pos/guestAccount:linkStatus', 'pos/guestAccount:removeLink', 'pos/guestPrivacy:requestsForCustomer'];
    expect(own.map(name => `${name} ${PEOPLE.filter(who => away.get(name)?.[who].answered).join(' ')}`)).toEqual(own.map(name => `${name} owner`));
  });
});

it('says the full code of a voucher in one place only: its slip, to people who take payment', () => {
  expect([...saidCode].map(([name, who]) => `${name} ${[...who].sort().join(' ')}`)).toEqual(['pos/vouchers:openSlip book care forms manager noReach owner treat']);
});

describe('the same customer on a day they are here', () => {
  const added = Object.fromEntries(HERE_ROWS.trim().split('\n').map(line => { const [name, ...cells] = line.trim().split(/\s+/); return [name, cells.map(cell => cell.replace('-', ''))]; }));
  it('opens exactly what their row adds, and nothing for someone whose list is empty of money too', () => {
    const measured = [...here].flatMap(([name, row]) => {
      const more = (['noReach', 'book', 'care', 'treat', 'forms', 'manager'] as const).map(who => letters([...row[who].marks].filter(mark => !(ROWS[name] ?? NOTHING)[who].includes(mark[0]))));
      return more.some(Boolean) ? [[name, more]] : [];
    });
    expect(Object.fromEntries(measured)).toEqual(added);
    expect([...here].flatMap(([name, row]) => beyond(ROWS, name, 'nothing', row.nothing.marks))).toEqual([]);
  });
  it('has a table that keeps the rules: contact only with "book"; care notes and every answer only with "care"; standard answers and body maps also with "treat"', () => {
    const broken = Object.entries(added).flatMap(([name, [, , care, treat, forms, none]]) => [
      ...([care, treat, forms, none].some(shown => shown.includes('C')) && !PAPERS.includes(name) ? [`${name}: contact without book`] : []),
      ...(none.includes('W') ? [`${name}: words for a list with neither`] : []),
      ...([treat, forms, none].some(shown => shown.includes('G')) ? [`${name}: a guarded answer without care`] : []),
    ]);
    expect(broken).toEqual([]);
    const words = (column: number) => Object.keys(added).filter(name => added[name][column].includes('W'));
    expect(words(2)).toEqual(['pos/customers:getCustomer', 'pos/guestProfileOptions:forCustomer', 'services/intake:appointmentDetails', 'visits/answers:compare', 'visits/answers:last', 'visits/answers:prepare', 'visits/care:current', 'visits/care:history', 'visits/stay:details', 'visits/visit:open', 'visits/visit:pastBookings', 'visits/warnings:list']);
    expect(words(3)).toEqual(['services/intake:appointmentDetails', 'visits/answers:prepare', 'visits/care:current', 'visits/care:history', 'visits/visit:open', 'visits/visit:pastBookings']);
    // What a filled-in form says, of the forms this switch is for; nothing said when booking.
    expect(words(4)).toEqual(['visits/answers:compare', 'visits/answers:last']);
  });
});

describe('every save, read again before it is undone', () => {
  /**
   * What can bring a customer who is away onto today: found by saving, not by name. Is a function new here? Then it
   * changes when a visit is or who it is for: it needs `requireMoveWithinReach`, `requireVisitReach` or the rule for
   * linking (`exactCustomer`), all in pos/private/customerScope, before its name is added.
   */
  const BRINGS = `
    bookings/commands/createBooking:createBooking bookings/commands/editBooking:editBooking bookings/commands/reopenBooking:reopenBooking
    bookings/commands/updateBooking:updateBooking bookings/guestLinks:linkGuestCustomer services/commands/bookTogether:bookTogether
    services/commands/correctAppointmentStatus:correctAppointmentStatus services/commands/moveTogether:moveTogether
    services/commands/rescheduleAppointment:rescheduleAppointment
    services/commands/setAppointmentAttendee:setAppointmentAttendee services/commands/updateAppointmentStatus:updateAppointmentStatus`.trim().split(/\s+/);
  it('brings the customer here for the owner in just these functions', () => {
    expect([...brings].sort()).toEqual(BRINGS);
  });
  it('never opens them to someone who may open only customers with a visit today, but by their whole phone or email', () => {
    expect([...opened].filter(([, marks]) => marks.size).map(([name]) => name)).toEqual(['bookings/commands/createBooking:createBooking by book']);
  });
});

/** For a reader to judge: these answered someone and showed nothing of the customer, so no table above says anything about them. */
afterAll(() => {
  const silent = [...away].filter(([, row]) => PEOPLE.some(who => row[who].answered) && !PEOPLE.some(who => row[who].marks.size));
  const files = new Map<string, string[]>();
  for (const [name, row] of silent) { const [file, fn] = name.split(':'); files.set(file, [...files.get(file) ?? [], PEOPLE.slice(1).some(who => row[who].answered) ? `${fn}*` : fn]); }
  process.stdout.write(`\n${silent.length} of ${away.size} functions answered without the customer in it (* also for someone with a list):\n${[...files].map(([file, names]) => `  ${file}: ${names.join(', ')}`).join('\n')}\n`);
});
