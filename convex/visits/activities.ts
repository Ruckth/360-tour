import { v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { customerMutation, customerQuery, worksAtResort } from '../auth/model';
import { refuse } from '../shared/refuse';
import { stayToday } from '../shared/customerToday';
import { resortDayRange } from '../shared/time';
import { activityByKey, activityConfig, activityFields, activityForService, STAY_ACTIVITY } from '../shared/visitActivities';
import { builtInActivity, checkActivity, newSettingsKey, serviceClash, activityRow } from './private/editSettings';
import { requireCustomerSubject } from './model';
import { readActivities } from './private/settings';

/** Settings › Activities. readActivities (visits/model) gives the list the rest of the page works from. */

const listResult = v.array(activityConfig);

/** Every activity as it works now. Archived ones only for people with `setup`. */
export const list = customerQuery({
  permission: 'any',
  args: {},
  returns: listResult,
  handler: async ctx => {
    const activities = await readActivities(ctx);
    return ctx.customerStaff.permissions.includes('setup') ? activities : activities.filter(activity => !activity.archived);
  },
});

/** Services looked at by the editor; more than a resort sells. */
const SERVICE_ROWS = 300;
/** Today's and recent bookings looked at for "See it with …". */
const EXAMPLE_ROWS = 200;

const optionsResult = v.object({
  services: v.array(v.object({ id: v.id('services'), name: v.string(), active: v.boolean() })),
  /** A customer whose page uses the activity, one today first. */
  examples: v.array(v.object({ activityKey: v.string(), customerId: v.id('customers'), name: v.string() })),
});

/** What the editor offers: the services, and whom to look at each activity with. */
export const options = customerQuery({
  permission: 'setup',
  args: {},
  returns: optionsResult,
  handler: async ctx => {
    const actor = ctx.customerStaff;
    const [rows, activities] = await Promise.all([ctx.db.query('services').take(SERVICE_ROWS), readActivities(ctx)]);
    const services = new Map(rows.map(service => [service._id, service]));
    // eslint-disable-next-line convex-queries/no-clock -- access: examples only from visits this person may open today
    const day = resortDayRange();
    const [today, past, stays] = await Promise.all([
      ctx.db.query('appointments').withIndex('by_start', q => q.gte('start', day.start).lt('start', day.end)).take(EXAMPLE_ROWS),
      actor.permissions.includes('openAll')
        ? ctx.db.query('appointments').withIndex('by_start', q => q.lt('start', day.start)).order('desc').take(EXAMPLE_ROWS) : [],
      ctx.db.query('bookings').withIndex('by_checkOut', q => q.gte('checkOut', day.date)).take(EXAMPLE_ROWS),
    ]);
    const found = new Map<string, { activityKey: string; customerId: Id<'customers'>; name: string }>();
    // Outside the resort branch nobody is open without `openAll`: don't try each booking in turn.
    const anyone = actor.permissions.includes('openAll') || await worksAtResort(ctx, actor);
    async function offer(activityKey: string, customerId: Id<'customers'> | undefined) {
      if (!anyone || !customerId || found.has(activityKey)) return;
      // The rule for opening them (branch and today): never a name the person may not open.
      const customer = await requireCustomerSubject(ctx, 'setup', customerId).then(subject => subject.customer, () => null);
      if (!customer) return;
      found.set(activityKey, { activityKey, customerId: customer._id, name: customer.name });
    }
    for (const appointment of [...today, ...past]) {
      if (appointment.status === 'cancelled' || appointment.status === 'no_show') continue;
      const service = services.get(appointment.serviceId);
      if (service) await offer(activityForService(activities, service).key, appointment.attendeeId);
    }
    for (const booking of stays) {
      if (stayToday(booking, day.date)) await offer(activityByKey(activities, STAY_ACTIVITY).key, booking.customerId);
    }
    return { services: rows.map(service => ({ id: service._id, name: service.name, active: service.status === 'active' })), examples: [...found.values()] };
  },
});

const saveResult = v.object({ key: v.string(), revision: v.number() });
/** Saves an activity; `key` null makes a new one. `expectedRevision` 0 = the built-in one, not saved yet. */
export const save = customerMutation({
  permission: 'setup',
  args: { key: v.union(v.string(), v.null()), expectedRevision: v.number(), activity: v.object(activityFields) },
  returns: saveResult,
  handler: async (ctx, args) => {
    const key = args.key ?? newSettingsKey('act');
    const row = args.key === null ? null : await activityRow(ctx, key);
    if ((row?.revision ?? 0) !== args.expectedRevision) refuse('settings_changed', 'Someone else changed this activity. Check it and save again.');
    const fields = await checkActivity(ctx, args.key, args.activity);
    const revision = args.expectedRevision + 1, meta = { revision, updatedAt: Date.now(), updatedBy: ctx.customerStaff.email };
    if (row) await ctx.db.patch(row._id, { ...fields, ...meta });
    else await ctx.db.insert('visitActivities', { key, ...fields, ...meta });
    return { key, revision };
  },
});

const archiveResult = v.object({ revision: v.number() });
/** Hides an added activity, or brings it back. Its visits and their records stay as they are. */
export const archive = customerMutation({
  permission: 'setup',
  args: { key: v.string(), expectedRevision: v.number(), archived: v.boolean() },
  returns: archiveResult,
  handler: async (ctx, args) => {
    if (builtInActivity(args.key)) refuse('built_in', 'Built-in activities stay. Switch off their steps or cards instead.');
    const row = await activityRow(ctx, args.key);
    if (!row) refuse('not_found', 'This activity is no longer there.');
    if (row.revision !== args.expectedRevision) refuse('settings_changed', 'Someone else changed this activity. Check it and try again.');
    if (!args.archived) {
      const clash = serviceClash(await readActivities(ctx), args.key, row.serviceIds);
      if (clash) refuse('service_taken', `One of its services is now in “${clash.name}”. Take it out there first.`);
    }
    const revision = row.revision + 1;
    await ctx.db.patch(row._id, { archivedAt: args.archived ? Date.now() : undefined, revision, updatedAt: Date.now(), updatedBy: ctx.customerStaff.email });
    return { revision };
  },
});
