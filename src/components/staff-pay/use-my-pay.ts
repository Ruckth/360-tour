/** The self-service page stays unavailable until the linked-account query ships. */
export const myPayAvailable = () => false;

export function useMyPayAvailable(): boolean {
  return myPayAvailable();
}
