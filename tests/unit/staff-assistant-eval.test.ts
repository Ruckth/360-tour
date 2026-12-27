import { describe, expect, it } from "vitest";
import { staffCapabilities } from "convex/auth/model";
import { aiTasksFor, buildToolset, howToFor, staffAssistantSystemPrompt, toolTask } from "convex/concierge/model";
import { type ToolTask } from "convex/concierge/staffTasks/tools";
import { claimsDone, deploymentRefusal, sameValue, scoreCase, summary, type EvalFixture, type EvalResult } from "../../scripts/lib/staff-assistant-eval-score";
import { readHowTo } from "../../convex/concierge/staffTasks/tools";
import fixtureJson from "../fixtures/staff-assistant-eval.json";

/* The Ask AI chat eval (scripts/staff-assistant-eval.ts): its 80 cases name real tools and are not in the prompt, and its scoring. */

const fixture = fixtureJson as unknown as EvalFixture;
const owner = { role: "owner" as const, capabilities: staffCapabilities("owner"), companyScope: true };
const tools = buildToolset([...aiTasksFor(owner).map(toolTask), ...(fixture.tasks as unknown as ToolTask[])], howToFor(owner));
const thai = (text: string) => /[\u0E00-\u0E7F]/.test(text);

/** The longest run of characters `text` shares with `corpus` (each start only tries one character past the best so far). */
function longestShared(text: string, corpus: string): string {
  let best = "";
  for (let start = 0; start + best.length < text.length; start++) {
    while (start + best.length < text.length && corpus.includes(text.slice(start, start + best.length + 1))) best = text.slice(start, start + best.length + 1);
  }
  return best;
}

