/** The sign-in address inside Clerk's public key: `pk_live_` and the host in base64, ended by `$`. */
function clerkHost(key: string | undefined) {
  try {
    const host = /^pk_(?:live|test)_(.+)$/.exec(key ?? "")?.[1];
    return host ? /^([\w.-]+)\$$/.exec(atob(host))?.[1] : undefined;
  } catch {
    return undefined;
  }
}
function origin(url: string | undefined) {
  try { return url ? new URL(url).origin : undefined; } catch { return undefined; }
}

/**
 * Every page first needs sign-in and the database, each on an address of its own. The browser connects to both as it
 * reads the head of the page, not when the scripts get to them. The addresses are the settings the app itself uses.
 */
export function preconnectLinks({ convexUrl, clerkKey }: { convexUrl: string | undefined; clerkKey: string | undefined }) {
  const host = clerkHost(clerkKey);
  return [host && `https://${host}`, origin(convexUrl)].flatMap((href) => href ? [{ rel: "preconnect", href, crossOrigin: "anonymous" as const }] : []);
}
