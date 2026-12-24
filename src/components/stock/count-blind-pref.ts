/** Whether a person last counted blind, remembered on this device. */
function blindCountStorageKey(staffKey?: string | null): string {
  const normalized = staffKey?.trim().toLowerCase();
  return normalized ? `stock:blind-count-pref:${normalized}` : "stock:blind-count-pref";
}

export function readBlindCountPref(defaultValue: boolean, staffKey?: string | null): boolean {
  if (typeof window === "undefined") return defaultValue;
  try {
    const raw = window.localStorage?.getItem(blindCountStorageKey(staffKey));
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage access errors in private contexts
  }
  return defaultValue;
}

export function writeBlindCountPref(value: boolean, staffKey?: string | null) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(blindCountStorageKey(staffKey), value ? "true" : "false");
  } catch {
    // Ignore storage access errors in private contexts
  }
}
