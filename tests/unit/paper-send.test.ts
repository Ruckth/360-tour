// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SendRow from "@/components/admin/customer-visit/money/pieces/SendRow";
import SendPaper from "@/components/admin/customer-visit/papers/SendPaper";

/** What the email, WhatsApp or LINE app opens with: the paper's name, the message and the paper's own link. */
vi.mock("convex/react", () => ({ useMutation: () => async () => ({ secret: "s3cret" }) }));

const paper = (language: "en" | "th", buyer: { email?: string; phone?: string }) => ({
  ref: { documentId: "d1" }, kind: "receipt", number: "R-000418", language, currency: "THB", totals: { total: 107000 }, left: null, dueDate: null,
  buyer: { name: "Example Guest", ...buyer }, events: [], actions: { send: { ok: true } },
}) as never;

let host: HTMLDivElement, root: Root;
/** Where the tap itself led: the app opens by itself, and the line "Message ready" is for when it didn't. */
let led: string[];
const draw = (node: ReactNode) => act(async () => root.render(node));
const tap = (name: RegExp) => act(async () => [...host.querySelectorAll("button")].find((button) => name.test(button.textContent!))!.click());
const opened = () => decodeURIComponent(host.querySelector("[role=status] a")!.getAttribute("href")!);
const row = (one: never) => draw(createElement(SendRow, { paper: one, all: [one], onOpen: () => {} }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  led = [];
  vi.stubGlobal("open", () => ({ location: { replace: (href: string) => led.push(href) }, close: () => {} }));
  vi.spyOn(window.location, "assign").mockImplementation((href) => { led.push(String(href)); });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const HERE = window.location.origin;
const MESSAGE = `Hello. Here is your receipt R-000418 for ฿1,070.00. ${HERE}/receipt/s3cret`;
const EMAIL = `mailto:guest@example.com?subject=Receipt R-000418&body=${MESSAGE}`;
const WHATSAPP = `https://wa.me/66810004821?text=${MESSAGE.replaceAll(" ", "+")}`;

it("one tap on a row writes the email or the WhatsApp message, in the paper's language", async () => {
  for (const [one, href] of [
    [paper("en", { email: "guest@example.com" }), EMAIL],
    [paper("en", { phone: "+66 81 000 4821" }), WHATSAPP],
    [paper("th", { email: "guest@example.com" }), `mailto:guest@example.com?subject=ใบเสร็จรับเงิน R-000418&body=สวัสดี นี่คือใบเสร็จรับเงิน R-000418 ยอด ฿1,070.00 ${HERE}/th/receipt/s3cret`],
  ] as const) {
    await draw(null);
    await row(one);
    await tap(/^Send to/);
    expect(opened()).toBe(href);
    expect(decodeURIComponent(led.at(-1)!)).toBe(href);
  }
});

it("the paper's own Send writes the same, and LINE as well", async () => {
  await draw(createElement(SendPaper, { paper: paper("en", { email: "guest@example.com", phone: "+66 81 000 4821" }), onBack: () => {} }));
  for (const [way, href] of [["WhatsApp", WHATSAPP], ["LINE", `https://line.me/R/share?text=${MESSAGE}`], ["Email", EMAIL]] as const) {
    await tap(new RegExp(`^${way}$`));
    await tap(/^Send by/);
    expect(opened()).toBe(href);
    expect(decodeURIComponent(led.at(-1)!)).toBe(href);
  }
});