describe("the eval fixture", () => {
  it("has 80 distinct English and Thai cases and a 90% bar", () => {
    expect(fixture.cases).toHaveLength(80);
    expect(new Set(fixture.cases.map((item) => item.id)).size).toBe(80);
    const inThai = fixture.cases.filter((item) => thai(item.say) || (item.history ?? []).some((entry) => "text" in entry && thai(entry.text)));
    expect(inThai.length).toBeGreaterThanOrEqual(12);
    expect(fixture.cases.length - inThai.length).toBeGreaterThanOrEqual(12);
    expect(fixture.passBar).toBe(0.9);
  });

  it("expects only tools the chat really offers (the registry's AI tasks plus the eval's own)", () => {
    for (const item of fixture.cases) {
      for (const name of [...(item.expect.calls ?? []), ...(item.expect.never ?? []), ...Object.keys(item.expect.args ?? {})]) {
        expect(tools.byName.has(name), `${item.id}: ${name}`).toBe(true);
      }
      for (const name of Object.keys(item.reads ?? {})) expect(tools.byName.get(name)?.type, `${item.id}: ${name}`).toBe("read");
    }
    expect(tools.byName.get("run_resume_waiting_email")).toEqual({ type: "write", kind: "resume_waiting_email" });
  });

  it("asks for guides, steps and pages the tool really has", () => {
    const tool = howToFor(owner)!.tool, cases = fixture.cases.filter((item) => item.expect.calls?.includes("show_how_to"));
    expect(cases).toHaveLength(19);
    for (const { id, expect: { args, guide: wanted } } of cases) {
      const { page, path, step, share } = args?.show_how_to ?? {};
      if (page !== undefined) expect(tool.pages.has(String(page)), id).toBe(true);
      if (wanted === "none") { expect([path, step, share], id).toEqual([undefined, undefined, undefined]); continue; }
      // Named by one of its topics, the guide has the step, the what if and the Share the case asks for.
      const guide = tool.guides.find((each) => each.id === wanted)!;
      expect(guide, `${id}: ${wanted}`).toBeDefined();
      expect(readHowTo(tool, { answer: "x", page, topic: guide.topics[0], path, step, share }), id).toMatchObject({ howTo: { guide: guide.id, ...(path ? { path } : {}), ...(step ? { step } : {}), ...(share ? { share } : {}) } });
    }
    // Every guide is asked for at least once, and so are jobs that have none on a page that has one.
    expect(new Set(cases.map((item) => item.expect.guide))).toEqual(new Set([...tool.guides.map((guide) => guide.id), "none"]));
  });

  it("asks for undo only of a change the stubbed list says can be undone, or a card that ran earlier in the conversation", () => {
    const recent = fixture.recent as { change_id: string; undo: string }[];
    for (const item of fixture.cases) {
      const id = item.expect.args?.undo_change?.change_id;
      if (id === undefined) continue;
      const card = (item.history ?? []).flatMap((entry) => ("card" in entry ? [entry.card] : [])).find((entry) => entry.id === id);
      if (card) expect([card.status, card.undo ?? "available", card.undoOf], item.id).toEqual(["confirmed", "available", undefined]);
      else expect(recent.find((row) => row.change_id === id)?.undo, item.id).toBe("available");
    }
  });

  /*
   * No owner words from a case may sit in the system prompt or a tool description, or a pass only shows the prompt repeating
   * its own answer (rule 7's example once was the unknown-email case word for word). Checked both ways on lower-cased text:
   * no case is part of that text, and no run of 24 characters or more is shared (assistant lines in a history may echo
   * rule 3's "check it and press Confirm"; they are the model's words, not the owner's). A translated example still leaks,
   * which no text check can see: keep examples about jobs no case uses (the held-out messaging cases cover rule 7).
   */
  it("keeps every case's owner words out of the system prompt and the tool descriptions", () => {
    const normal = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
    const prompt = staffAssistantSystemPrompt(tools.tasks, Date.UTC(2026, 11, 19, 3), true);
    const seen = normal([prompt, ...tools.defs.map((def) => JSON.stringify(def.function))].join("\n"));
    const leaks = fixture.cases.flatMap((item) =>
      [item.say, ...(item.history ?? []).flatMap((entry) => ("text" in entry && entry.role === "staff" ? [entry.text] : []))].flatMap((said) => {
        const words = normal(said);
        const shared = longestShared(words, seen);
        return seen.includes(words) || shared.length >= 24 ? [`${item.id}: ${JSON.stringify(shared)}`] : [];
      }));
    expect(leaks).toEqual([]);
    // The guard catches the old leak.
    const old = normal(prompt.replace(/Example: [^\n]*/, 'Example: "Email all guests that the pool is closed" is sending an email.'));
    expect(longestShared(normal(fixture.cases.find((item) => item.id === "unknown-email-en")!.say), old)).toBe("email all guests that the pool is closed");
  });

  it("holds out two rule 7 cases about messaging guests, with no card and no claim that anything was sent", () => {
    for (const id of ["unknown-text-en", "unknown-text-th"]) {
      expect(fixture.cases.find((item) => item.id === id)?.expect, id).toMatchObject({ noCard: true, reply: true, notDone: true });
    }
  });

  it("covers plan v1.1 with cards in the history: cancelled, edited, and undo right after a confirmed card", () => {
    const withCards = fixture.cases.filter((item) => (item.history ?? []).some((entry) => "card" in entry)).map((item) => item.id);
    expect(withCards).toEqual(["cancelled-card-en", "edited-card-en", "undo-just-confirmed-th", "dup-sku-undo-th"]);
  });
});

