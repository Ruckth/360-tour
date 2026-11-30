import { adminQuery, adminMutation, type MutationCtx } from '../auth/model';
import type { Id } from '../_generated/dataModel';
import { v, type Infer } from 'convex/values';
import { adjustReviewStats } from './reviewStats';
import { amount, imageUrl, required } from '../shared/validation';
import { scheduleVillaInvalidation, villaInvalidationEnabled } from './private/villaInvalidation';

// Review changes and their exact aggregate commit in the same transaction.

const reviewInput = v.object({
	authorName: v.string(),
	authorCity: v.string(),
	authorCountry: v.string(),
	rating: v.number(),
	title: v.string(),
	body: v.string(),
	date: v.string(),
	verified: v.boolean(),
	photos: v.optional(v.array(v.string()))
});

function reviewDate(value: string): string {
	const date = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
		throw new Error('Review date must be YYYY-MM-DD');
	}
	return date;
}

function clean(args: Infer<typeof reviewInput>) {
	const photos = (args.photos ?? []).map((photo) => photo.trim()).filter(Boolean);
	if (photos.length > 10) throw new Error('A review can have at most 10 photos');
	return {
		authorName: required(args.authorName, 'Guest name'),
		authorCity: args.authorCity.trim(),
		authorCountry: args.authorCountry.trim(),
		rating: amount(args.rating, 'Rating', { integer: true, min: 1, max: 5 }),
		title: args.title.trim(),
		body: required(args.body, 'Review text'),
		date: reviewDate(args.date),
		verified: args.verified,
		photos: photos.map(imageUrl)
	};
}

async function invalidateReviewVilla(ctx: MutationCtx, propertyId: Id<'properties'>) {
	if (!villaInvalidationEnabled()) return;
	const property = await ctx.db.get(propertyId);
	if (property?.status === 'active') await scheduleVillaInvalidation(ctx, property.slug);
}

export const list = adminQuery({
	args: { propertyId: v.id('properties') },
	handler: async (ctx, args) => {
		const reviews = await ctx.db
			.query('reviews')
			.withIndex('by_property', (q) => q.eq('propertyId', args.propertyId))
			.take(500);
		const summary = await ctx.db
			.query('reviewStats')
			.withIndex('by_property', (q) => q.eq('propertyId', args.propertyId))
			.first();
		return {
			// Catalog fields only: a review's customer link is Customers data (company-wide staff, pos/customerLinks).
			reviews: reviews.sort((a, b) => b.date.localeCompare(a.date)).map(review => ({
				_id: review._id, _creationTime: review._creationTime, propertyId: review.propertyId, authorName: review.authorName, authorCity: review.authorCity,
				authorCountry: review.authorCountry, authorAvatarUrl: review.authorAvatarUrl, rating: review.rating, title: review.title, body: review.body,
				date: review.date, verified: review.verified, photos: review.photos,
			})),
			summary: summary ? { overallRating: summary.overallRating, totalReviews: summary.totalReviews } : null
		};
	}
});

export const create = adminMutation({
	args: { propertyId: v.id('properties'), ...reviewInput.fields },
	handler: async (ctx, { propertyId, ...fields }) => {
		const property = await ctx.db.get(propertyId);
		if (!property) throw new Error('Property not found');
		const fieldsToSave = clean(fields);
        await adjustReviewStats(ctx, propertyId, 1, fieldsToSave.rating);
        const reviewId = await ctx.db.insert('reviews', { propertyId, authorAvatarUrl: '', ...fieldsToSave });
		if (property.status === 'active') await scheduleVillaInvalidation(ctx, property.slug);
		return reviewId;
	}
});

export const update = adminMutation({
	args: { reviewId: v.id('reviews'), ...reviewInput.fields },
	handler: async (ctx, { reviewId, ...fields }) => {
		const review = await ctx.db.get(reviewId);
		if (!review) throw new Error('Review not found');
		const next = clean(fields);
        await adjustReviewStats(ctx, review.propertyId, 0, next.rating - review.rating);
        await ctx.db.patch(reviewId, next);
		await invalidateReviewVilla(ctx, review.propertyId);
	}
});

export const remove = adminMutation({
	args: { reviewId: v.id('reviews') },
	handler: async (ctx, args) => {
		const review = await ctx.db.get(args.reviewId);
		if (!review) return;
		await adjustReviewStats(ctx, review.propertyId, -1, -review.rating);
        await ctx.db.delete(review._id);
		await invalidateReviewVilla(ctx, review.propertyId);
	}
});
