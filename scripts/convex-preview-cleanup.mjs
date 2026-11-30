#!/usr/bin/env node
// Deletes Convex Preview deployments of finished branches; run by .github/workflows/convex-preview-cleanup.yml.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { previewBranchAllowed, previewDashboardTarget, previewKeyPattern, protectedDeployments } from './preview-build.mjs';
import { createPrivateOutput } from './local-integration-config.mjs';

export const team = 'rugby-personal-2026', project = '360-tour', projectId = 1942094, maxDeletions = 30;
const hour = 3600000, day = 24 * hour;

/**
 * @typedef {{headRefName: string, headRepository: string, closedAt?: string | null, headSha?: string, mergeCommitSha?: string | null, mergedAt?: string | null}} Pull
 * @typedef {{name: string, oid: string, committedAt: string}} Branch
 * @typedef {{event: 'merged' | 'deleted' | 'manual' | 'sweep', repository: string, defaultBranch: string, now: number, branch?: string, head?: string | null, after?: string, merged: Pull[], open: Pull[], closed: Pull[], branches: Branch[]}} CleanupInput
 * @typedef {{branch: string, reason: string, head: string | null, idle?: true}} PlannedBranch head: the only commit the branch may still point at (null: must be gone); idle: rule (b), kept while recently deployed
 * @typedef {{defaultBranch: string, head: string | null, open: Pull[]}} BranchState
 * @typedef {{now: number, write: (text: string) => void, gh: (args: string[]) => Promise<string>, cli: (args: string[]) => Promise<{code: number, stdout: string, stderr: string}>, api: (method: 'GET' | 'POST', route: string) => Promise<{status: number, body: {deploymentType?: unknown, projectId?: unknown, createTime?: unknown, lastDeployTime?: unknown} | null}>}} CleanupIo
 */

/** @param {string} a @param {string} b */
const sameRepository = (a, b) => !!a && a.toLowerCase() === b.toLowerCase();

/** Pure planner. Only an open PR from this repository keeps a branch's Preview.
 * @param {CleanupInput} input @returns {PlannedBranch[]}
 */
export function cleanupPlan(input) {
  const { repository, now } = input, own = (/** @type {Pull} */ pull) => sameRepository(pull.headRepository, repository);
  const busy = new Set(input.open.filter(own).map(pull => pull.headRefName));
  /** @type {Map<string, PlannedBranch>} */
  const plan = new Map();
  /** @param {string | undefined} branch @param {string} reason @param {string | null} head @param {true} [idle] */
  const add = (branch, reason, head, idle) => { if (previewBranchAllowed(branch, input.defaultBranch) && !busy.has(branch) && !plan.has(branch)) plan.set(branch, { branch, reason, head, ...idle && { idle } }); };
  if (input.event === 'merged') {
    for (const pull of input.merged) if (pull.mergedAt && own(pull) && pull.headSha && pull.mergeCommitSha === input.after) add(pull.headRefName, 'pull request merged', pull.headSha);
  } else if (input.event === 'deleted') add(input.branch, 'branch deleted', null);
  else if (input.event === 'manual') add(input.branch, 'requested', input.head ?? null);
  else {
    const heads = new Map(input.branches.map(branch => [branch.name, branch]));
    for (const pull of input.closed) {
      const closed = Date.parse(pull.closedAt || ''), live = heads.get(pull.headRefName);
      // A branch that moved past its closed PR's head is reused work; the idle rule below decides it.
      if (own(pull) && now - closed <= 6 * day && (!live || live.oid === pull.headSha)) add(pull.headRefName, 'pull request closed in the last 6 days', live?.oid ?? null);
    }
    for (const branch of input.branches) {
      const age = now - Date.parse(branch.committedAt);
      if (age > 48 * hour && age < 6 * day) add(branch.name, 'no open pull request, last commit 2-6 days old', branch.oid, true);
    }
  }
  return [...plan.values()];
}

/** @param {Record<string, string | undefined>} env */
export function cleanupKey(env) {
  const key = env.CONVEX_PREVIEW_CLEANUP_KEY || '', match = previewKeyPattern.exec(key);
  if (!match || match[1] !== team || match[2] !== project) throw new Error(`CONVEX_PREVIEW_CLEANUP_KEY must be a project-scoped Preview Deploy Key for ${team}/${project}; personal, project-admin and deployment keys are refused`);
  return key;
}

const branchQuery = `query($owner: String!, $name: String!, $ref: String!) { repository(owner: $owner, name: $name) {
  defaultBranchRef { name } ref(qualifiedName: $ref) { target { oid } } } }`;
