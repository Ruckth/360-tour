import { describe, expect, it } from 'vitest';
import { cleanupKey, cleanupPlan, runCleanup } from '../../scripts/convex-preview-cleanup.mjs';
import { previewFailureHint } from '../../scripts/preview-build.mjs';

const now = Date.parse('2026-11-30T12:00:00Z'), hours = (n: number) => new Date(now - n * 3600000).toISOString();
const repository = 'Ruckth/360-tour', fork = 'fork/360-tour', projectId = 1942094;
const sha = (c: string) => c.repeat(40), key = 'preview:rugby-personal-2026:360-tour|S3CRETvalue';
type Pull = { headRefName: string, headRepository: string, closedAt?: string | null, headSha?: string, mergeCommitSha?: string | null, mergedAt?: string | null };
const base = { repository, defaultBranch: 'main', now, merged: [], open: [], closed: [], branches: [] };
const closedPull = (headRefName: string, closedAt: string, headRepository = repository): Pull => ({ headRefName, headRepository, closedAt });
const mergedPull = (headRefName: string, extra: Partial<Pull> = {}): Pull => ({ headRefName, headRepository: repository, headSha: sha('a'), mergeCommitSha: sha('f'), mergedAt: hours(0), ...extra });
const names = (plan: { branch: string }[]) => plan.map(row => row.branch);

describe('Convex preview cleanup planner', () => {
  it('plans merged same-repository PR branches for the pushed merge commit only', () => {
    const merged = { ...base, event: 'merged' as const, after: sha('f') };
    expect(cleanupPlan({ ...merged, merged: [mergedPull('feature/a')] })).toEqual([{ branch: 'feature/a', reason: 'pull request merged', head: sha('a') }]);
    for (const pull of [mergedPull('x', { headRepository: fork }), mergedPull('x', { mergedAt: null }), mergedPull('x', { mergeCommitSha: sha('b') }), mergedPull('x', { headSha: '' }), mergedPull('main')]) expect(cleanupPlan({ ...merged, merged: [pull] })).toEqual([]);
    expect(cleanupPlan({ ...merged, merged: [mergedPull('feature/a')], open: [{ headRefName: 'feature/a', headRepository: repository }] })).toEqual([]);
    // A fork PR that happens to share the branch name does not keep this repository's Preview.
    expect(names(cleanupPlan({ ...merged, merged: [mergedPull('feature/a')], open: [{ headRefName: 'feature/a', headRepository: fork }] }))).toEqual(['feature/a']);
  });

  it('plans deleted and requested branches, validating the raw name', () => {
    expect(cleanupPlan({ ...base, event: 'deleted', branch: 'feature/b' })).toEqual([{ branch: 'feature/b', reason: 'branch deleted', head: null }]);
    expect(cleanupPlan({ ...base, event: 'manual', branch: 'feature/c' })).toEqual([{ branch: 'feature/c', reason: 'requested', head: undefined }]);
    expect(cleanupPlan({ ...base, event: 'manual', branch: 'feature/c', open: [{ headRefName: 'feature/c', headRepository: repository }] })).toEqual([]);
    for (const branch of ['main', 'master', 'default', 'production', 'prod', 'dev', 'trunk', '', ' ', 'feature/c ', ' feature/c', 'feature/c\n', 'bad branch', 'bad/../branch', 'trailing/', '-flag']) {
      for (const event of ['deleted', 'manual'] as const) expect(cleanupPlan({ ...base, defaultBranch: 'trunk', event, branch })).toEqual([]);
    }
  });

  it('sweeps recently closed same-repository PR branches without an open PR', () => {
    const sweep = {
      ...base, event: 'sweep' as const, open: [{ headRefName: 'reopened', headRepository: repository }, { headRefName: 'shared-name', headRepository: fork }],
      closed: [closedPull('merged', hours(24)), closedPull('fork-work', hours(24), fork), closedPull('reopened', hours(24)), closedPull('shared-name', hours(24)), closedPull('main', hours(24)), closedPull('old', hours(6 * 24 + 1)), closedPull('no-date', '')],
    };
    expect(cleanupPlan(sweep)).toEqual([{ branch: 'merged', reason: 'pull request closed in the last 6 days', head: null }, { branch: 'shared-name', reason: 'pull request closed in the last 6 days', head: null }]);
  });

  it('leaves a branch with commits after its PR closed to the 48-hour rule', () => {
    const reused = { ...base, event: 'sweep' as const, closed: [closedPull('reused', hours(72))] };
    const plan = (age: number | string) => cleanupPlan({ ...reused, branches: [{ name: 'reused', oid: sha('c'), committedAt: typeof age === 'number' ? hours(age) : age }] });
    expect(plan(24)).toEqual([]);
    expect(plan(49)).toEqual([{ branch: 'reused', reason: 'no open pull request, last commit 2-6 days old', head: sha('c') }]);
    expect(plan(80)).toEqual([{ branch: 'reused', reason: 'pull request closed in the last 6 days', head: sha('c') }]);
    expect(plan('unknown')).toEqual([]);
  });

  it('sweeps branches without an open PR only between 48 hours and 6 days after their last commit', () => {
    const ages: [string, number][] = [['fresh', 47], ['edge-48h', 48], ['stale', 49], ['older', 6 * 24 - 1], ['edge-6d', 6 * 24], ['expired', 7 * 24], ['with-pr', 72], ['main', 72], ['dev', 72]];
    const sweep = { ...base, event: 'sweep' as const, open: [{ headRefName: 'with-pr', headRepository: repository }], branches: ages.map(([name, age]) => ({ name, oid: sha('d'), committedAt: hours(age) })) };
    expect(names(cleanupPlan(sweep))).toEqual(['stale', 'older']);
  });

  it('plans every eligible branch once, without a planning cap', () => {
    const closed = Array.from({ length: 50 }, (_, i) => closedPull(`pr-${i}`, hours(12)));
    expect(names(cleanupPlan({ ...base, event: 'sweep', closed: [...closed, closedPull('pr-0', hours(13))] }))).toHaveLength(50);
  });
});

