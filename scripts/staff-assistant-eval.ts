/**
 * Ask AI chat eval: 32 owner phrasings in English and Thai through the real prompt, tools, model and loop
 * (convex/maintenance/staffAssistantEval.ts:evalCase). Every tool is stubbed from the fixture, so nothing is read or
 * written and no card is made, but it calls the model: run it only against a LOCAL Convex backend with AI_API_KEY
 * (and AI_STAFF_MODEL, to try another model) set there. Pass bar: 90% of cases.
 *
 *   bun run eval:staff-assistant [case-filter]        # VERBOSE=1 prints every reply
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { deploymentRefusal, scoreCase, summary, type EvalFixture, type EvalResult } from "./lib/staff-assistant-eval-score.ts";

// Local only: refuse before any call when `convex run` would reach a cloud deployment.
const refusal = deploymentRefusal(process.env, [".env.local", ".env"].filter((file) => existsSync(file)).map((file) => readFileSync(file, "utf8")));
if (refusal) {
  console.error(refusal);
  process.exit(1);
}

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/staff-assistant-eval.json", import.meta.url), "utf8")) as EvalFixture;

function evalCase(args: unknown): EvalResult {
  const out = execFileSync("bun", ["run", "convex", "run", "maintenance/staffAssistantEval:evalCase", JSON.stringify(args)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return JSON.parse(out) as EvalResult;
}

const filter = process.argv[2]?.toLowerCase();
const selected = fixture.cases.filter((item) => !filter || item.id.includes(filter));
let passed = 0;
let model = "";

for (const item of selected) {
  let failures: string[];
  let result: EvalResult | null = null;
  try {
    result = evalCase({
      say: item.say,
      ...(item.history ? { history: item.history } : {}),
      tasks: fixture.tasks,
      reads: { ...fixture.reads, ...item.reads },
      recent: fixture.recent,
    });
    model = result.model;
    failures = scoreCase(item.expect, result);
  } catch (error) {
    failures = [`crashed: ${String(error).slice(0, 300)}`];
  }
  if (failures.length === 0) passed++;
  console.log(`${failures.length === 0 ? "PASS" : "FAIL"} ${item.id}`);
  if (result && (failures.length > 0 || process.env.VERBOSE)) {
    console.log(`  calls: ${result.calls.map((call) => `${call.name}(${JSON.stringify(call.args)})`).join(", ") || "none"}`);
    console.log(`  reply: ${result.reply ?? "(none)"}${result.choices.length ? `  [${result.choices.join(" | ")}]` : ""}`);
  }
  for (const failure of failures) console.log(`  ✗ ${failure}`);
}

const { score, ok } = summary(passed, selected.length, fixture.passBar);
console.log(`\n${passed}/${selected.length} passed (${Math.round(score * 100)}%) on ${model || "unknown model"}; bar ${Math.round(fixture.passBar * 100)}% → ${ok ? "PASS" : "FAIL"}`);
if (!ok) process.exitCode = 1;
