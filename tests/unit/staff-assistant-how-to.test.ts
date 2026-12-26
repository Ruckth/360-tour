import { afterEach, describe, expect, it, vi } from "vitest";
import { GUIDES } from "convex/shared/guides";
import { matchGuide } from "convex/shared/guides/match";
import type { Guide } from "convex/shared/guides/types";
import { staffCapabilities, type StaffRole } from "convex/shared/staffTypes";
import type { LlmResponse } from "../../convex/concierge/llm";
import { runAssistantLoop } from "../../convex/concierge/staffAssistantLoop";
import { staffAssistantSystemPrompt } from "../../convex/concierge/staffAssistantPrompt";
import { assistantToolsFor, HOW_TO_TOOL, howToFor, readHowTo, stillShown } from "../../convex/concierge/staffTasks/tools";

/* Ask AI's show_how_to: what it offers, what it costs, what it shows,. */

const person = (role: StaffRole, companyScope = true) => ({ role, capabilities: staffCapabilities(role), companyScope });
const owner = person("owner"), guides = Object.values<Guide>(GUIDES);
const tool = (access = owner) => howToFor(access)!.tool;
const values = (access = owner, key = "guide") => howToFor(access)!.def.function.parameters.properties[key]?.enum;
afterEach(() => vi.unstubAllEnvs());

describe("the tool", () => {
  it("offers the pages a person may open, and no list of guides", () => {
    expect(values(owner, "page")).toContain("counts");
    expect(values(owner, "guide")).toBeUndefined();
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

  // Every message pays for these characters, so they must not grow with the guides.
  it("costs the same with 1 guide, 8 or 25, and stays under 2,000 characters with the prompt's lines", () => {
    const many = Array.from({ length: 25 }, (_, at) => ({ ...guides[at % guides.length]!, id: `extra.${at}` }));
    const size = (some: Guide[]) => JSON.stringify(howToFor(owner, some)!.def.function).length;
    expect(size(many)).toBe(size(guides.slice(0, 1)));
    expect(size(guides)).toBe(size(many));
    expect(size(many) + staffAssistantSystemPrompt([], 0, true).length - staffAssistantSystemPrompt([], 0).length).toBeLessThanOrEqual(2_000);
  });
});

describe("finding the guide", () => {
  it.each(guides)("$id is found by each of its topics, and no other guide claims them", (guide) => {
    for (const topic of guide.topics) expect(matchGuide(guides, topic)).toEqual({ guide, exact: true });
  });

  it("reads a topic by its words, in any order, and then the page's guide that shares one of substance", () => {
    expect(matchGuide(guides, "How to count the stock")).toMatchObject({ guide: { id: "stock.count" }, exact: true });
    expect(matchGuide(guides, "count bottles on shelves", "/admin/stock/counts")).toMatchObject({ guide: { id: "stock.count" }, exact: false });
    // A word many jobs share, or another job on the same page, is not enough.
    expect(matchGuide(guides, "change cancellation policy", "/admin/settings")).toBeNull();
    expect(matchGuide(guides, "count bottles", "/admin/stock/valuation")).toBeNull();
    expect(matchGuide(guides, "", "/admin/stock/counts")).toBeNull();
  });
});

describe("a call", () => {
  const read = (args: Record<string, unknown>, access = owner) => readHowTo(tool(access), { answer: " Type the number. ", ...args });

  it("opens a guide at a step, at the what if, or with Share, and leaves out what the guide does not have", () => {
    const count = { page: "counts", topic: "count stock" };
    expect(read(count)).toEqual({ answer: "Type the number.", howTo: { guide: "stock.count" } });
    expect(read({ ...count, step: 3, share: true })).toMatchObject({ howTo: { guide: "stock.count", step: 3, share: true } });
    expect(read({ ...count, path: "whatIf", step: 2 })).toMatchObject({ howTo: { guide: "stock.count", path: "whatIf", step: 2 } });
    for (const step of [0, 9, 1.5, "2"]) expect(read({ ...count, step })).toEqual({ answer: "Type the number.", howTo: { guide: "stock.count" } });
    // Adding a product has no what if.
    expect(read({ page: "products", topic: "add a product", path: "whatIf" })).toEqual({ answer: "Type the number.", howTo: { guide: "stock.add_product" } });
  });

  it("counts the topic when the page's guide was only the closest one", () => {
    expect(read({ page: "counts", topic: "count bottles" })).toEqual({ answer: "Type the number.", howTo: { guide: "stock.count" }, topic: "count bottles" });
  });

  it("without a guide names a page by its address, and drops one this person may not open", () => {
    expect(read({ page: "team", topic: "invite a cashier" })).toEqual({ answer: "Type the number.", howTo: { guide: "none", page: "/admin/settings?tab=team" }, topic: "invite a cashier" });
    expect(read({ page: "team", topic: "invite a cashier" }, person("manager"))).toEqual({ answer: "Type the number.", howTo: { guide: "none" }, topic: "invite a cashier" });
    for (const page of ["/admin/settings", "https://evil.example", 4]) expect(read({ page, topic: "x" })).toMatchObject({ howTo: { guide: "none" } });
  });

  it("finds no guide that is closed to them, and shows nothing without an answer", () => {
    expect(read({ page: "counts", topic: "count stock" }, person("cashier"))).toMatchObject({ howTo: { guide: "none" } });
    expect(read({ topic: "count stock", answer: " " })).toEqual({ refused: expect.stringContaining("answer") });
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
  const count = [HOW_TO_TOOL, { page: "counts", topic: "count stock", answer: "Type it." }] as [string, object];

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

  it("goes on after a call with no answer", async () => {
    const { result, errors } = await turn([[HOW_TO_TOOL, { topic: "count stock" }]], [count]);
    expect(errors).toEqual(["invalid_args", undefined]);
    expect(result.howTo).toEqual({ guide: "stock.count" });
  });
});
