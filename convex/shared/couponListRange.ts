import { addDays } from './dates';

// The marketing lists' results window. Identical to builder B's `listResultsRange`
// (convex/shared/marketingResults.ts); the two are deduplicated when the branches meet.

/** Days in a list's results window. */
export const LIST_RESULT_DAYS = 30;

/**
 * The 30 full days before `today` (YYYY-MM-DD, Asia/Bangkok): today−30 … yesterday, the same
 * range as the Dashboard's "Last 30 days" (report-model `presetRange("last30")`).
 */
export function listResultsRange(today: string): { from: string; to: string } {
	return { from: addDays(today, -LIST_RESULT_DAYS), to: addDays(today, -1) };
}
