import { graphUrl, requestJson } from '../../../messaging/model';
import { runtimeEnv } from '../../../lib/env';
import { sendCode } from './codes';
import type { WhatsappKeys } from './setup';
import { ALL_TEXTS, approvalRequest, isTextLanguage, ourWording, textByName, textName, textState, type TextState } from './template';
import type { TextLanguage } from './texts';

/** Our texts at Meta: reading where they stand and asking for approval. Meta's own words never leave this file, only codes. */
export type TextRow = { name: string; language: TextLanguage; state: TextState; code?: string; wording: string };
type Failed = { ok: false; code: string };

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const whole = (value: unknown) => typeof value === 'number' && Number.isInteger(value) ? value : undefined;
/** 100 to a page: far more than an account has. */
const PAGES = 20;
const address = (keys: WhatsappKeys) => graphUrl('whatsapp', runtimeEnv(), `${keys.account}/message_templates`);

/** Every text of ours that Meta has, compared with the app's own. */
export async function readTemplates(keys: WhatsappKeys, site: string | null): Promise<{ ok: true; rows: TextRow[] } | Failed> {
	const rows: TextRow[] = [], url = new URL(address(keys));
	// `rejected_reason` isn't on Meta's page about lists: without it, a refusal has no reason, and the rest still works.
	let fields = 'name,language,status,category,parameter_format,components,rejected_reason';
	url.search = new URLSearchParams({ fields, limit: '100' }).toString();
	for (let page = 0; page < PAGES; page++) {
		let answer;
		try { answer = await requestJson(url, keys.token, undefined, { timeoutMs: 15_000 }); } catch { return { ok: false, code: 'no_answer' }; }
		const body = object(answer.body), error = whole(object(body.error).code);
		if (!answer.ok && error === 100 && fields.includes('rejected_reason')) {
			fields = fields.replace(',rejected_reason', '');
			url.searchParams.set('fields', fields);
			continue;
		}
		if (!answer.ok || !Array.isArray(body.data)) return { ok: false, code: answer.ok ? 'no_answer' : sendCode(error, answer.status) };
		for (const template of body.data.map(object)) {
			const name = String(template.name), language = String(template.language), id = textByName(name);
			if (id && isTextLanguage(language)) rows.push({ name, language, ...textState(template, id, language, site), wording: ourWording(id, language, site) ?? '' });
		}
		const paging = object(body.paging), after = object(paging.cursors).after;
		if (!paging.next || typeof after !== 'string') return { ok: true, rows };
		url.searchParams.set('after', after);
	}
	return { ok: false, code: 'no_answer' };
}

/** Meta already has a text with this name and language. */
const EXISTS = 2388024;
/** Asks for approval of every text Meta doesn't have yet. Stops at the first answer that would hold for the rest too. */
export async function askForTexts(keys: WhatsappKeys, site: string | null, known: readonly TextRow[], save: (row: TextRow) => Promise<void>): Promise<{ ok: true } | Failed> {
	const has = new Set(known.map((row) => `${row.name} ${row.language}`));
	for (const { id, language } of ALL_TEXTS) {
		const request = approvalRequest(id, language, site), wording = ourWording(id, language, site), name = textName(id);
		if (!request || wording === null || has.has(`${name} ${language}`)) continue;
		let answer;
		// No answer: it may have arrived. The next reading says so, and pressing again asks only for what is missing.
		try { answer = await requestJson(address(keys), keys.token, request, { timeoutMs: 20_000 }); } catch { return { ok: false, code: 'no_answer' }; }
		const body = object(answer.body), error = object(body.error), code = whole(error.code), subcode = whole(error.error_subcode);
		if (answer.ok) await save({ name, language, ...textState({ ...request, status: body.status ?? 'PENDING', category: body.category ?? 'UTILITY' }, id, language, site), wording });
		else if (subcode === EXISTS) await save({ name, language, state: 'waiting', wording });
		else {
			const why = sendCode(code, answer.status);
			if (answer.status >= 500 || why === 'no_access' || why === 'busy' || why === 'account_problem') return { ok: false, code: why };
			await save({ name, language, state: 'refused', code: `meta_${subcode ?? code ?? answer.status}`, wording });
		}
	}
	return { ok: true };
}
