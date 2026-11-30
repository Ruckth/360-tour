import { describe, expect, it } from 'vitest';
import { cleanupKey, cleanupPlan, cleanupPreviews, projectId } from '../../scripts/convex-preview-cleanup.mjs';
import { previewFailureHint } from '../../scripts/preview-build.mjs';

const now = Date.parse('2026-11-30T12:00:00Z'), hours = (n: number) => new Date(now - n * 3600000).toISOString();
const repository = 'Ruckth/360-tour';
const base = { repository, defaultBranch: 'main', open: [], closed: [], branches: [], now };
const closedPull = (headRefName: string, closedAt: string, headRepository = repository) => ({ headRefName, headRepository, closedAt });
const branches = (plan: { branch: string }[]) => plan.map(row => row.branch);

describe('Convex preview cleanup planner', () => {
  it('plans a closed same-repository PR branch unless another open PR still uses it', () => {
    const closed = { ...base, event: 'closed' as const, branch: 'feature/a', headRepository: repository };
    expect(cleanupPlan(closed)).toEqual([{ branch: 'feature/a', reason: 'pull request closed' }]);
    expect(cleanupPlan({ ...closed, open: [{ headRefName: 'feature/a', headRepository: repository }] })).toEqual([]);
    expect(cleanupPlan({ ...closed, headRepository: 'fork/360-tour' })).toEqual([]);
    expect(cleanupPlan({ ...closed, headRepository: undefined })).toEqual([]);
  });

  it('plans deleted and manually requested branches with the same exclusions', () => {
    expect(branches(cleanupPlan({ ...base, event: 'deleted', branch: 'feature/b' }))).toEqual(['feature/b']);
    expect(branches(cleanupPlan({ ...base, event: 'manual', branch: 'feature/c' }))).toEqual(['feature/c']);
    expect(cleanupPlan({ ...base, event: 'manual', branch: 'feature/c', open: [{ headRefName: 'feature/c', headRepository: 'fork/360-tour' }] })).toEqual([]);
    for (const branch of ['main', 'master', 'default', 'production', 'prod', 'dev', 'trunk', '', 'bad branch', 'bad/../branch', 'trailing/', '-flag', '--preview-name']) {
      for (const event of ['closed', 'deleted', 'manual'] as const) expect(cleanupPlan({ ...base, defaultBranch: 'trunk', event, branch, headRepository: repository })).toEqual([]);
    }
  });

  it('sweeps recently closed PR branches, never forks, open PRs or excluded names', () => {
    const sweep = {
      ...base, event: 'sweep' as const,
      open: [{ headRefName: 'reopened', headRepository: repository }],
      closed: [closedPull('merged', hours(24)), closedPull('fork-work', hours(24), 'fork/360-tour'), closedPull('reopened', hours(24)), closedPull('main', hours(24)), closedPull('old', hours(6 * 24 + 1)), closedPull('no-date', '')],
    };
    expect(cleanupPlan(sweep)).toEqual([{ branch: 'merged', reason: 'pull request closed in the last 6 days' }]);
  });

  it('treats a branch with commits after its PR closed as live work under the age rule', () => {
    const reused = { ...base, event: 'sweep' as const, closed: [closedPull('reused', hours(72))] };
    expect(cleanupPlan({ ...reused, branches: [{ name: 'reused', committedAt: hours(24) }] })).toEqual([]);
    expect(cleanupPlan({ ...reused, branches: [{ name: 'reused', committedAt: hours(49) }] })).toEqual([{ branch: 'reused', reason: 'no open pull request, last commit 2-6 days old' }]);
    expect(branches(cleanupPlan({ ...reused, branches: [{ name: 'reused', committedAt: hours(80) }] }))).toEqual(['reused']);
    expect(cleanupPlan({ ...reused, branches: [{ name: 'reused', committedAt: 'unknown' }] })).toEqual([]);
  });

  it('sweeps branches without an open PR only between 48 hours and 6 days after their last commit', () => {
    const sweep = {
      ...base, event: 'sweep' as const, open: [{ headRefName: 'with-pr', headRepository: repository }],
      branches: [['fresh', 47], ['edge-48h', 48], ['stale', 49], ['older', 6 * 24 - 1], ['edge-6d', 6 * 24], ['expired', 7 * 24], ['with-pr', 72], ['main', 72], ['dev', 72]].map(([name, age]) => ({ name: String(name), committedAt: hours(Number(age)) })),
    };
    expect(branches(cleanupPlan(sweep))).toEqual(['stale', 'older']);
  });

  it('caps one run at 40 branches and lists each branch once', () => {
    const closed = Array.from({ length: 50 }, (_, i) => closedPull(`pr-${i}`, hours(12)));
    const plan = cleanupPlan({ ...base, event: 'sweep', closed: [...closed, closedPull('pr-0', hours(13))] });
    expect(plan).toHaveLength(40);
    expect(new Set(branches(plan)).size).toBe(40);
  });
});

