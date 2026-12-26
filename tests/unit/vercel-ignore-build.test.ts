// Vercel Ignored Build Step (scripts/vercel-ignore-build.mjs): Production always builds, a Preview only on request.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ignoreBuildDecision } from '../../scripts/vercel-ignore-build.mjs';

const script = path.resolve(import.meta.dirname, '../../scripts/vercel-ignore-build.mjs');

describe('vercel ignore build step', () => {
  it('always builds Production, and builds when the environment is not exposed', () => {
    expect(ignoreBuildDecision({ VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: quick view (#322)' }).build).toBe(true);
    expect(ignoreBuildDecision({}).build).toBe(true);
    expect(ignoreBuildDecision({ VERCEL_ENV: 'development' }).build).toBe(true);
  });

  it('builds a Preview only when the head commit message asks for one', () => {
    expect(ignoreBuildDecision({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: tags' }).build).toBe(false);
    expect(ignoreBuildDecision({ VERCEL_ENV: 'preview' }).build).toBe(false);
    expect(ignoreBuildDecision({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'preview the tags page' }).build).toBe(false);
    expect(ignoreBuildDecision({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: tags [preview]' }).build).toBe(true);
    expect(ignoreBuildDecision({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: tags\n\n[Preview] for QA' }).build).toBe(true);
  });

  it('exits 0 to skip and 1 to build, as Vercel expects', async () => {
    const run = async (env: Record<string, string>) => {
      try {
        const { stdout } = await promisify(execFile)(process.execPath, [script], { env: { PATH: process.env.PATH ?? '', ...env } });
        return { code: 0, stdout };
      } catch (error) {
        const { code, stdout } = error as { code: number; stdout: string };
        return { code, stdout };
      }
    };
    expect(await run({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: tags' })).toEqual({ code: 0, stdout: expect.stringContaining('Skipping this Preview') });
    expect(await run({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: tags [preview]' })).toMatchObject({ code: 1 });
    expect(await run({ VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_MESSAGE: 'Customers: tags' })).toMatchObject({ code: 1 });
  });
});
