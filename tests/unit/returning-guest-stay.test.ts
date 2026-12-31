// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import messages from "../../messages/en.json";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";

/* A guest who comes back is picked from the saved ones, not typed again (New booking). */
const mutations = vi.hoisted(() => ({ createBooking: vi.fn() }));
const queries = vi.hoisted(() => ({ findGuests: vi.fn(), guestsToBook: vi.fn(), guestContact: vi.fn() }));
const preview = vi.hoisted(() => vi.fn());
const client = vi.hoisted(() => ({
  watchQuery: () => ({ localQueryResult: () => [], onUpdate: () => () => undefined }),
  query: (ref: unknown, args: unknown) => preview(args),
  mutation: vi.fn().mockResolvedValue(null),
}));
vi.mock("convex/react", () => ({
  useMutation: (ref: FunctionReference<"mutation">) => getFunctionName(ref) === "marketing/report:noteCouponRefusal" ? (args: unknown) => client.mutation(ref,args) : mutations[getFunctionName(ref).split(":").pop() as keyof typeof mutations],
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    return queries[getFunctionName(ref).split(":").pop() as keyof typeof queries]?.(args);
  },
  useConvex: () => client,
}));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/reui/phone-input", () => ({
  PhoneInput: ({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) =>
    createElement("input", { id, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }),
}));


let root: Root;
const intl = { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = async (id: string, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input(id)), "value")!.set!.call(input(id), value);
    input(id).dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
};
const saved = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Saved guests"] button')];
const submit = () => act(async () => (document.querySelector("form") as HTMLFormElement).requestSubmit());
const sent = () => mutations.createBooking.mock.calls.at(-1)![0] as Record<string, unknown>;
const villa = { _id: "p1", slug: "mossbell", name: "Mossbell Suite", maxGuests: 2, status: "active", pricePerNight: 450000, directDiscountPercent: 0, currency: "THB" } as never;
const booking = () => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(NewBookingDialog, {
  properties: [villa], prefill: { propertyId: "p1", checkIn: "2026-11-12", checkOut: "2026-11-14" }, onClose: vi.fn(), onCreated: vi.fn(), onBlockInstead: vi.fn(),
})))));
const maya = { customerId: "maya", name: "Maya Sample", contact: { kind: "phone", last4: "4821" }, last: null, sessions: [] };
const past = { guestName: "Maya Sample", guestPhone: "+66810004821", guestEmail: "maya@example.com", stays: 2, lastCheckIn: "2026-01-30" };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-07T03:00:00Z"));
  mutations.createBooking.mockReset().mockResolvedValue("b1");
  queries.findGuests.mockReset().mockReturnValue([past]);
  queries.guestsToBook.mockReset().mockImplementation((args: { query: string }) => ({ stays: [], before: "maya sample".startsWith(args.query.toLowerCase()) || args.query.includes("4821") ? [maya] : [], more: false }));
  queries.guestContact.mockReset().mockReturnValue({ phone: "+66810004821", email: "maya@example.com", language: "de" });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("103: New booking finds a saved guest by name, fills the form and links the stay", async () => {
  await booking();
  await type("nb-name", "May");
  expect(saved()).toHaveLength(1);
  await act(async () => saved()[0].click());
  expect([input("nb-name").value, input("nb-phone").value, input("nb-email").value]).toEqual(["Maya Sample", "+66810004821", "maya@example.com"]);
  await submit();
  expect(sent()).toMatchObject({ guestName: "Maya Sample", guestPhone: "+66810004821", guestEmail: "maya@example.com", customerId: "maya", guestLocale: "de" });
});

it("103: an earlier stay with the same name and contact is listed once; a typed new guest books as before", async () => {
  queries.findGuests.mockReturnValue([past, { ...past, guestPhone: "+66810007777" }]);
  await booking();
  await type("nb-phone", "+66810004821");
  expect(saved().map((b) => b.textContent)).toEqual([expect.stringContaining("Phone ending 4821"), expect.stringContaining("+66810007777")]);
  await type("nb-name", "Somebody New");
  await submit();
  expect(sent()).toMatchObject({ guestName: "Somebody New" });
  expect(sent().customerId).toBeUndefined();
});

it("a pasted guest who has been here before is offered, and a pick keeps what the paste filled in", async () => {
  queries.findGuests.mockReturnValue([]);
  await booking();
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Paste booking"))!.click());
  const box = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, "Guest name: Maya Smp\nPhone: +66 81 000 4821\nGuests: 1");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Fill in")!.click());
  await vi.waitFor(() => expect(input("nb-name").value).toBe("Maya Smp"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(saved().map((button) => button.textContent)).toEqual([expect.stringContaining("Phone ending 4821")]);
  await act(async () => saved()[0].click());
  expect([input("nb-name").value, input("nb-phone").value, input("nb-email").value]).toEqual(["Maya Sample", "+66810004821", "maya@example.com"]);
  await submit();
  expect(sent()).toMatchObject({ customerId: "maya", guestName: "Maya Sample", guests: 1 });
});
