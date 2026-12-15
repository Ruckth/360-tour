/** Stocktake rules the server enforces and the count screens show. */

/** Reasons for a line counted short, or over. Other needs a note. */
export const COUNT_SHORT_REASONS = ['damaged', 'unrecorded_use', 'expired', 'entry_error', 'other'] as const;
export const COUNT_OVER_REASONS = ['found', 'entry_error', 'other'] as const;
export type CountReason = (typeof COUNT_SHORT_REASONS)[number] | (typeof COUNT_OVER_REASONS)[number];

/** The longest note a line's reason keeps. */
export const COUNT_NOTE_MAX = 500;
/** Items an Items round counts at most. */
export const COUNT_ITEM_LIMIT = 500;
/** Counters a round names at most. */
export const COUNT_MAX_COUNTERS = 20;
/** A branch's recount rule until the owner sets one: a line this many units off needs a recount or a reason. */
export const COUNT_RECOUNT_DEFAULT = 4;
