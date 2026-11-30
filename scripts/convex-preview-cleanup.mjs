#!/usr/bin/env node
// Deletes Convex Preview deployments of finished branches; run by .github/workflows/convex-preview-cleanup.yml.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { previewBranchAllowed, previewDashboardTarget, previewKeyPattern, protectedDeployments } from './preview-build.mjs';
import { createPrivateOutput } from './local-integration-config.mjs';

export const team = 'rugby-personal-2026', project = '360-tour', projectId = 1942094, maxBranches = 40;
const hour = 3600000, day = 24 * hour;

/**
 * @typedef {{headRefName: string, headRepository: string, closedAt?: string | null}} Pull
 * @typedef {{event: 'closed' | 'deleted' | 'manual' | 'sweep', repository: string, defaultBranch: string, branch?: string, headRepository?: string, open: Pull[], closed: Pull[], branches: {name: string, committedAt: string}[], now: number}} CleanupInput
 * @typedef {{branch: string, reason: string}} PlannedBranch
 * @typedef {{cli: (args: string[]) => Promise<{code: number, stdout: string, stderr: string}>, api: (method: 'GET' | 'POST', route: string) => Promise<{status: number, body: {deploymentType?: unknown, projectId?: unknown, code?: unknown} | null}>, dryRun: boolean, log: (line: string) => void}} CleanupIo
 */

/** Pure planner. Any open PR (fork or not) on a branch name keeps that branch's Preview.
 * @param {CleanupInput} input @returns {PlannedBranch[]}
 */
export function cleanupPlan(input) {
  const busy = new Set(input.open.map(pull => pull.headRefName)), plan = new Map();
  /** @param {string | undefined} branch @param {string} reason */
  const add = (branch, reason) => { if (previewBranchAllowed(branch, input.defaultBranch) && !busy.has(branch) && !plan.has(branch)) plan.set(branch, reason); };
  if (input.event === 'closed') { if (input.headRepository === input.repository) add(input.branch, 'pull request closed'); }
  else if (input.event === 'deleted') add(input.branch, 'branch deleted');
  else if (input.event === 'manual') add(input.branch, 'requested');
  else {
    const committed = new Map(input.branches.map(branch => [branch.name, Date.parse(branch.committedAt)]));
    for (const pull of input.closed) {
      const closed = Date.parse(pull.closedAt || ''), last = committed.get(pull.headRefName);
      // A branch with commits after its PR closed is reused work; the age rule below decides it.
      if (pull.headRepository === input.repository && input.now - closed <= 6 * day && (last === undefined || last <= closed)) add(pull.headRefName, 'pull request closed in the last 6 days');
    }
    for (const branch of input.branches) {
      const age = input.now - Date.parse(branch.committedAt);
      if (age > 48 * hour && age < 6 * day) add(branch.name, 'no open pull request, last commit 2-6 days old');
    }
  }
  return [...plan].slice(0, maxBranches).map(([branch, reason]) => ({ branch, reason }));
}

/** @param {Record<string, string | undefined>} env */
export function cleanupKey(env) {
  const key = env.CONVEX_PREVIEW_CLEANUP_KEY || '', match = previewKeyPattern.exec(key);
  if (!match || match[1] !== team || match[2] !== project) throw new Error(`CONVEX_PREVIEW_CLEANUP_KEY must be a project-scoped Preview Deploy Key for ${team}/${project}; personal, project-admin and deployment keys are refused`);
  return key;
}

/** Look up, verify and delete each planned Preview. Returns the number of failed branches.
 * @param {PlannedBranch[]} plan @param {CleanupIo} io
 */
