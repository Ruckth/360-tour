#!/usr/bin/env node
// Easy switch to inspect, pause, or resume Vercel Production auto-deploy on `main` via vercel.json.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {'status' | 'pause' | 'resume'} ToggleAction
 * @typedef {{ action: ToggleAction, pr: boolean, help: boolean }} ToggleOptions
 */

const USAGE = [
	'Usage: node scripts/prod-deploy-toggle.mjs <status|pause|resume> [--pr]',
	'',
	'  status          Show whether Production auto-deploy on main is ON or PAUSED',
	'  pause           Set vercel.json git.deploymentEnabled.main = false (PR Previews keep building)',
	'  resume          Set vercel.json git.deploymentEnabled.main = true (merges to main auto-deploy)',
	'  --pr            Apply on a fresh branch from origin/main in a temp worktree and open a PR',
].join('\n');

/** @param {string[]} argv @returns {ToggleOptions} */
export function parseToggleArgs(argv) {
	if (argv.includes('--help') || argv.includes('-h')) return { action: 'status', pr: false, help: true };
	let action = /** @type {ToggleAction | null} */ (null);
	let pr = false;
	for (const arg of argv) {
		if (arg === '--pr') {
			pr = true;
		} else if ((arg === 'status' || arg === 'pause' || arg === 'resume') && !action) {
			action = arg;
		} else {
			throw new Error(`Unexpected argument "${arg}".\n\n${USAGE}`);
		}
	}
	if (!action) throw new Error(`Missing command.\n\n${USAGE}`);
	if (action === 'status' && pr) throw new Error('--pr can only be used with pause or resume.');
	return { action, pr, help: false };
}

/** @param {string} raw @returns {boolean} */
export function isProdAutoDeployEnabled(raw) {
	const parsed = JSON.parse(raw);
	return parsed?.git?.deploymentEnabled?.main !== false;
}

/**
 * @param {string} raw
 * @param {boolean} enabled
 * @returns {{ content: string, changed: boolean }}
 */
export function updateVercelAutoDeploy(raw, enabled) {
	const parsed = JSON.parse(raw);
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('vercel.json must contain a JSON object');
	}
	const prev = parsed?.git?.deploymentEnabled?.main;
	const next = {
		...parsed,
		git: {
			...(parsed.git && typeof parsed.git === 'object' ? parsed.git : {}),
			deploymentEnabled: {
				...(parsed.git?.deploymentEnabled && typeof parsed.git.deploymentEnabled === 'object'
					? parsed.git.deploymentEnabled
					: {}),
				main: enabled,
			},
		},
	};
	const content = `${JSON.stringify(next, null, '\t')}\n`;
	return { content, changed: prev !== enabled };
}

/** @param {boolean} enabled */
export const formatToggleState = (enabled) =>
	enabled ? 'ON (auto-deploy on main enabled)' : 'PAUSED (main auto-deploy disabled; Previews still build)';

/**
 * @param {boolean} localEnabled
 * @param {boolean | null} originMainEnabled
 */
export function formatStatus(localEnabled, originMainEnabled) {
	const lines = [`Local vercel.json:       ${formatToggleState(localEnabled)}`];
	if (originMainEnabled !== null) {
		lines.push(`origin/main vercel.json: ${formatToggleState(originMainEnabled)}`);
	}
	return lines.join('\n');
}

/** @param {string} cmd @param {string[]} args @param {string} cwd */
function run(cmd, args, cwd) {
	return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** @param {string} root */
function readOriginMainVercel(root) {
	try {
		return run('git', ['show', 'origin/main:vercel.json'], root);
	} catch {
		return null;
	}
}

/** @param {string} root @param {boolean} enabled */
async function openTogglePr(root, enabled) {
	const verb = enabled ? 'resume' : 'pause';
	run('git', ['fetch', 'origin', 'main'], root);
	const current = readOriginMainVercel(root);
	if (!current) throw new Error('Could not read origin/main:vercel.json');
	const { content, changed } = updateVercelAutoDeploy(current, enabled);
	if (!changed) {
		console.log(`origin/main is already ${formatToggleState(enabled)}. No PR needed.`);
		return;
	}
	const stamp = new Date().toISOString().replaceAll(/[-:T.Z]/g, '').slice(0, 14);
	const branch = `chore/prod-auto-deploy-${verb}-${stamp}`;
	const worktree = await fs.mkdtemp(path.join(os.tmpdir(), '360-prod-toggle-'));
	try {
		run('git', ['worktree', 'add', '-b', branch, worktree, 'origin/main'], root);
		await fs.writeFile(path.join(worktree, 'vercel.json'), content, 'utf8');
		const title = enabled ? 'Resume Production auto-deploy on main' : 'Pause Production auto-deploy on main';
		const body = enabled
			? 'Sets `git.deploymentEnabled.main` to `true` in `vercel.json` so merges to `main` automatically deploy to Vercel Production.'
			: 'Sets `git.deploymentEnabled.main` to `false` in `vercel.json` to pause automatic Production deploys on `main`. PR Previews keep building. Remember `prod-drift.yml` alerts after 3 days.';
		run('git', ['add', 'vercel.json'], worktree);
		run('git', ['commit', '-m', title], worktree);
		run('git', ['push', '-u', 'origin', branch], worktree);
		const prUrl = run('gh', ['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body', body], worktree);
		console.log(`Opened PR: ${prUrl}`);
	} finally {
		try {
			run('git', ['worktree', 'remove', '--force', worktree], root);
		} catch {
			await fs.rm(worktree, { recursive: true, force: true });
		}
	}
}

async function main() {
	const options = parseToggleArgs(process.argv.slice(2));
	if (options.help) {
		console.log(USAGE);
		return;
	}
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
	const vercelPath = path.join(root, 'vercel.json');
	if (options.action === 'status') {
		const localRaw = await fs.readFile(vercelPath, 'utf8');
		const originRaw = readOriginMainVercel(root);
		console.log(formatStatus(isProdAutoDeployEnabled(localRaw), originRaw ? isProdAutoDeployEnabled(originRaw) : null));
		return;
	}
	const enabled = options.action === 'resume';
	if (options.pr) {
		await openTogglePr(root, enabled);
		return;
	}
	const raw = await fs.readFile(vercelPath, 'utf8');
	const { content, changed } = updateVercelAutoDeploy(raw, enabled);
	if (!changed) {
		console.log(`vercel.json is already ${formatToggleState(enabled)}.`);
		return;
	}
	await fs.writeFile(vercelPath, content, 'utf8');
	console.log(`Updated vercel.json: ${formatToggleState(enabled)}.`);
	console.log('Commit and merge via PR to apply on main (or pass --pr to open the PR automatically).');
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	});
}
