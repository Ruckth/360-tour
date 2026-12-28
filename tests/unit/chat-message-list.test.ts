// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatMessageList } from "@/components/ui/chat/chat-message-list";

/*
 * Which message a guest sees as the chat goes on. The page here has heights and a scroll position, and tells of a
 * scroll only when `told` lets it, as a busy phone does.
 */
const VIEW = 500;
type Item = { id: string; role: "user" | "assistant"; height: number };
let root: Root, list: HTMLElement, items: Item[], tell: boolean, moved: boolean, grown: Set<() => void>;
const top = (id: string) => items.slice(0, items.findIndex((item) => item.id === id)).reduce((sum, item) => sum + item.height, 0);
const told = async () => { if (!moved) return; moved = false; await act(async () => { list.dispatchEvent(new Event("scroll")); }); };

function layOut(node: HTMLElement) {
  let at = 0;
  const end = () => Math.max(0, items.reduce((sum, item) => sum + item.height, 0) - VIEW);
  Object.defineProperty(node, "clientHeight", { get: () => VIEW });
  Object.defineProperty(node, "scrollHeight", { get: () => end() + VIEW });
  Object.defineProperty(node, "scrollTop", {
    get: () => (at = Math.min(at, end())),
    set: (value: number) => { const next = Math.max(0, Math.min(value, end())); if (next !== at) moved = true; at = next; },
  });
  node.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
}

/** `toldFirst`: the browser tells of an earlier scroll before it tells of what has grown, as browsers do. */
async function show(next: Item[], toldFirst = false) {
  items = next;
  await act(async () => root.render(createElement(ChatMessageList, {
    ref: (node: HTMLDivElement | null) => { if (node && node !== list) { list = node; layOut(node); } },
    contentKey: items.map((item) => item.id).join(), asked: items.filter((item) => item.role === "user").length,
  }, items.map((item) => createElement("div", {
    key: item.id, "data-chat-role": item.role,
    ref: (node: HTMLElement | null) => { if (node) node.getBoundingClientRect = () => ({ top: top(item.id) - list.scrollTop }) as DOMRect; },
  })))));
  if (toldFirst) await told();
  for (const resized of grown) resized();
  if (tell) await told();
}
const say = (id: string, role: Item["role"], height: number) => show([...items, { id, role, height }]);
const remove = (id: string) => show(items.filter((item) => item.id !== id));
const readAt = async (at: number) => { list.scrollTop = at; await told(); };
/** Whether a message's first line is in view. */
const seen = (id: string) => top(id) >= list.scrollTop && top(id) < list.scrollTop + VIEW;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  grown = new Set();
  vi.stubGlobal("ResizeObserver", class { constructor(private run: () => void) {} observe() { grown.add(this.run); } disconnect() { grown.delete(this.run); } });
  tell = true; moved = false;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await show([]);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("shows a tall answer from its start, and stays there when more is written", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 200); await say("q2", "user", 50); await say("a2", "assistant", 900);
  expect(seen("a2")).toBe(true);
  const at = list.scrollTop;
  await say("staff", "assistant", 60);
  expect(list.scrollTop).toBe(at);
});

it("shows a quick answer that is there before the browser told of the move to the question", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900);
  tell = false;
  await say("q2", "user", 50);
  expect(seen("q2")).toBe(true);
  // The typing bubble comes and goes meanwhile.
  await say("typing", "assistant", 40); await remove("typing");
  await say("a2", "assistant", 300);
  expect([seen("q2"), seen("a2")]).toEqual([true, true]);
});

it("shows it too when something above had grown before the browser told of that move", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900);
  tell = false;
  await say("q2", "user", 50);
  await show(items.map((item) => (item.id === "a1" ? { ...item, height: 1100 } : item)), true);
  await say("a2", "assistant", 300);
  expect([seen("q2"), seen("a2")]).toEqual([true, true]);
});

it.each([["the top", 0], ["half way", 100]])("leaves a guest alone who went back to %s to read, until they ask again", async (_where, at) => {
  await say("q1", "user", 50); await say("a1", "assistant", 200); await say("q2", "user", 50); await say("a2", "assistant", 900);
  await readAt(at);
  await say("staff", "assistant", 60);
  expect(list.scrollTop).toBe(at);
  await say("q3", "user", 50);
  expect(seen("q3")).toBe(true);
});

it("leaves them alone too when a card had grown after its answer", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 200); await say("q2", "user", 50); await say("a2", "assistant", 60);
  await show(items.map((item) => (item.id === "a2" ? { ...item, height: 900 } : item)));
  expect(seen("a2")).toBe(true);
  await readAt(0);
  await say("staff", "assistant", 60);
  expect(list.scrollTop).toBe(0);
});

it("follows again when a guest who had left is back at the end in one move", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900); await say("q2", "user", 50); await say("a2", "assistant", 200);
  const end = list.scrollTop;
  await readAt(0); await readAt(end);
  await say("staff", "assistant", 200);
  expect(seen("staff")).toBe(true);
});

it("leaves a guest alone who scrolled back to exactly where the answer starts", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900);
  const start = list.scrollTop;
  await readAt(9999); await readAt(start);
  await say("staff", "assistant", 60);
  expect(list.scrollTop).toBe(start);
});

it("keeps a guest at the end of a tall answer when its card grows or staff write, however often", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900);
  await readAt(9999);
  const at = list.scrollTop;
  await show(items.map((item) => (item.id === "a1" ? { ...item, height: 930 } : item)));
  expect(list.scrollTop).toBe(at + 30);
  for (const id of ["s1", "s2", "s3", "s4", "s5", "s6"]) { await say(id, "assistant", 60); expect(seen(id)).toBe(true); }
  // A tall message would push what they are reading away: it waits below.
  const before = list.scrollTop;
  await say("tall", "assistant", 400);
  expect(list.scrollTop).toBe(before);
  // The arrow says that something is there.
  expect(document.querySelector('[aria-label="Scroll to bottom"]')).not.toBeNull();
  // Their next question and its answer come into view as ever.
  await say("q2", "user", 50); await say("a2", "assistant", 900);
  expect([seen("q2"), seen("a2")]).toEqual([true, true]);
});

/* Safari leaves the scroll position alone when something above changes its height; so does the page here. */
it("shows the answer from its start when something above it closes, also after a keyboard moved the guest to the end", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900); await say("q2", "user", 50);
  await readAt(list.scrollTop - 20); await readAt(9999);
  await say("a2", "assistant", 900);
  const start = list.scrollTop;
  expect(top("q2") - start).toBe(12);
  await show(items.map((item) => (item.id === "a1" ? { ...item, height: 700 } : item)));
  expect(top("q2") - list.scrollTop).toBe(12);
});

it("keeps a guest at the end of a tall answer when something above it opens or closes", async () => {
  await say("q1", "user", 50); await say("a1", "assistant", 900); await say("q2", "user", 50); await say("a2", "assistant", 900);
  await readAt(9999);
  for (const height of [1200, 600]) {
    await show(items.map((item) => (item.id === "a1" ? { ...item, height } : item)));
    expect(top("a2") + 900 - list.scrollTop).toBe(VIEW);
  }
});
