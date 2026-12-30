/** Who staff messages go to, read again every time: somebody who left gets nothing. */
import type { Doc, Id } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { actorOfGrant } from '../../../auth/model';
import { newestLink, samePerson } from './links';

type Read = Pick<QueryCtx, 'db'>;

export type Recipient = {
	/** The one name for this person, also when they are both team member and therapist. */
	ref: string;
	/** Every way the owner may have chosen them. */
	refs: string[];
	name: string;
	/** An owner of the resort. */
	owner: boolean;
	email?: string;
	line?: Doc<'lineLinks'>;
	staffId?: Id<'staff'>;
	locale: 'en' | 'th';
};

const grantByToken = (ctx: Read, token: string) => ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', (q) => q.eq('tokenIdentifier', token)).first();

async function person(ctx: Read, grant: Doc<'staffGrants'> | null, staff: Doc<'staff'> | null): Promise<Recipient> {
	const refs = [...(grant ? [`staffGrant:${grant._id}`] : []), ...(staff ? [`staff:${staff._id}`] : [])];
	const line = await newestLink(ctx, await samePerson(ctx, grant ? { ownerType: 'staffGrant', ownerId: grant._id } : { ownerType: 'staff', ownerId: staff!._id }));
	return {
		ref: refs[0], refs, name: grant?.displayName || staff?.name || grant?.email || '', owner: grant?.role === 'owner', ...(grant ? { email: grant.email } : {}),
		...(line ? { line } : {}), ...(staff?.status === 'active' ? { staffId: staff._id } : {}), locale: line?.language ?? 'en',
	};
}

/**
 * The person behind a choice; null when they left: access removed, or archived. An owner who no longer
 * works as a therapist is still the owner.
 */
export async function recipient(ctx: Read, ref: string): Promise<Recipient | null> {
	const [type, id] = ref.split(':');
	if (type === 'staffGrant') {
		const grantId = ctx.db.normalizeId('staffGrants', id ?? ''), grant = grantId ? await ctx.db.get(grantId) : null;
		if (!grant?.tokenIdentifier) return null;
		const identity = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', (q) => q.eq('tokenIdentifier', grant.tokenIdentifier!)).first();
		const staff = identity ? await ctx.db.get(identity.staffId) : null;
		if (staff?.status === 'archived' && grant.role !== 'owner') return null;
		return await person(ctx, grant, staff?.status === 'active' ? staff : null);
	}
	const staffId = type === 'staff' ? ctx.db.normalizeId('staff', id ?? '') : null, staff = staffId ? await ctx.db.get(staffId) : null;
	if (staff?.status !== 'active') return null;
	const identity = await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', (q) => q.eq('staffId', staff._id)).first();
	const grant = identity ? await grantByToken(ctx, identity.tokenIdentifier) : null;
	// A sign-in nobody holds any more: their access was taken away.
	if (identity && !grant) return null;
	return await person(ctx, grant, staff);
}

/**
 * The people the owner chose who are still here, each once. `ownWords`: each gets different words (their
 * own work), so two who share a chat both get one.
 */
export async function chosen(ctx: Read, people: readonly string[] | undefined, { ownWords = false } = {}): Promise<Recipient[]> {
	const found = new Map<string, Recipient>(), seen = new Set<string>();
	for (const ref of people ?? []) {
		const one = await recipient(ctx, ref);
		if (!one || found.has(one.ref)) continue;
		// One LINE chat or one inbox is one person, however they were entered.
		const reach = ownWords ? [] : [one.line?.lineUserId, one.email].filter((key) => key !== undefined);
		if (reach.length && reach.every((key) => seen.has(key))) continue;
		for (const key of reach) seen.add(key);
		found.set(one.ref, one);
	}
	return [...found.values()];
}

/** What this person may do as staff now; null for someone without a staff sign-in. */
async function actorOf(ctx: QueryCtx, ref: string) {
	const [type, id] = ref.split(':');
	const grantId = type === 'staffGrant' ? ctx.db.normalizeId('staffGrants', id ?? '') : null;
	return grantId ? (await actorOfGrant(ctx, grantId))?.actor ?? null : null;
}

/** Which desk messages can be for them. */
export async function deskRights(ctx: QueryCtx, ref: string) {
	const can = (await actorOf(ctx, ref))?.capabilities;
	return { checkout: can?.checkout === true, approve: can?.approve === true };
}

/** Whether they can open and answer this transfer. */
export async function mayAnswer(ctx: QueryCtx, ref: string, check: Pick<Doc<'guestTransferChecks'>, 'branchId'>) {
	const actor = await actorOf(ctx, ref);
	return !!actor?.capabilities.checkout && (actor.companyScope || actor.branchIds.includes(check.branchId));
}

/** Whether they can decide this request: somebody else's, in their branch. The approvals page asks again. */
export async function mayApprove(ctx: QueryCtx, ref: string, request: Doc<'staffApprovalRequests'>) {
	const actor = await actorOf(ctx, ref);
	if (!actor?.capabilities.approve || actor.email === request.requesterEmail || actor.tokenIdentifier === request.requesterTokenIdentifier) return false;
	const branchId = request.kind === 'adjustment' ? undefined : request.stockBranchId;
	return actor.companyScope || !branchId || actor.branchIds.includes(branchId);
}

export const isChosen = (one: Recipient, people: readonly string[] | undefined) => one.refs.some((ref) => people?.includes(ref));