it('accepts only the 360-tour project-scoped Preview Deploy Key', () => {
  expect(cleanupKey({ CONVEX_PREVIEW_CLEANUP_KEY: 'preview:rugby-personal-2026:360-tour|secret' })).toBe('preview:rugby-personal-2026:360-tour|secret');
  for (const key of [undefined, '', 'prod:wary-toad-189|secret', 'dev:optimistic-turtle-573|secret', 'project:rugby-personal-2026:360-tour|secret', 'preview:other-team:360-tour|secret', 'preview:rugby-personal-2026:other|secret', 'preview:rugby-personal-2026:360-tour|', 'preview:rugby-personal-2026:360-tour|a b', 'personal-token']) {
    expect(() => cleanupKey({ CONVEX_PREVIEW_CLEANUP_KEY: key })).toThrow('Preview Deploy Key');
  }
});

it('adds a recovery hint only for a full Convex deployment quota', () => {
  expect(previewFailureHint('DeploymentQuotaReached: Your team\'s deployment quota of 40 has been reached')).toContain('gh workflow run convex-preview-cleanup.yml -f dry_run=false');
  expect(previewFailureHint('Some other failure')).toBe('');
});

describe('Convex preview cleanup runner', () => {
  type Deployment = { deploymentType?: unknown, projectId?: unknown, code?: unknown };
  function fakes(previews: Record<string, string | Error>, deployments: Record<string, Deployment>, dryRun = false) {
    const calls: string[] = [], lines: string[] = [];
    const io = {
      dryRun, log: (line: string) => lines.push(line),
      cli: async (args: string[]) => {
        calls.push(args.join(' '));
        const preview = previews[args[args.indexOf('--preview-name') + 1]];
        if (preview instanceof Error) return { code: 1, stdout: '', stderr: preview.message };
        return preview ? { code: 0, stdout: `https://dashboard.convex.dev/d/${preview}\n`, stderr: '' } : { code: 1, stdout: '', stderr: '✖ 404 Not Found: PreviewNotFound: no preview deployment' };
      },
      api: async (method: 'GET' | 'POST', route: string) => {
        calls.push(`${method} ${route}`);
        const deployment = deployments[route.split('/')[3]];
        return method === 'GET' ? (deployment ? { status: 200, body: deployment } : { status: 404, body: { code: 'DeploymentNotFound' } }) : { status: 200, body: null };
      },
    };
    return { io, calls, lines };
  }
  const preview = { deploymentType: 'preview', projectId };
  const plan = (...names: string[]) => names.map(branch => ({ branch, reason: 'test' }));

  it('looks up, verifies and deletes a branch Preview, and treats a missing Preview as success', async () => {
    const { io, calls, lines } = fakes({ done: 'happy-otter-123' }, { 'happy-otter-123': preview });
    expect(await cleanupPreviews(plan('done', 'never-built'), io)).toBe(0);
    expect(calls).toEqual(['dashboard --no-open --preview-name done', 'GET /v1/deployments/happy-otter-123', 'POST /v1/deployments/happy-otter-123/delete', 'dashboard --no-open --preview-name never-built']);
    expect(lines).toEqual(['done -> happy-otter-123: deleted (test)', 'never-built -> -: no preview (test)']);
  });

  it('never deletes during a dry run', async () => {
    const { io, calls, lines } = fakes({ done: 'happy-otter-123' }, { 'happy-otter-123': preview }, true);
    expect(await cleanupPreviews(plan('done'), io)).toBe(0);
    expect(calls.some(call => call.startsWith('POST'))).toBe(false);
    expect(lines).toEqual(['done -> happy-otter-123: dry-run (test)']);
  });

  it('refuses non-preview, wrong-project, protected, unknown and invalid targets, and keeps going', async () => {
    const { io, calls, lines } = fakes(
      { prod: 'wary-toad-189', dev: 'optimistic-turtle-573', type: 'prod-like-123', project: 'other-project-123', missing: 'gone-deployment-123', invalid: 'evil.test/x', broken: new Error('network down'), ok: 'happy-otter-123' },
      { 'prod-like-123': { deploymentType: 'prod', projectId }, 'other-project-123': { deploymentType: 'preview', projectId: 1 }, 'happy-otter-123': preview },
    );
    expect(await cleanupPreviews(plan('prod', 'dev', 'type', 'project', 'missing', 'invalid', 'broken', 'ok'), io)).toBe(7);
    expect(calls.filter(call => call.startsWith('POST'))).toEqual(['POST /v1/deployments/happy-otter-123/delete']);
    expect(calls.filter(call => call.startsWith('GET'))).toEqual(['GET /v1/deployments/prod-like-123', 'GET /v1/deployments/other-project-123', 'GET /v1/deployments/gone-deployment-123', 'GET /v1/deployments/happy-otter-123']);
    expect(lines.slice(0, 7).every(line => line.includes(': skipped: '))).toBe(true);
    expect(lines[4]).toBe('missing -> gone-deployment-123: skipped: deployment lookup returned 404 DeploymentNotFound');
    expect(lines[6]).toBe('broken -> -: skipped: network down');
    expect(lines[7]).toBe('ok -> happy-otter-123: deleted (test)');
  });
});
