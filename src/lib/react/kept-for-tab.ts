/*
 * What one person had typed or was looking at, kept for this tab's session only (sessionStorage): a refresh or coming
 * back through the menu finds it, and Sign out drops it (`releaseSession`). For what must not stand in an address,
 * such as a searched guest name.
 */
const PREFIX = "kept:";
type Kept = { owner: string; day?: string; value: string };

/** `day`: kept for that day only. */
export function readKept(name: string, owner: string, day?: string): string | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(PREFIX + name) ?? "null") as Kept | null;
    return kept && kept.owner === owner && kept.day === day && typeof kept.value === "string" ? kept.value : null;
  } catch {
    return null;
  }
}

export function keep(name: string, owner: string, value: string | null, day?: string) {
  try {
    if (value) sessionStorage.setItem(PREFIX + name, JSON.stringify({ owner, day, value } satisfies Kept));
    else sessionStorage.removeItem(PREFIX + name);
  } catch { /* Storage is optional. */ }
}

export function forgetKept() {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
  } catch { /* Nothing kept. */ }
}
