/** The massage booked last on this device, and the last length of each. */
const LAST_SERVICE_KEY = "admin.staff.lastServiceId";
/** As `{ [serviceId]: minutes }`. */
const LAST_LENGTHS_KEY = "admin.staff.lastDurations";

export function readLastService() {
  try {
    return window.localStorage.getItem(LAST_SERVICE_KEY);
  } catch {
    return null;
  }
}

export function readLastLengths(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(LAST_LENGTHS_KEY) ?? "{}");
    return value && typeof value === "object" ? (value as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function rememberMassage(serviceId: string, durationMin: number) {
  try {
    window.localStorage.setItem(LAST_SERVICE_KEY, serviceId);
    window.localStorage.setItem(LAST_LENGTHS_KEY, JSON.stringify({ ...readLastLengths(), [serviceId]: durationMin }));
  } catch {
    // Private mode or full storage: remembering is only a convenience.
  }
}
