import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';


const crons = cronJobs();
crons.cron('clean raw marketing after 90 days', '0 3 * * *', internal.marketing.maintenance.cleanRawMarketing, {});
crons.interval('purge expired guest registrations', { minutes: 10 }, internal.bookings.occupantRegistration.purgeExpired, {});
crons.interval('expire unpaid bookings', { hours: 1 }, internal.bookings.maintenance.expirePending, {});
crons.interval('sync OTA calendars', { minutes: 30 }, internal.bookings.calendar.ical.syncAll, {});
crons.interval('clean rate limits', { hours: 1 }, internal.messaging.maintenance.cleanRateLimits, {});
// 03:40 / 03:50 Asia/Bangkok: bounded messaging retention (ignored/coalesced events after 14 days, provider message ids after 30/90).
crons.cron('purge old messaging events', '40 20 * * *', internal.messaging.maintenance.purgeChannelEvents, {});
crons.cron('purge old provider message ids', '50 20 * * *', internal.messaging.maintenance.purgeProviderMessages, {});
crons.interval('clean unattached staff and service photos', { hours: 6 }, internal.services.maintenance.cleanStaffAvatarUploads, {});
crons.interval('clean saves Undo no longer needs', { hours: 1 }, internal.services.maintenance.cleanAppointmentSaves, {});
// 03:30 Asia/Bangkok: guests who waited for a place at the spa, 30 days after the day they wished for.
crons.cron('clean the spa waiting list', '30 20 * * *', internal.services.maintenance.cleanWaiting, {});
crons.interval('clean stay saves Undo no longer needs', { hours: 1 }, internal.bookings.maintenance.cleanStaySaves, {});
crons.interval('expire unpaid service holds', { minutes: 15 }, internal.services.maintenance.expirePendingHolds, {});
crons.interval('clean pending customer displays', { minutes: 10 }, internal.pos.displays.cleanPending, {});
// Reads one sale line and stops when nothing was sold since the last run.
crons.interval('refresh catalog ranking', { hours: 1 }, internal.pos.catalog.refreshRanking, {});
crons.interval('expire pending staff approvals', { minutes: 1 }, internal.pos.staffApprovals.expirePending, {});
// 09:00 Asia/Bangkok, so guests get these in the resort's morning rather than at a deploy-relative time.
crons.cron('queue pre-arrival emails', '0 2 * * *', internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival' });
crons.cron('queue review emails', '0 2 * * *', internal.bookings.maintenance.queueLifecycleEmails, { kind: 'review' });
crons.interval('recover messaging turns', { minutes: 1 }, internal.messaging.worker.recover, {});
// 00:02 Asia/Bangkok, before the nightly jobs that read balances: gift vouchers whose last day was yesterday end, in the ledger too.
// Checkout refuses an ended voucher from midnight on its own, so a late run never lets one be spent.
crons.cron('expire gift vouchers', '2 17 * * *', internal.pos.vouchers.expireVouchers, {});
// 00:15 Asia/Bangkok: queued customer value rows, rows whose held stay ended, and the 100 least recently computed.
crons.cron('refresh customer value', '15 17 * * *', internal.pos.customerValue.refreshNightly, {});
// 00:20 Asia/Bangkok: queued To chase rows, rows whose package or voucher entered the 14-day window or ended, and the 100 least recently computed.
crons.cron('refresh to chase', '20 17 * * *', internal.pos.customerFollowUps.refreshChaseNightly, {});
// 00:30 resort time, after To chase: Marketing's count-only outreach audiences, from the To chase rows.
crons.cron('outreach audiences', '30 17 * * *', internal.pos.customerOutreach.audiencesNightly, {});
crons.interval('purge expired property upload receipts', { minutes: 15 }, internal.catalog.propertyMedia.purgeExpired, {});
// Guest points: earn for stays and services finished in the last 2 days, then end balances past their last day. The last
// 30 days are gone over once a night (01:10 Asia/Bangkok); a change to a sale or a guest is queued when it happens.
crons.interval('guest points', { hours: 1 }, internal.pos.loyalty.sweep, { phase: 'stays', cursor: null });
crons.cron('guest points, last 30 days', '10 18 * * *', internal.pos.loyalty.sweep, { phase: 'stays', cursor: null, full: true });
// Safety nets for schedules each row already sets (W1a, W2a). Each reads only rows its switch let in.
crons.interval('close due transfer checks', { minutes: 15 }, internal.bookings.transferChecks.closeDueChecks, {});
// 10:30 Asia/Bangkok.
crons.cron('purge expired trip links', '30 3 * * *', internal.bookings.trip.purgeExpiredTripLinks, {});
crons.interval('sweep trip link deliveries', { minutes: 30 }, internal.bookings.tripRecovery.sweepDeliveries, {});
// Wave 2 safety nets (WIRE-2a). Each restarts work whose own schedule was lost, in bounded batches, and idles on empty tables.
crons.interval('sweep online bill payments', { minutes: 10 }, internal.pos.onlinePayments.sweep, {});
// 10:45 Asia/Bangkok.
crons.cron('purge expired pay links', '45 3 * * *', internal.pos.guestPay.purgeExpiredPayGrants, {});
// 10:55 Asia/Bangkok.
crons.cron('purge expired receipt links', '55 3 * * *', internal.pos.receiptLinks.purgeExpired, {});
// Messages to guests with a set time (notifications). Until the owner presses Start, a tick reads one settings row and stops.
crons.interval('send due notifications', { minutes: 10 }, internal.notifications.run.tick, {});
// 09:00 Asia/Bangkok. On the morning after a month or a partner payout run ends, the owners who asked for it hear that it is ready.
crons.cron('tell owners a month is ready', '0 2 * * *', internal.notifications.staff.monthEnd, {});
// Where our WhatsApp texts stand at Meta. Idle until the owner sent them for approval.
crons.interval('read WhatsApp texts', { hours: 1 }, internal.notifications.whatsapp.readTexts, {});
// 03:55 Asia/Bangkok.
crons.cron('purge old WhatsApp sends', '55 20 * * *', internal.notifications.whatsapp.purge, {});
crons.interval('sweep guest email deliveries', { minutes: 30 }, internal.bookings.guestEmailDelivery.sweep, {});
// Completed referred sales go on hold; held money past its release date becomes payable. Idle while the programme is off.
crons.interval('affiliate release', { hours: 1 }, internal.marketing.referralLedger.release, { phase: 'complete', cursor: null });
// 00:10 resort time. On the day after a payout period ends, each partner's payable lines close into a statement.
crons.cron('affiliate statements', '10 17 * * *', internal.marketing.statements.close, { cursor: null });
// 08:00 Asia/Bangkok. The morning stock digest: one per active branch and Bangkok day, only when there is something to report.
crons.cron('stock morning digest', '0 1 * * *', internal.commerce.stockDigest.start, {});
// 00:05 resort time. Staff pay metric snapshots: the current month, and last month (final from the 3rd). Idle while staff pay is off.
crons.cron('staff pay metrics', '5 17 * * *', internal.services.pay.metricSnapshots.run, { step: 'start', cursor: null, runAt: 0 });
// 00:20 resort time. Monthly level-up and step-down evaluation once last month's snapshots are final (from the 3rd). Idle while staff pay is off.
crons.cron('staff pay levels', '20 17 * * *', internal.services.pay.levels.evaluate, { cursor: null });
// 00:25 resort time. Repair missed commission events from the previous 48 hours.
crons.cron('staff pay reconcile', '25 17 * * *', internal.services.pay.commission.sweep, { phase: 'orders', cursor: null, since: 0 });
// 01:20 Asia/Bangkok. Papers: makes receipt copies and credit notes that are missing, and notes the ones it can't make.
crons.cron('check papers', '20 18 * * *', internal.pos.paperJobs.check, {});
// Customer visit page. Each idles on empty tables. 01:30, 01:40 and 01:50 Asia/Bangkok.
crons.cron('empty the customer files bin', '30 18 * * *', internal.visits.fileCleanup.purgeBin, {});
crons.cron('clean unfinished customer uploads', '40 18 * * *', internal.visits.fileCleanup.purgeUploads, {});
crons.cron('purge expired result links', '50 18 * * *', internal.visits.linkCleanup.purgeExpired, {});
crons.interval('resume stopped customer erasures', { minutes: 10 }, internal.visits.erasureJob.resumeStale, {});
// 02:20 Asia/Bangkok.
crons.cron('forget hashes of changed records', '20 19 * * *', internal.visits.erasureJob.forgetMarks, { cursor: null });
// 02:30 Asia/Bangkok. Report rows: starts the fill if it never finished, else compares recent and some older sales with their records.
crons.cron('check report rows', '30 19 * * *', internal.marketing.reportRows.check, {});
export default crons;
