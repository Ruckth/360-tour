import type { TourReviewSnippet } from './reviews';

/**
 * Short guest quotes pinned inside the 360 tours, per villa. The sample reviews, ratings and
 * "Superhost" claims that used to live here were retired with the staff-typed reviews (W9).
 */
const tourSnippetsByProperty: Record<string, TourReviewSnippet[]> = {
	'pool-villa': [
		{
			id: 'pv-ts1',
			roomId: 'pv-pool',
			position: [200, 60, 250],
			quote: 'The infinity pool at sunrise is absolutely magical!',
			authorName: 'Sophie L.',
			authorCity: 'Paris',
			rating: 5
		},
		{
			id: 'pv-ts2',
			roomId: 'pv-living',
			position: [-200, 80, 250],
			quote: 'Open-plan living feels incredibly luxurious.',
			authorName: 'James C.',
			authorCity: 'Singapore',
			rating: 5
		}
	],
	'garden-suite': [
		{
			id: 'gs-ts1',
			roomId: 'gs-lounge',
			position: [180, 70, -200],
			quote: 'Such a peaceful retreat surrounded by nature.',
			authorName: 'Anna M.',
			authorCity: 'Berlin',
			rating: 5
		},
		{
			id: 'gs-ts2',
			roomId: 'gs-dining',
			position: [-180, 60, 220],
			quote: 'Breakfast on the terrace was our favourite part!',
			authorName: 'David K.',
			authorCity: 'Seoul',
			rating: 5
		}
	],
	'penthouse': [
		{
			id: 'ph-ts1',
			roomId: 'ph-bedroom',
			position: [220, 80, -180],
			quote: 'The morning light through the tall windows is beautiful.',
			authorName: 'Charlotte W.',
			authorCity: 'London',
			rating: 5
		}
	]
};

export function getTourSnippetsByPropertyId(propertyId: string): TourReviewSnippet[] {
	return tourSnippetsByProperty[propertyId] ?? [];
}
