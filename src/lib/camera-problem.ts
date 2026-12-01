export type ScanProblem = "denied" | "noCamera" | "insecure" | "inUse" | "failed";

/**
 * Sorts a camera start failure. getUserMedia rejects with a DOMException whose name says why;
 * qr-scanner throws the string "Camera not found." when it can't open any camera.
 */
export function scanProblem(error: unknown): ScanProblem {
  const name = typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "noCamera";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "inUse";
  if (typeof error === "string" && /camera not found/i.test(error)) return "noCamera";
  return "failed";
}