export async function cleanupPreviews(plan, io) {
  let failures = 0;
  for (const { branch, reason } of plan) {
    let name = '-';
    try {
      // dashboard --preview-name resolves the branch's Preview without creating one.
      const lookup = await io.cli(['dashboard', '--no-open', '--preview-name', branch]);
      if (lookup.code && `${lookup.stdout}${lookup.stderr}`.includes('PreviewNotFound')) { io.log(`${branch} -> -: no preview (${reason})`); continue; }
      if (lookup.code) throw new Error((lookup.stderr || lookup.stdout).replace(/\s+/g, ' ').trim().slice(0, 300) || `Convex CLI failed (${lookup.code})`);
      name = new URL(previewDashboardTarget(lookup.stdout.trim())).hostname.split('.')[0];
      const { status, body } = await io.api('GET', `/v1/deployments/${encodeURIComponent(name)}`);
      if (status !== 200) throw new Error(`deployment lookup returned ${status}${typeof body?.code === 'string' ? ` ${body.code}` : ''}`);
      if (body?.deploymentType !== 'preview' || body.projectId !== projectId || protectedDeployments.includes(name)) throw new Error(`refusing a deployment that is not a ${project} preview`);
      if (!io.dryRun) {
        const removed = await io.api('POST', `/v1/deployments/${encodeURIComponent(name)}/delete`);
        if (removed.status !== 200) throw new Error(`delete returned ${removed.status}`);
      }
      io.log(`${branch} -> ${name}: ${io.dryRun ? 'dry-run' : 'deleted'} (${reason})`);
    } catch (error) {
      failures++;
      io.log(`${branch} -> ${name}: skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures;
}

const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  defaultBranchRef { name }
  open: pullRequests(states: OPEN, first: 100) { totalCount nodes { headRefName headRepository { nameWithOwner } } }
  closed: pullRequests(states: [CLOSED, MERGED], first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { headRefName closedAt headRepository { nameWithOwner } } }
  refs(refPrefix: "refs/heads/", first: 100, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) { nodes { name target { ... on Commit { committedDate } } } }
} }`;

/** @param {NodeJS.ProcessEnv} env */
function githubInput(env) {
  const repository = env.GITHUB_REPOSITORY || '', [owner, name] = repository.split('/');
  const { data: { repository: repo } } = JSON.parse(execFileSync('gh', ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`], { encoding: 'utf8' }));
  if (repo.open.nodes.length !== repo.open.totalCount) throw new Error('Too many open pull requests to prove which branches are unused');
  /** @param {{headRefName: string, closedAt?: string, headRepository: {nameWithOwner: string} | null}} pull */
  const pull = pull => ({ headRefName: pull.headRefName, closedAt: pull.closedAt, headRepository: pull.headRepository?.nameWithOwner || '' });
  const branch = (env.CLEANUP_BRANCH || '').trim();
  /** @type {Record<string, CleanupInput['event']>} */
  const events = { pull_request_target: 'closed', delete: 'deleted', schedule: 'sweep', workflow_dispatch: branch ? 'manual' : 'sweep' };
  const event = events[env.GITHUB_EVENT_NAME || ''];
  if (!event) throw new Error('Unsupported workflow event');
  return {
    event, repository, branch, headRepository: env.CLEANUP_HEAD_REPO, defaultBranch: repo.defaultBranchRef.name, now: Date.now(),
    open: repo.open.nodes.map(pull), closed: repo.closed.nodes.map(pull),
    branches: repo.refs.nodes.map((/** @type {{name: string, target: {committedDate?: string}}} */ ref) => ({ name: ref.name, committedAt: ref.target.committedDate || '' })),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const key = process.env.CONVEX_PREVIEW_CLEANUP_KEY;
  const output = createPrivateOutput(line => process.stdout.write(line), [key, process.env.GH_TOKEN]);
  /** @param {string} line */
  const log = line => output.write(`${line}\n`);
  let work;
  try {
    cleanupKey(process.env);
    const dryRun = process.env.DRY_RUN !== 'false', input = githubInput(process.env), plan = cleanupPlan(input);
    log(`${input.event}${dryRun ? ' (dry run)' : ''}: ${plan.length} branch(es) planned`);
    if (input.branch && !plan.length) log(`${input.branch}: skipped (protected or invalid name, fork, or open pull request)`);
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'convex-preview-cleanup-'));
    const home = path.join(work, 'home'), envFile = path.join(work, 'cleanup.env');
    await fs.mkdir(home, { mode: 0o700 });
    // --env-file is the CLI's only key source; the child gets no other credential.
    await fs.writeFile(envFile, `CONVEX_DEPLOY_KEY=${key}\n`, { mode: 0o600 });
    const env = { PATH: process.env.PATH, HOME: home, CONVEX_AGENT_MODE: 'anonymous', CONVEX_DEPLOYMENT: '' };
    const cli = path.join(process.cwd(), 'node_modules/convex/bin/main.js');
    const failures = await cleanupPreviews(plan, {
      dryRun, log,
      cli: args => new Promise(resolve => execFile(process.execPath, [cli, ...args, '--env-file', envFile], { env, timeout: 120000 }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))),
      api: async (method, route) => {
        const response = await fetch(`https://api.convex.dev${route}`, { method, headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
        return { status: response.status, body: await response.json().catch(() => null) };
      },
    });
    if (failures) process.exitCode = 1;
  } catch (error) {
    log(`Convex preview cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    output.end();
    if (work) await fs.rm(work, { recursive: true, force: true });
  }
}
