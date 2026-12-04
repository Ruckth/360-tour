import { seedEmpty } from './seed-empty.mjs';
import { disabledServiceKeys, disabledServices } from './local-integration-config.mjs';

/** Installed `convex env list` prints NAME=value, quoting nonempty multiline values.
 * Empty values alone are safe. Never include provider values in an error or log.
 * @param {string} listing
 */
export function assertPreviewProvidersDisabled(listing) {
  const forbidden = disabledServiceKeys.filter(name =>
    new RegExp(`^${name}=.+`, 'm').test(listing));
  if (forbidden.length) throw new Error(`Disable Preview provider variables before pushing: ${forbidden.join(', ')}`);
}

export const productionSiteDomain = 'helpgueststay.com';
/** A seeded Preview may carry push invalidation only toward its own Vercel Preview host:
 * this deployment (`VERCEL_URL`) or its branch alias (`VERCEL_BRANCH_URL`, stable across
 * redeploys). Production (the site domain, its subdomains and Vercel's production URL) and
 * every other host are refused. Unset or empty is the normal path. Never echo the value.
 * @param {string} listing @param {Record<string, string | undefined>} env
 */
export function assertPreviewInvalidationOrigin(listing, env) {
  const raw = /^START_VILLA_INVALIDATION_ORIGIN=(.*)$/m.exec(listing)?.[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  if (!raw) return;
  /** @param {string} why @returns {never} */
  const fail = (why) => { throw new Error(`Preview refuses START_VILLA_INVALIDATION_ORIGIN: ${why}`); };
  const url = URL.canParse(raw) ? new URL(raw) : fail('not a URL');
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) fail('must be an exact https origin');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  /** @param {string | undefined} value */
  const hostOf = (value) => (value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '').replace(/\.$/, '');
  const production = [productionSiteDomain, hostOf(env.VERCEL_PROJECT_PRODUCTION_URL)].filter(Boolean);
  if (production.some((name) => host === name || host.endsWith(`.${name}`))) fail('points at the production site');
  const own = [hostOf(env.VERCEL_URL), hostOf(env.VERCEL_BRANCH_URL)].filter(Boolean);
  if (!own.includes(host)) fail("must be this Preview's own deployment or branch host");
}

/** Pin disabled values so a dotenv loader cannot restore business credentials.
 * @param {NodeJS.ProcessEnv} env @param {string} url
 */
export function previewFrontendEnvironment(env, url) {
  const siteUrl = env.VERCEL_URL ? `https://${env.VERCEL_URL}` : '';
  const cloud = previewUrl(url), site = cloud.replace('.convex.cloud', '.convex.site');
  return {
    ...env, ...disabledServices, NEXT_PUBLIC_CONVEX_URL: cloud, VITE_CONVEX_URL: cloud,
    NEXT_PUBLIC_CONVEX_SITE_URL: site, VITE_CONVEX_SITE_URL: site,
    SITE_URL: siteUrl, NEXT_PUBLIC_SITE_URL: siteUrl, VITE_SITE_URL: siteUrl,
    VITE_CLERK_PUBLISHABLE_KEY: env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  };
}

export const protectedDeployments = ['wary-toad-189', 'optimistic-turtle-573'];
/** Project-scoped Preview Deploy Key: preview:<team>:<project>|<secret>. */
export const previewKeyPattern = /^preview:([a-z0-9-]+):([a-z0-9-]+)\|([^\s|]+)$/;
/** Branches that may own a Preview; cleanup applies the same rule.
 * @param {string | undefined} branch @param {string | undefined} defaultBranch @returns {branch is string}
 */
export function previewBranchAllowed(branch, defaultBranch) {
  return !!defaultBranch && !!branch && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) && ![defaultBranch, 'main', 'master', 'default', 'production', 'prod', 'dev'].includes(branch) && !branch.includes('..') && !branch.endsWith('/');
}
/** @param {string} message */
export const previewFailureHint = (message) => message.includes('DeploymentQuotaReached') ? 'Convex preview quota is full: run the "Convex preview cleanup" workflow (gh workflow run convex-preview-cleanup.yml -f dry_run=false), then Redeploy.\n' : '';
/** @param {Record<string, string | undefined>} env */
export function previewConfiguration(env) {
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview' || env.VERCEL_GIT_REPO_OWNER !== 'Ruckth' || env.VERCEL_GIT_REPO_SLUG !== '360-tour') throw new Error('Preview build requires the Ruckth/360-tour Vercel Git Preview environment');
  const match = previewKeyPattern.exec(env.CONVEX_DEPLOY_KEY || '');
  if (!match || !env.CONVEX_PREVIEW_TEAM || !env.CONVEX_PREVIEW_PROJECT || match[1] !== env.CONVEX_PREVIEW_TEAM || match[2] !== env.CONVEX_PREVIEW_PROJECT) throw new Error('Use the matching project-scoped Preview Deploy Key and explicit CONVEX_PREVIEW_TEAM/CONVEX_PREVIEW_PROJECT; personal, project-admin and deployment keys are refused');
  const branch = env.VERCEL_GIT_COMMIT_REF;
  const defaultBranch = env.CONVEX_PREVIEW_DEFAULT_BRANCH;
  if (!previewBranchAllowed(branch, defaultBranch)) throw new Error('Preview requires a non-default Git branch and CONVEX_PREVIEW_DEFAULT_BRANCH');
  for (const key of ['CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY', 'CONVEX_OVERRIDE_ACCESS_TOKEN', 'CONVEX_OVERRIDE_DEPLOYMENT_URL']) if (env[key]) throw new Error(`Preview refuses conflicting ${key}`);
  return { branch, team: match[1], project: match[2] };
}

/** @param {string} url */
export function previewUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !/^[a-z0-9]+(?:-[a-z0-9]+)+\.convex\.cloud$/.test(parsed.hostname) || parsed.port || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash || protectedDeployments.some(name => parsed.hostname === `${name}.convex.cloud`)) throw new Error('Refusing shared, production or noncanonical Preview URL');
  return parsed.origin;
}

/** dashboard --no-open uses the branch-authorized deployment's metadata, not a system RPC.
 * @param {string} dashboard
 */
export function previewDashboardTarget(dashboard) {
  const parsed = new URL(dashboard);
  const match = /^\/d\/([a-z0-9]+(?:-[a-z0-9]+)+)$/.exec(parsed.pathname);
  if (parsed.origin !== 'https://dashboard.convex.dev' || parsed.username || parsed.password || parsed.search || parsed.hash || !match) throw new Error('Invalid branch-authorized Preview dashboard identity');
  return previewUrl(`https://${match[1]}.convex.cloud`);
}

/** All callers cross this ordering seam; no frontend build can precede backend/seed success.
 * @param {{deploy: () => Promise<string>, resolve: () => Promise<string>, seed: () => Promise<unknown>, build: (url: string) => Promise<void>}} steps
 */
export async function buildSeededPreview(steps) {
  const url = previewUrl(await steps.deploy());
  // --preview-name uses CLI authorize_preview, scoped by the project Preview key.
  if (previewUrl(await steps.resolve()) !== url) throw new Error('Deployed URL differs from project/branch-authorized preview');
  const state = await seedEmpty(steps.seed);
  await steps.build(url);
  return state;
}
