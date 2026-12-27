import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import type { App } from '../../../shared/notifications/types';
import type { Content } from '../content';
import type { Person } from '../people';

type Answer<Yes> = Yes & { ok: true } | { ok: false; code: string };

/** One app the engine can send through. A new one is one file and one line in index.ts. */
export type AppAdapter = {
	id: App;
	/** It tells us later whether a message arrived, by calling `finishTry` again. Without it, sent is all we ever know. */
	tells: boolean;
	/** Set up on this deployment: keys, sender, approved texts. */
	ready(ctx: QueryCtx): Promise<Answer<object> & { /** When it is not: the Convex variables still to set, for the owner. Names only. */ keys?: string[] }>;
	/** Whether this person can be reached here with this message, in the job's language. */
	reach(ctx: QueryCtx, job: Doc<'notificationJobs'>, person: Person): Promise<Answer<{ to: string }>>;
	/**
	 * Starts one try, the last of `job.tries`. The call to the provider runs in an action and reports back with
	 * `finishTry`. A code: this app can't say what the message says, so nothing was started and the next app does.
	 */
	start(ctx: MutationCtx, job: Doc<'notificationJobs'>, to: string, content: Content): Promise<void | { code: string }>;
};
