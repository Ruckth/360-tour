#!/usr/bin/env node
// Vercel Ignored Build Step (vercel.json `ignoreCommand`): exit 0 skips the build, exit 1 builds.
//
// Production always builds. A Preview builds only when the head commit message contains `[preview]`.
// Each Preview deploys and seeds its own Convex backend, and the Vercel queue builds deployments one
// at a time in arrival order: rebasing a five-PR stack queued five Previews alongside Production.
//
// To build a skipped Preview without a new commit, redeploy it in Vercel and untick
// "Use project's Ignore Build Step". Anything other than an explicit Preview (Production, or system
// environment variables not exposed) builds, so a missing variable never skips Production.
import { pathToFileURL } from 'node:url';

const PREVIEW_TAG = /\[preview\]/i;

/** @param {Record<string, string | undefined>} env @returns {{ build: boolean, reason: string }} */
export function ignoreBuildDecision(env) {
  if (env.VERCEL_ENV !== 'preview') return { build: true, reason: `Building: VERCEL_ENV is ${env.VERCEL_ENV || 'unset'}, not preview.` };
  if (PREVIEW_TAG.test(env.VERCEL_GIT_COMMIT_MESSAGE ?? '')) return { build: true, reason: 'Building this Preview: the commit message asks for [preview].' };
  return {
    build: false,
    reason: 'Skipping this Preview: add [preview] to the head commit message, or redeploy without the Ignore Build Step, to build one.',
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { build, reason } = ignoreBuildDecision(process.env);
  console.log(reason);
  process.exitCode = build ? 1 : 0;
}
