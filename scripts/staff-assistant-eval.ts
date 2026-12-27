/**
 * Ask AI chat eval: about 100 owner phrasings in English and Thai through the real prompt, tools, model and loop
 * (convex/maintenance/staffAssistantEval.ts:evalCase). Every tool is stubbed from the fixture, so nothing is read or
 * written and no card is made, but it calls the model: run it only against a LOCAL Convex backend. Pass bar: 90% of cases.
 *
 *   bun run eval:staff-assistant [case-filter] [options]        # --help lists them; VERBOSE=1 prints every reply
 *
 * Each run writes output/ai-eval/<time>-staff-<model>.json, with the reason, tokens, cost and time of every case.
 */
import { readFileSync } from "node:fs";
import {
  brokenAnswers, Budget, convexRun, EVAL_OPTIONS, isInterrupted, parseEvalArgs, spendLine, spendOfCase, withEvalModel, writeResult, type AiCall, type CaseSpend,
} from "./lib/ai-eval-run.ts";
import { percentile } from "./lib/ai-booking-eval-core.ts";
import { scoreCase, summary, type EvalFixture, type EvalResult } from "./lib/staff-assistant-eval-score.ts";

const args = parseEvalArgs(process.argv.slice(2));
if (args.help) {
  console.log(`bun run eval:staff-assistant [case-filter] [options]\n\n${EVAL_OPTIONS}`);
  process.exit(0);
}

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/staff-assistant-eval.json", import.meta.url), "utf8")) as EvalFixture;
const filter = args.positionals[0]?.toLowerCase();
const selected = fixture.cases.filter((item) => !filter || item.id.includes(filter));

type CaseResult = EvalResult & { ms: number; aiCalls: AiCall[]; failed: string | null };

withEvalModel("staff", args, () => {
  const budget = new Budget(args.maxUsd);
  const createdAt = new Date().toISOString();
  const cases: ({ id: string; passed: boolean; why: string[]; ms: number | null } & CaseSpend)[] = [];
  let model = args.model ?? "";
  let path = "";

  for (const item of selected) {
    if (budget.stopped) break;
    let failures: string[];
    let result: CaseResult | null = null;
    try {
      result = convexRun<CaseResult>("maintenance/staffAssistantEval:evalCase", {
        say: item.say,
        ...(item.history ? { history: item.history } : {}),
        tasks: fixture.tasks,
        reads: { ...fixture.reads, ...item.reads },
        recent: fixture.recent,
      });
      model = result.model;
      budget.add(result.aiCalls);
      failures = [...(result.failed ? [`the turn broke off: ${result.failed}`] : []), ...scoreCase(item.expect, result)];
    } catch (error) {
      if (isInterrupted(error)) { budget.stopped = "Ctrl-C"; break; }
      budget.addUnknown();
      failures = [`crashed: ${String(error).slice(0, 300)}`];
    }
    // An answer refused, cut off or never given is a failed case, also when the sentence shown instead happens to pass the checks.
    failures.push(...brokenAnswers(result?.aiCalls ?? []));
    const passed = failures.length === 0;
    cases.push({ id: item.id, passed, why: failures, ms: result?.ms ?? null, ...spendOfCase(result?.aiCalls ?? []) });
    console.log(`${passed ? "PASS" : "FAIL"} ${item.id}`);
    if (result && (!passed || process.env.VERBOSE)) {
      console.log(`  calls: ${result.calls.map((call) => `${call.name}(${JSON.stringify(call.args)})`).join(", ") || "none"}${result.guide ? ` → guide ${result.guide}` : ""}`);
      console.log(`  reply: ${result.reply ?? "(none)"}${result.choices.length ? `  [${result.choices.join(" | ")}]` : ""}`);
    }
    for (const failure of failures) console.log(`  ✗ ${failure}`);
    path = writeResult(createdAt, `staff-${model}`, {
      suite: "staff", createdAt, model, ...(filter ? { filter } : {}), maxUsd: args.maxUsd, spentUsd: budget.spent, stopped: budget.stopped, planned: selected.length, cases,
    });
  }

  const passed = cases.filter((item) => item.passed).length;
  const times = cases.flatMap((item) => (item.ms === null ? [] : [item.ms]));
  const { score, ok } = summary(passed, selected.length, fixture.passBar);
  console.log(`\n${passed}/${selected.length} passed (${Math.round(score * 100)}%) on ${model || "unknown model"}; bar ${Math.round(fixture.passBar * 100)}% → ${ok ? "PASS" : "FAIL"}`);
  console.log(`Time per message: middle ${((percentile(times, 50) ?? 0) / 1000).toFixed(1)}s, slow 5% ${((percentile(times, 95) ?? 0) / 1000).toFixed(1)}s`);
  console.log(`Cost: ${spendLine(spendOfCase(cases.flatMap((item) => item.aiCalls)))}`);
  if (budget.stopped) console.log(`Stopped after ${cases.length} of ${selected.length} cases: ${budget.stopped}`);
  if (path) console.log(`Result written to ${path}`);
  if (!ok) process.exitCode = 1;
});