const refsQuery = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  defaultBranchRef { name }
  refs(refPrefix: "refs/heads/", first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { name target { oid ... on Commit { committedDate } } } } } }`;

/** GitHub reads, all through `gh`. Branch names travel only as GraphQL variables or validated paths.
 * @param {string} repository @param {CleanupIo['gh']} gh
 */
function githubReader(repository, gh) {
  const [owner, name] = repository.split('/');
  /** @param {{head: {ref: string, sha: string, repo: {full_name: string} | null}, merge_commit_sha?: string | null, merged_at?: string | null}} pull @returns {Pull} */
  const restPull = pull => ({ headRefName: pull.head.ref, headRepository: pull.head.repo?.full_name || '', headSha: pull.head.sha, mergeCommitSha: pull.merge_commit_sha, mergedAt: pull.merged_at });
  /** @param {string} query @param {Record<string, string>} variables */
  const graphql = async (query, variables) => JSON.parse(await gh(['api', 'graphql', ...Object.entries({ query, owner, name, ...variables }).flatMap(([field, value]) => ['-f', `${field}=${value}`])])).data.repository;
  /** @param {string[]} args @returns {Promise<Pull[]>} */
  const pulls = async (args) => {
    const rows = JSON.parse(await gh(['pr', 'list', '--repo', repository, '--limit', '1000', '--json', 'headRefName,headRefOid,headRepository,headRepositoryOwner,closedAt', ...args]));
    if (rows.length >= 1000) throw new Error('Too many pull requests to prove which branches are unused');
    return rows.map((/** @type {{headRefName: string, headRefOid: string, closedAt: string | null, headRepository: {name: string} | null, headRepositoryOwner: {login: string} | null}} */ row) => ({ headRefName: row.headRefName, headSha: row.headRefOid, closedAt: row.closedAt, headRepository: row.headRepository && row.headRepositoryOwner ? `${row.headRepositoryOwner.login}/${row.headRepository.name}` : '' }));
  };
  return {
    repository,
    /** @param {string} branch @returns {Promise<BranchState>} */
    async branch(branch) {
      const repo = await graphql(branchQuery, { ref: `refs/heads/${branch}` });
      // Exact head filter (owner:branch): only this repository's open PRs on the branch, never a fork's.
      const open = JSON.parse(await gh(['api', `repos/${repository}/pulls`, '--method', 'GET', '-f', 'state=open', '-f', `head=${owner}:${branch}`])).map(restPull);
      return { defaultBranch: repo.defaultBranchRef.name, head: repo.ref?.target.oid ?? null, open };
    },
    async refs() {
      /** @type {Branch[]} */
      const branches = [];
      let defaultBranch = '', after = '', more = true;
      while (more) {
        const repo = await graphql(refsQuery, after ? { after } : {});
        defaultBranch = repo.defaultBranchRef.name;
        for (const ref of repo.refs.nodes) branches.push({ name: ref.name, oid: ref.target.oid, committedAt: ref.target.committedDate || '' });
        ({ hasNextPage: more, endCursor: after } = repo.refs.pageInfo);
      }
      return { defaultBranch, branches };
    },
    open: () => pulls(['--state', 'open']),
    /** @param {string} date */
    closedSince: (date) => pulls(['--state', 'all', '--search', `closed:>=${date}`]),
    /** @param {string} sha @returns {Promise<Pull[]>} */
    async merged(sha) {
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('A push run needs the pushed commit SHA');
      return JSON.parse(await gh(['api', `repos/${repository}/commits/${sha}/pulls`])).map(restPull);
    },
  };
}

/** Redact before shortening, so a cut can never leave part of a secret behind.
 * @param {unknown} error @param {(string | undefined)[]} secrets
 */
function diagnostic(error, secrets) {
  let text = '';
  const output = createPrivateOutput(line => { text += line; }, secrets);
  output.write(error instanceof Error ? error.message : String(error)); output.end();
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Plan from live GitHub data, then look up, verify, re-check and delete each Preview. Returns the exit code.
 * @param {Record<string, string | undefined>} env @param {CleanupIo} io
 */
export async function runCleanup(env, io) {
  const secrets = [env.CONVEX_PREVIEW_CLEANUP_KEY, env.GH_TOKEN], output = createPrivateOutput(io.write, secrets);
  /** @param {string} line */
  const log = line => output.write(`${line}\n`);
  let failures = 0, deletions = 0;
  try {
    cleanupKey(env);
    const github = githubReader(env.GITHUB_REPOSITORY || '', io.gh), branch = env.CLEANUP_BRANCH ?? '';
    /** @type {Record<string, CleanupInput['event']>} */
    const events = { push: 'merged', delete: 'deleted', schedule: 'sweep', workflow_dispatch: branch === '' ? 'sweep' : 'manual' };
    const event = events[env.GITHUB_EVENT_NAME || ''];
    if (!event) throw new Error('Unsupported workflow event');
    /** @type {CleanupInput} */
    let input = { event, repository: github.repository, defaultBranch: '', now: io.now, merged: [], open: [], closed: [], branches: [] };
    if (event === 'sweep') {
      input = { ...input, ...await github.refs(), open: await github.open(), closed: await github.closedSince(new Date(io.now - 7 * day).toISOString().slice(0, 10)) };
    } else {
      // Single-branch runs read only the branches they name.
      const after = env.GITHUB_SHA || '', merged = event === 'merged' ? await github.merged(after) : [];
      const states = await Promise.all((event === 'merged' ? [...new Set(merged.map(pull => pull.headRefName))] : [branch]).map(name => github.branch(name)));
      input = { ...input, after, merged, branch: event === 'merged' ? undefined : branch, head: states[0]?.head ?? null, defaultBranch: states[0]?.defaultBranch ?? '', open: states.flatMap(state => state.open) };
    }
    const plan = cleanupPlan(input), dryRun = env.DRY_RUN !== 'false';
    log(`${event}${dryRun ? ' (dry run)' : ''}: ${plan.length} branch(es) planned`);
    if (input.branch !== undefined && !plan.length) log(`${JSON.stringify(input.branch)}: kept (protected or invalid name, or an open pull request)`);
    for (const { branch, reason, head, idle } of plan) {
      if (deletions >= maxDeletions) { log(`Deletion cap of ${maxDeletions} reached; the next run continues.`); break; }
      let name = '-';
      try {
        // dashboard --preview-name resolves the branch's Preview without creating one.
        const lookup = await io.cli(['dashboard', '--no-open', '--preview-name', branch]);
        if (lookup.code && `${lookup.stdout}${lookup.stderr}`.includes('PreviewNotFound')) { log(`${branch} -> -: no preview (${reason})`); continue; }
        if (lookup.code) throw new Error(lookup.stderr || lookup.stdout || 'Convex CLI failed');
        name = new URL(previewDashboardTarget(lookup.stdout.trim())).hostname.split('.')[0];
        const route = `/v1/deployments/${name}`, found = await io.api('GET', route);
        if (found.status === 404) { log(`${branch} -> ${name}: already gone (${reason})`); continue; }
        if (found.status !== 200) throw new Error(`deployment lookup returned ${found.status}`);
        if (found.body?.deploymentType !== 'preview' || found.body.projectId !== projectId || protectedDeployments.includes(name)) throw new Error(`refusing a deployment that is not a ${project} preview`);
        if (idle) {
          // Branch commit dates can be old while the Preview is fresh (e.g. a new branch at an old commit).
          const { createTime, lastDeployTime } = found.body;
          if (typeof createTime !== 'number' || !Number.isFinite(createTime)) throw new Error('deployment has no createTime');
          const age = io.now - (typeof lastDeployTime === 'number' && lastDeployTime > createTime ? lastDeployTime : createTime);
          if (age < 48 * hour) { log(`${branch} -> ${name}: kept: deployed ${Math.max(0, Math.floor(age / hour))}h ago`); continue; }
        }
        // Live re-check right before deleting: new commits, a recreated branch or a new PR keep the Preview.
        const live = await github.branch(branch);
        if (live.open.some(pull => sameRepository(pull.headRepository, github.repository))) { log(`${branch} -> ${name}: kept: an open pull request uses it`); continue; }
        if (live.head !== null && live.head !== head) { log(`${branch} -> ${name}: kept: ${head === null ? 'branch exists again' : 'branch has new commits'}`); continue; }
        if (!dryRun) {
          const removed = await io.api('POST', `${route}/delete`);
          if (removed.status === 404) { log(`${branch} -> ${name}: already gone (${reason})`); continue; }
          if (removed.status !== 200) throw new Error(`delete returned ${removed.status}`);
        }
        deletions++;
        log(`${branch} -> ${name}: ${dryRun ? 'dry-run' : 'deleted'} (${reason})`);
      } catch (error) {
        failures++;
        log(`${branch} -> ${name}: failed: ${diagnostic(error, secrets)}`);
      }
    }
  } catch (error) {
    failures++;
    log(`Convex preview cleanup failed: ${diagnostic(error, secrets)}`);
  } finally {
    output.end();
  }
  return failures ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'convex-preview-cleanup-'));
  try {
    const { CONVEX_PREVIEW_CLEANUP_KEY: key, GH_TOKEN, PATH, HOME } = process.env;
    const home = path.join(work, 'home'), envFile = path.join(work, 'cleanup.env'), cli = path.join(process.cwd(), 'node_modules/convex/bin/main.js');
    await fs.mkdir(home, { mode: 0o700 });
    // --env-file is the Convex CLI's only key source; gh never sees the key, the CLI never sees GH_TOKEN.
    await fs.writeFile(envFile, `CONVEX_DEPLOY_KEY=${key}\n`, { mode: 0o600 });
    /** @param {string} file @param {string[]} args @param {NodeJS.ProcessEnv} env @returns {Promise<{code: number, stdout: string, stderr: string}>} */
    const exec = (file, args, env) => new Promise(resolve => execFile(file, args, { env, timeout: 120000, maxBuffer: 64 << 20 }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr })));
    process.exitCode = await runCleanup(process.env, {
      now: Date.now(), write: text => process.stdout.write(text),
      gh: async args => { const result = await exec('gh', args, { GH_TOKEN, PATH, HOME }); if (result.code) throw new Error(result.stderr || 'gh failed'); return result.stdout; },
      cli: args => exec(process.execPath, [cli, ...args, '--env-file', envFile], { PATH, HOME: home, CONVEX_AGENT_MODE: 'anonymous', CONVEX_DEPLOYMENT: '' }),
      api: async (method, route) => {
        const response = await fetch(`https://api.convex.dev${route}`, { method, headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
        return { status: response.status, body: await response.json().catch(() => null) };
      },
    });
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
