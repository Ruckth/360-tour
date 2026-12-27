export type AdminClerkEnv = Record<string, string | undefined>;

export function isStartClerkConfigured(env: AdminClerkEnv = process.env): boolean {
  const publishableKey =
    env.VITE_CLERK_PUBLISHABLE_KEY ??
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ??
    env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secretKey = env.CLERK_SECRET_KEY;

  return Boolean(publishableKey) && !publishableKey?.includes("placeholder") && Boolean(secretKey);
}
