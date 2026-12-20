import { vi } from 'vitest';
import rateLimiter from '@convex-dev/rate-limiter/test';
/** Register real component schemas/functions in every isolated Convex test database. */
vi.mock('convex-test', async importOriginal => {
  const original = await importOriginal<typeof import('convex-test')>();
  return { ...original, convexTest: (...args: Parameters<typeof original.convexTest>) => {
    const t = original.convexTest(...args);
    rateLimiter.register(t);
    return t;
  } };
});
/**
 * Existing Convex tests drive each turn as soon as it is accepted, so they run with burst coalescing off
 * (`QUIET_MS=0`, the old immediate scheduling). convex/messaging/burst.test.ts stubs the production window.
 */
process.env.QUIET_MS ??= '0';
/**
 * convex-test runs every function in this process, so the test backend reports a local URL like `bun run dev` does.
 * Eval and fixture commands refuse anywhere else (convex/maintenance/localOnly.ts); tests stub a cloud URL to check that.
 */
process.env.CONVEX_CLOUD_URL ??= 'http://127.0.0.1:3210';