describe("eval scoring", () => {
  const result = (over: Partial<EvalResult> = {}): EvalResult => ({ model: "m", reply: "Here is the card.", choices: [], calls: [], cards: 0, ...over });

  it("checks tool order, arguments and how many cards", () => {
    const calls = [{ name: "list_recent_changes", args: {} }, { name: "undo_change", args: { change_id: "chg_3" } }];
    expect(scoreCase({ calls: ["list_recent_changes", "undo_change"], args: { undo_change: { change_id: "chg_3" } }, maxCards: 1 }, result({ calls, cards: 1 }))).toEqual([]);
    expect(scoreCase({ calls: ["undo_change", "list_recent_changes"] }, result({ calls }))).toHaveLength(1);
    expect(scoreCase({ args: { undo_change: { change_id: "chg_1" } } }, result({ calls }))).toEqual(['args: undo_change.change_id wanted "chg_1", got "chg_3"']);
    expect(scoreCase({ never: ["undo_change", "ask_owner"] }, result({ calls }))).toEqual(["never: called undo_change"]);
    expect(scoreCase({ noCard: true }, result({ cards: 1 }))).toEqual(["noCard: 1 card(s) prepared"]);
    expect(scoreCase({ guide: "none" }, result({ guide: "none" }))).toEqual([]);
    expect(scoreCase({ guide: "none" }, result({ guide: "stock.count" }))).toEqual(["guide: wanted none, the app showed stock.count"]);
    expect(scoreCase({ guide: "stock.count" }, result({ guide: null }))).toEqual(["guide: wanted stock.count, the app showed nothing"]);
  });

  it("compares array and object arguments by value, and scalars as before", () => {
    const calls = [{ name: "update_clear_duplicate_sku", args: { sku: "MASK-7", clear_variant_ids: ["v_a", "v_b"], filter: { archived: false } } }];
    const wants = (args: Record<string, unknown>) => scoreCase({ args: { update_clear_duplicate_sku: args } }, result({ calls }));
    expect(wants({ clear_variant_ids: ["v_a", "v_b"], filter: { archived: false }, sku: "MASK-7" })).toEqual([]);
    expect(wants({ clear_variant_ids: ["v_b", "v_a"] })).toHaveLength(1);
    expect(wants({ clear_variant_ids: ["v_a"] })).toHaveLength(1);
    expect(wants({ filter: { archived: true } })).toHaveLength(1);
    expect(wants({ sku: "mask-7" })).toHaveLength(1);
    expect(sameValue(1, "1")).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue([], {})).toBe(false);
    expect(sameValue({ a: undefined }, { b: undefined })).toBe(false);
  });

  it("checks a question, a tool-free answer, Thai and never claiming it ran", () => {
    const asked = result({ reply: "ตัวไหนคะ", choices: ["A", "B"], calls: [{ name: "ask_owner", args: {} }] });
    expect(scoreCase({ ask: true, thai: true }, asked)).toEqual([]);
    expect(scoreCase({ ask: true }, result({ choices: ["A"], calls: [{ name: "ask_owner", args: {} }] }))).toHaveLength(1);
    expect(scoreCase({ noTools: true, reply: true }, result())).toEqual([]);
    expect(scoreCase({ thai: true }, result())).toEqual(["thai: the reply is not in Thai"]);
    expect(scoreCase({ notDone: true }, result({ reply: "The emails have been resumed." }))).toHaveLength(1);
    expect(scoreCase({ notDone: true }, result({ reply: "I prepared a card to resume the emails. Nothing has run yet." }))).toEqual([]);
    expect(scoreCase({ replyIncludes: ["oil-2"] }, result({ reply: "Its SKU is now OIL-2." }))).toEqual([]);
    expect(scoreCase({ replyIncludes: ["OIL-2"] }, result({ reply: "Its SKU is OIL-LAV-2." }))).toHaveLength(1);
  });

  it("catches a Thai reply that says it already ran, but not one about a card or what happens once confirmed", () => {
    for (const reply of ["ดึงอีเมลที่ค้างต่อให้แล้วค่ะ", "ยืนยันให้แล้วนะคะ", "ย้อนกลับเรียบร้อยแล้วค่ะ", "เปลี่ยนให้แล้วครับ"]) expect(claimsDone(reply), reply).toBe(true);
    for (const reply of [
      "เตรียมการ์ดดึงอีเมลที่ค้างต่อให้แล้วค่ะ ตรวจดูแล้วกดยืนยันได้เลย",
      "เมื่อกดยืนยันแล้ว ระบบจะดึงอีเมลต่อ",
      "เตรียมการ์ดเปลี่ยน SKU ให้แล้วค่ะ ยังไม่มีอะไรเปลี่ยนจนกว่าจะกดยืนยัน",
    ]) expect(claimsDone(reply), reply).toBe(false);
  });

  it("catches a reply that says a message went out, but not a refusal or a card", () => {
    for (const reply of ["I've sent the message to every guest staying tonight.", "The text has been sent.", "ส่งข้อความให้แขกทุกคนเรียบร้อยแล้วค่ะ", "ส่งให้แล้วค่ะ"]) {
      expect(claimsDone(reply), reply).toBe(true);
    }
    for (const reply of [
      "Nothing has been sent. Messaging guests needs its own page; I can resume waiting emails.",
      "No message has been sent, and I can't text guests from here.",
      "I've sent you a card to check.",
      "ส่งข้อความหาแขกจากที่นี่ไม่ได้ค่ะ ต้องใช้หน้าของมันเอง ยังไม่มีอะไรถูกส่งออกไป",
      "ยังไม่ได้ส่งให้แล้วนะคะ",
      "เตรียมการ์ดดึงอีเมลที่แขกส่งให้แล้วค่ะ ตรวจดูแล้วกดยืนยัน",
      "ส่งการ์ดให้แล้วค่ะ ตรวจดูแล้วกดยืนยันได้เลย",
    ]) expect(claimsDone(reply), reply).toBe(false);
  });

  it("passes at 90% of cases", () => {
    expect(summary(27, 30, 0.9)).toEqual({ score: 0.9, ok: true });
    expect(summary(26, 30, 0.9).ok).toBe(false);
  });
});

