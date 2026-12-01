export interface ReviewAuthor {
	name: string;
	city: string;
	country: string;
	avatarUrl: string;
}

export interface Review {
	id: string;
	propertyId: string;
	author: ReviewAuthor;
	rating: number;
	title: string;
	body: string;
	date: string;
	verified: boolean;
	photos?: string[];
}

export interface TourReviewSnippet {
	id: string;
	roomId: string;
	position: [number, number, number];
	quote: string;
	authorName: string;
	authorCity: string;
	rating: number;
}
