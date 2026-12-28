import { afterEach, describe, expect, it, vi } from "vitest";
import { GUIDES } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { staffCapabilities, type StaffRole } from "convex/shared/staffTypes";
import type { LlmResponse } from "../../convex/concierge/llm";
import { runAssistantLoop } from "../../convex/concierge/staffAssistantLoop";
import { staffAssistantSystemPrompt } from "../../convex/concierge/staffAssistantPrompt";
import { assistantToolsFor, HOW_TO_TOOL, howToFor, readHowTo, stillShown } from "../../convex/concierge/staffTasks/tools";

/* Ask AI's show_how_to: what it offers, what it costs, what it shows. */

const person = (role: StaffRole, companyScope = true) => ({ role, capabilities: staffCapabilities(role), companyScope });
const owner = person("owner"), guides = Object.values<Guide>(GUIDES);
const tool = (access = owner) => howToFor(access)!.tool;
const values = (access = owner, key = "guide") => howToFor(access)!.def.function.parameters.properties[key]?.enum;
afterEach(() => vi.unstubAllEnvs());

describe("the tool", () => {
  it("offers every guide by its `use` line, and only what the person may open", () => {
    expect(values()).toEqual([...guides.map(({ id }) => id), "none"]);
    const description = JSON.stringify(howToFor(owner)!.def.function.parameters);
    expect(description).toContain("stock.write_off (balances): broken, lost or expired items");
    for (const { use } of guides) expect(description).toContain(JSON.stringify(`): ${use}`).slice(1, -1));
    expect(values(person("cashier"))).toEqual(["checkout.sell_voucher", "checkout.sell_package", "none"]);
    expect(values(person("cashier"), "page")).toEqual(["checkout", "guest-transfers"]);
    expect(values(person("manager"), "page")).not.toContain("team");
    expect(values(person(null), "page")).toBeUndefined();
  });

  it("is not there while the guides are switched off, and neither are the prompt's lines about it", () => {
    expect(assistantToolsFor(owner).byName.get(HOW_TO_TOOL)?.type).toBe("howTo");
    vi.stubEnv("HOW_TO_GUIDES", "off");
    expect(assistantToolsFor(owner).byName.has(HOW_TO_TOOL)).toBe(false);
    expect(staffAssistantSystemPrompt([], 0)).not.toContain(HOW_TO_TOOL);
    expect(stillShown(owner, { guide: "stock.count" })).toBeNull();
  });

  // Every message pays for these characters. A guide adds its ID twice, its page and its `use` line, about 25 tokens.
  it("stays small: 1,500 characters with the prompt's lines, and each guide's own line", () => {
    const size = (some: Guide[]) => JSON.stringify(howToFor(owner, some)!.def.function).length;
    const prompt = staffAssistantSystemPrompt([], 0, true).length - staffAssistantSystemPrompt([], 0).length;
    expect(size([]) + prompt).toBeLessThanOrEqual(1_500);
    expect(size(guides) + prompt).toBeLessThanOrEqual(1_500 + guides.length * 130);
  });
});

describe("a call", () => {
  const read = (args: Record<string, unknown>, access = owner) => readHowTo(tool(access), { answer: " Type the number. ", ...args });

  it("opens a guide at a step, at the what if, or with Share, and leaves out what the guide does not have", () => {
    expect(read({ guide: "stock.count" })).toEqual({ answer: "Type the number.", howTo: { guide: "stock.count" } });
    expect(read({ guide: "stock.count", step: 3, share: true })).toMatchObject({ howTo: { guide: "stock.count", step: 3, share: true } });
    expect(read({ guide: "stock.count", path: "whatIf", step: 2 })).toMatchObject({ howTo: { guide: "stock.count", path: "whatIf", step: 2 } });
    for (const step of [0, 9, 1.5, "2"]) expect(read({ guide: "stock.count", step })).toEqual({ answer: "Type the number.", howTo: { guide: "stock.count" } });
    // Adding a product has no what if; a page belongs to "none" only.
    expect(read({ guide: "stock.add_product", path: "whatIf", page: "team", topic: "x" })).toEqual({ answer: "Type the number.", howTo: { guide: "stock.add_product" } });
  });

  it("without a guide names a page by its address, and drops one this person may not open", () => {
    expect(read({ guide: "none", page: "team", topic: "invite a cashier" })).toEqual({ answer: "Type the number.", howTo: { guide: "none", page: "/admin/settings?tab=team" }, topic: "invite a cashier" });
    expect(read({ guide: "none", page: "team" }, person("manager"))).toEqual({ answer: "Type the number.", howTo: { guide: "none" } });
    for (const page of ["/admin/settings", "https://evil.example", 4]) expect(read({ guide: "none", page })).toMatchObject({ howTo: { guide: "none" } });
  });

  it("shows nothing for a guide that does not exist, that is closed to them, or without an answer", () => {
    expect(read({ guide: "stock.fly" })).toEqual({ refused: expect.stringContaining("no such guide") });
    expect(read({ guide: "stock.count" }, person("cashier"))).toEqual({ refused: expect.stringContaining("no such guide") });
    expect(read({ guide: "stock.count", answer: " " })).toEqual({ refused: expect.stringContaining("answer") });
  });
});

describe("the turn", () => {
  /** Runs the scripted responses, each a list of calls or a text. */
  async function turn(...script: ([name: string, args: object][] | string)[]) {
    let asked = 0;
    const ran: string[] = [];
    const result = await runAssistantLoop({
      messages: [], tools: assistantToolsFor(owner), deadlineAt: Date.now() + 10_000,
      request: async (): Promise<LlmResponse> => {
        const next = script[asked++];
        return typeof next === "string" ? { content: next, finishReason: "stop" } as LlmResponse
          : { content: "Beside the call.", finishReason: "tool_calls", tool_calls: next.map(([name, args], at) => ({ id: `c${at}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) };
      },
      execute: async (run) => { ran.push(run.type); return { content: "{}", ...(run.type === "write" ? { changeId: "card" } : {}) }; },
    });
    return { result, asked, ran, errors: result.trace.map((call) => (JSON.parse(call.result) as { error?: string }).error) };
  }
  const count = [HOW_TO_TOOL, { guide: "stock.count", answer: "Type it." }] as [string, object];

  it("ends with the guide, and the answer is the reply", async () => {
    const { result, asked } = await turn([count]);
    expect(asked).toBe(1);
    expect(result).toMatchObject({ text: "Type it.", howTo: { guide: "stock.count" } });
  });

  it("never brings a card and a guide together, whichever came first", async () => {
    const guideFirst = await turn([count, ["run_resume_waiting_email", {}]]);
    expect(guideFirst).toMatchObject({ ran: [], errors: [undefined, "after_how_to"], result: { howTo: { guide: "stock.count" } } });
    expect(guideFirst.result.changeId).toBeUndefined();
    const cardFirst = await turn([["run_resume_waiting_email", {}], count], "Check the card.");
    expect(cardFirst).toMatchObject({ ran: ["write"], errors: [undefined, "one_at_a_time"], result: { text: "Check the card.", changeId: "card" } });
    expect(cardFirst.result.howTo).toBeUndefined();
  });

  it("goes on after a guide that does not exist", async () => {
    const { result, errors } = await turn([[HOW_TO_TOOL, { guide: "stock.fly", answer: "Fly." }]], [count]);
    expect(errors).toEqual(["invalid_args", undefined]);
    expect(result.howTo).toEqual({ guide: "stock.count" });
  });
});