it('accepts only the 360-tour project-scoped Preview Deploy Key', () => {
  expect(cleanupKey({ CONVEX_PREVIEW_CLEANUP_KEY: key })).toBe(key);
  for (const value of [undefined, '', 'prod:wary-toad-189|secret', 'dev:optimistic-turtle-573|secret', 'project:rugby-personal-2026:360-tour|secret', 'preview:other-team:360-tour|secret', 'preview:rugby-personal-2026:other|secret', 'preview:rugby-personal-2026:360-tour|', 'preview:rugby-personal-2026:360-tour|a b', 'personal-token']) {
    expect(() => cleanupKey({ CONVEX_PREVIEW_CLEANUP_KEY: value })).toThrow('Preview Deploy Key');
  }
});

it('adds a recovery hint only for a full Convex deployment quota', () => {
  expect(previewFailureHint('DeploymentQuotaReached: Your team\'s deployment quota of 40 has been reached')).toContain('gh workflow run convex-preview-cleanup.yml -f dry_run=false');
  expect(previewFailureHint('Some other failure')).toBe('');
});

describe('Convex preview cleanup runner', () => {
  type World = {
    event: string, branch?: string, dryRun?: boolean, refs?: Record<string, { oid: string, at: string }>, liveRefs?: Record<string, { oid: string, at: string }>,
    open?: Pull[], closed?: Pull[], merged?: Pull[], previews?: Record<string, string>, deployments?: Record<string, { deploymentType: string, projectId: number }>,
    deleteStatus?: number, ghError?: string, cliError?: string,
  };
  async function run(world: World) {
    const calls: string[] = [];
    let written = '', planned = false;
    const pull = (p: Pull) => ({ headRefName: p.headRefName, headRepository: { nameWithOwner: p.headRepository } });
    const gh = async (args: string[]) => {
      calls.push(args[0] === 'api' && args[1] === 'graphql' ? `graphql ${args.some(arg => arg.startsWith('ref=')) ? 'branch' : 'refs'}` : args.slice(0, 2).join(' '));
      if (world.ghError) throw new Error(world.ghError);
      const field = (name: string) => args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1);
      const branch = field('branch');
      if (branch !== undefined) {
        // Plan-time reads see refs; the re-check right before deleting sees liveRefs when given.
        const refs = (planned && world.liveRefs) || world.refs || {};
        return JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, ref: refs[branch] ? { target: { oid: refs[branch].oid } } : null, pullRequests: { nodes: (world.open ?? []).filter(p => p.headRefName === branch).map(pull) } } } });
      }
      if (args[1] === 'graphql') {
        // Two refs per page, so pagination is exercised.
        const refs = Object.entries(world.refs ?? {}), start = Number(field('after') ?? 0);
        return JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, refs: { pageInfo: { hasNextPage: start + 2 < refs.length, endCursor: String(start + 2) }, nodes: refs.slice(start, start + 2).map(([name, ref]) => ({ name, target: { oid: ref.oid, committedDate: ref.at } })) } } } });
      }
      if (args[0] === 'pr') {
        const rows = args.includes('open') ? world.open ?? [] : world.closed ?? [];
        return JSON.stringify(rows.map(p => ({ headRefName: p.headRefName, closedAt: p.closedAt ?? null, headRepository: { name: p.headRepository.split('/')[1] }, headRepositoryOwner: { login: p.headRepository.split('/')[0] } })));
      }
      return JSON.stringify((world.merged ?? []).map(p => ({ head: { ref: p.headRefName, sha: p.headSha, repo: { full_name: p.headRepository } }, merge_commit_sha: p.mergeCommitSha, merged_at: p.mergedAt })));
    };
    const io = {
      now, write: (text: string) => { written += text; },
      gh,
      cli: async (args: string[]) => {
        planned = true;
        calls.push(`cli ${args.join(' ')}`);
        if (world.cliError) return { code: 1, stdout: '', stderr: world.cliError };
        const preview = world.previews?.[args[args.indexOf('--preview-name') + 1]];
        return preview ? { code: 0, stdout: `https://dashboard.convex.dev/d/${preview}\n`, stderr: '' } : { code: 1, stdout: '', stderr: '✖ 404 Not Found: PreviewNotFound: no preview deployment' };
      },
      api: async (method: 'GET' | 'POST', route: string) => {
        calls.push(`${method} ${route}`);
        const deployment = world.deployments?.[route.split('/')[3]];
        if (method === 'POST') return { status: world.deleteStatus ?? 200, body: null };
        return deployment ? { status: 200, body: deployment } : { status: 404, body: null };
      },
    };
    const env = { CONVEX_PREVIEW_CLEANUP_KEY: key, GH_TOKEN: 'ghs_syntheticToken123', GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: world.event, GITHUB_SHA: sha('f'), CLEANUP_BRANCH: world.branch ?? '', DRY_RUN: world.dryRun ? 'true' : 'false' };
    const code = await runCleanup(env, io);
    return { code, calls, lines: written.trim().split('\n'), written, deletes: calls.filter(call => call.startsWith('POST')) };
  }
  const preview = { deploymentType: 'preview', projectId };

  it('deletes the Preview of a PR merged by the push, after a live re-check', async () => {
    const result = await run({ event: 'push', merged: [mergedPull('feature/a')], refs: { 'feature/a': { oid: sha('a'), at: hours(1) } }, previews: { 'feature/a': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect(result.code).toBe(0);
    expect(result.calls).toEqual(['api repos/Ruckth/360-tour/commits/ffffffffffffffffffffffffffffffffffffffff/pulls', 'graphql branch', 'cli dashboard --no-open --preview-name feature/a', 'GET /v1/deployments/happy-otter-123', 'graphql branch', 'POST /v1/deployments/happy-otter-123/delete']);
    expect(result.lines).toEqual(['merged: 1 branch(es) planned', 'feature/a -> happy-otter-123: deleted (pull request merged)']);
  });

  it('keeps a merged branch that got newer commits, and a deleted branch that was recreated', async () => {
    const pushed = await run({ event: 'push', merged: [mergedPull('feature/a')], refs: { 'feature/a': { oid: sha('b'), at: hours(1) } }, previews: { 'feature/a': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect([pushed.code, pushed.deletes, pushed.lines[1]]).toEqual([0, [], 'feature/a -> happy-otter-123: kept: branch has new commits']);
    const recreated = await run({ event: 'delete', branch: 'feature/b', liveRefs: { 'feature/b': { oid: sha('b'), at: hours(0) } }, previews: { 'feature/b': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect([recreated.code, recreated.deletes, recreated.lines[1]]).toEqual([0, [], 'feature/b -> happy-otter-123: kept: branch exists again']);
    const gone = await run({ event: 'delete', branch: 'feature/b', previews: { 'feature/b': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect(gone.deletes).toEqual(['POST /v1/deployments/happy-otter-123/delete']);
  });

  it('refuses a manual run for a branch with an open same-repository PR, and never normalizes input', async () => {
    const busy = await run({ event: 'workflow_dispatch', branch: 'feature/c', open: [{ headRefName: 'feature/c', headRepository: repository }], previews: { 'feature/c': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect([busy.code, busy.lines, busy.calls.some(call => call.startsWith('cli'))]).toEqual([0, ['manual: 0 branch(es) planned', '"feature/c": kept (protected or invalid name, or an open pull request)'], false]);
    const spaced = await run({ event: 'workflow_dispatch', branch: 'feature/c ', previews: { 'feature/c': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect([spaced.lines[0], spaced.calls.some(call => call.startsWith('cli'))]).toEqual(['manual: 0 branch(es) planned', false]);
    const forkOnly = await run({ event: 'workflow_dispatch', branch: 'feature/c', open: [{ headRefName: 'feature/c', headRepository: fork }], previews: { 'feature/c': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect(forkOnly.deletes).toEqual(['POST /v1/deployments/happy-otter-123/delete']);
  });

  it('pages through every branch and treats missing or already deleted Previews as success', async () => {
    const result = await run({
      event: 'schedule', refs: { 'a-fresh': { oid: sha('1'), at: hours(1) }, 'b-fresh': { oid: sha('2'), at: hours(1) }, 'c-stale': { oid: sha('3'), at: hours(72) }, 'd-stale': { oid: sha('4'), at: hours(72) }, 'e-stale': { oid: sha('5'), at: hours(72) } },
      previews: { 'c-stale': 'stale-otter-123', 'd-stale': 'gone-otter-123' }, deployments: { 'stale-otter-123': preview },
    });
    expect(result.calls.filter(call => call === 'graphql refs')).toHaveLength(3);
    expect(result.code).toBe(0);
    expect(result.lines.slice(1)).toEqual(['c-stale -> stale-otter-123: deleted (no open pull request, last commit 2-6 days old)', 'd-stale -> gone-otter-123: already gone (no open pull request, last commit 2-6 days old)', 'e-stale -> -: no preview (no open pull request, last commit 2-6 days old)']);
    const raced = await run({ event: 'delete', branch: 'feature/b', previews: { 'feature/b': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview }, deleteStatus: 404 });
    expect([raced.code, raced.lines[1]]).toEqual([0, 'feature/b -> happy-otter-123: already gone (branch deleted)']);
  });

  it('never deletes during a dry run', async () => {
    const result = await run({ event: 'workflow_dispatch', dryRun: true, closed: [closedPull('feature/a', hours(2))], previews: { 'feature/a': 'happy-otter-123' }, deployments: { 'happy-otter-123': preview } });
    expect([result.code, result.deletes, result.lines]).toEqual([0, [], ['sweep (dry run): 1 branch(es) planned', 'feature/a -> happy-otter-123: dry-run (pull request closed in the last 6 days)']]);
  });

  it('refuses non-preview, wrong-project and protected deployments, and keeps going', async () => {
    const result = await run({
      event: 'schedule', closed: ['prod', 'dev', 'type', 'project', 'ok'].map(name => closedPull(`x-${name}`, hours(2))),
      previews: { 'x-prod': 'wary-toad-189', 'x-dev': 'optimistic-turtle-573', 'x-type': 'prod-like-123', 'x-project': 'other-project-123', 'x-ok': 'happy-otter-123' },
      deployments: { 'prod-like-123': { deploymentType: 'prod', projectId }, 'other-project-123': { deploymentType: 'preview', projectId: 1 }, 'happy-otter-123': preview },
    });
    expect(result.code).toBe(1);
    expect(result.deletes).toEqual(['POST /v1/deployments/happy-otter-123/delete']);
    expect(result.lines.slice(1, 5).every(line => line.includes(': failed: '))).toBe(true);
    expect(result.lines[5]).toBe('x-ok -> happy-otter-123: deleted (pull request closed in the last 6 days)');
  });

  it('caps deletions at 30 per run', async () => {
    const branches = Array.from({ length: 35 }, (_, i) => `pr-${String(i).padStart(2, '0')}`);
    const result = await run({ event: 'schedule', closed: branches.map(name => closedPull(name, hours(2))), previews: Object.fromEntries(branches.map(name => [name, `${name}-otter`])), deployments: Object.fromEntries(branches.map(name => [`${name}-otter`, preview])) });
    expect([result.code, result.deletes.length, result.lines.at(-1)]).toEqual([0, 30, 'Deletion cap of 30 reached; the next run continues.']);
  });

  it('never logs a credential from Convex CLI or gh error output, even past the truncation point', async () => {
    const cli = await run({ event: 'delete', branch: 'feature/b', cliError: `${'x'.repeat(260)}${key} CONVEX_DEPLOY_KEY=${key} token ghs_syntheticToken123` });
    const gh = await run({ event: 'schedule', ghError: `HTTP 401 for ${key}: Bad credentials ghs_syntheticToken123 Authorization: Bearer ${key}` });
    expect([cli.code, gh.code]).toEqual([1, 1]);
    expect(cli.lines[1]).toContain('feature/b -> -: failed: xxx');
    expect(gh.lines[0]).toContain('Convex preview cleanup failed: HTTP 401');
    for (const { written } of [cli, gh]) expect(written).not.toMatch(/S3C|360-tour\||syntheticToken/);
  });
});
