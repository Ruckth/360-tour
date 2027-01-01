import { v, type Infer } from 'convex/values';

/** A guest's booking message as a picture card on LINE, kept with the message until it has gone out. */
export const lineCardValidator = v.object({
	/** A picture of the villa, as we keep it. Its signed address is made when it goes out. */
	photo: v.string(),
	title: v.string(),
	facts: v.array(v.object({ text: v.string(), large: v.optional(v.literal(true)) })),
	buttons: v.array(v.object({ label: v.string(), url: v.string() })),
});
export type LineCard = Infer<typeof lineCardValidator>;

/** The green of the buttons on our cards in LINE. */
export const LINE_CARD_GREEN = '#16756C';