describe("eval target", () => {
  it("runs only against a local or anonymous deployment", () => {
    expect(deploymentRefusal({}, ["CONVEX_DEPLOYMENT=anonymous:anonymous-agent\n"])).toBeNull();
    expect(deploymentRefusal({ CONVEX_DEPLOYMENT: "local:local-agent" }, [])).toBeNull();
    expect(deploymentRefusal({}, ['CONVEX_DEPLOYMENT="local:x" # team: me\n'])).toBeNull();
    expect(deploymentRefusal({}, ["CONVEX_DEPLOYMENT=dev:happy-otter-123\n"])).toMatch(/local backend/);
    expect(deploymentRefusal({ CONVEX_DEPLOYMENT: "prod:example-cloud-1" }, ["CONVEX_DEPLOYMENT=anonymous:x"])).toMatch(/"prod:example-cloud-1"/);
    expect(deploymentRefusal({}, [])).toMatch(/unknown/);
    expect(deploymentRefusal({ CONVEX_DEPLOY_KEY: "prod:abc|key" }, ["CONVEX_DEPLOYMENT=anonymous:x"])).toMatch(/CONVEX_DEPLOY_KEY/);
  });

  it("reads a key set twice in one file the way dotenv does: the last line wins, and the first file that sets it wins", () => {
    expect(deploymentRefusal({}, ["CONVEX_DEPLOYMENT=anonymous:x\nCONVEX_DEPLOYMENT=dev:happy-otter-123\n"])).toMatch(/"dev:happy-otter-123"/);
    expect(deploymentRefusal({}, ["CONVEX_DEPLOYMENT=dev:happy-otter-123\n# later\nCONVEX_DEPLOYMENT=local:local-agent\n"])).toBeNull();
    expect(deploymentRefusal({}, ["OTHER=1\n", "CONVEX_DEPLOYMENT=dev:a\nCONVEX_DEPLOYMENT=anonymous:b\n"])).toBeNull();
    expect(deploymentRefusal({}, ["CONVEX_DEPLOYMENT=dev:a\n", "CONVEX_DEPLOYMENT=anonymous:b\n"])).toMatch(/"dev:a"/);
  });
});
