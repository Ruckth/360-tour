/**
 * A doctor's "gentle only" (or stop) warning: nothing firmer than gentle is chosen while it runs. Takes a
 * form's choice ("Gentle") or a stored pressure ("gentle"). The server side is visits/model gentleRuns.
 */
export const pressureAllowed = (choice: string, gentle: boolean) => !gentle || choice.toLowerCase() === 'gentle';
/** A pressure firmer than that. "Discuss on arrival" and the like are no pressure. */
export const tooFirm = (choice: unknown, gentle: boolean) => gentle && typeof choice === 'string' && /^(medium|firm)$/i.test(choice);
