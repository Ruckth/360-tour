import { afterEach, beforeEach, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("@/lib/server/convex-read", () => ({ readConvex: () => read() }));

const profile = (contactPhone: string) => ({ businessName: "Resort", contactEmail: "", contactPhone, whatsapp: "", lineId: "", lineUrl: "", address: "", guestPolicy: { cancellationText: null } });
/** Settings, as the two public reads of one call answer. */
const settings = (contactPhone: string) => read.mockResolvedValueOnce(profile(contactPhone)).mockResolvedValueOnce({ paymentMethods: [] });
const load = async () => (await import("@/lib/server/contact-facts")).getContactFacts();

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); read.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

it("answers from the kept copy for a minute, then reads again before the page is built", async () => {
  settings("100");
  expect(await load()).toMatchObject({ contact: { contactPhone: "100" }, current: true });
  vi.advanceTimersByTime(59_000);
  expect(await load()).toMatchObject({ contact: { contactPhone: "100" }, current: true });
  expect(read).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(2_000);
  settings("200");
  expect(await load()).toMatchObject({ contact: { contactPhone: "200" }, current: true });
});

it("never calls a page shareable with contacts it could not read in time", async () => {
  read.mockReturnValue(new Promise(() => {}));
  const first = load();
  await vi.advanceTimersByTimeAsync(700);
  expect(await first).toEqual({ contact: null, current: false });
});

it("shows the old copy when reading again fails, and holds that page back", async () => {
  settings("100");
  await load();
  vi.advanceTimersByTime(61_000);
  read.mockResolvedValue(null);
  expect(await load()).toMatchObject({ contact: { contactPhone: "100" }, current: false });
});
