/**
 * What both AI evals share (scripts/ai-booking-eval.ts, scripts/staff-assistant-eval.ts): their options, the model and key
 * on the LOCAL backend while the run lasts, the dollar limit, and the calls to the backend.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { deploymentRefusal } from "./staff-assistant-eval-score.ts";

/** One question to the model, as convex/concierge/aiPrices.ts `callRow` returns it. */
export type AiCall = { ms: number; firstWordMs: number | null; stop: string; tokensIn: number; cached: number; tokensOut: number; cost: number | null };
/**
 * What a case took. `ttftMs`: the AI's time up to the first word of its last answer, tools not counted. Null for a guest,
 * whose answer is read whole, and for an answer without words of its own (a question to the owner, a guide).
 */
export type CaseSpend = { tokensIn: number; cached: number; tokensOut: number; cost: number | null; ttftMs: number | null; aiCalls: AiCall[] };

export function spendOfCase(aiCalls: AiCall[]): CaseSpend {
  const last = aiCalls.at(-1);
  const ttftMs = typeof last?.firstWordMs === "number" ? aiCalls.slice(0, -1).reduce((total, call) => total + call.ms, last.firstWordMs) : null;
  const sum = (key: "tokensIn" | "cached" | "tokensOut") => aiCalls.reduce((total, call) => total + call[key], 0);
  const cost = aiCalls.reduce<number | null>((total, call) => (total === null || call.cost === null ? null : total + call.cost), 0);
  return { tokensIn: sum("tokensIn"), cached: sum("cached"), tokensOut: sum("tokensOut"), cost, ttftMs, aiCalls };
}

/** The questions that got no whole answer: cut off, refused, failed. */
export const brokenAnswers = (aiCalls: readonly AiCall[]) =>
  aiCalls.filter(({ stop }) => !/^(end_turn|stop_sequence|tool_use|stop|tool_calls|function_call)$/.test(stop)).map(({ stop }) => `model: ${stop}`);

/** More than the dearest model here can bill for one question. Counts towards the limit when the answer broke off, so its bill never came; an HTTP error is free. */
const UNANSWERED_USD = 0.25;

/** The run's hard limit. It stops before the next case could pass it: one more like the dearest so far must still fit. */
export class Budget {
  /** Known costs only. */
  spent = 0;
  /** Why the run must stop, once it must. */
  stopped: string | null = null;
  private counted = 0;
  private dearest = 0;

  readonly maxUsd: number;

  constructor(maxUsd: number) {
    this.maxUsd = maxUsd;
  }

  add(aiCalls: readonly AiCall[]) {
    let turn = 0;
    for (const { cost, stop } of aiCalls) {
      if (cost === null) this.stopped ??= "a call has no known price (convex/concierge/aiPrices.ts), so the limit cannot be kept";
      this.spent += cost ?? 0;
      turn += /^failed:(?!\d+$)/.test(stop) ? UNANSWERED_USD : (cost ?? 0);
    }
    this.count(turn);
  }

  /** The backend gave no result, so its calls are unknown. */
  addUnknown() {
    this.count(UNANSWERED_USD);
  }

  private count(turn: number) {
    this.counted += turn;
    this.dearest = Math.max(this.dearest, turn);
    if (this.counted + this.dearest > this.maxUsd) this.stopped ??= `the limit of $${this.maxUsd} is near: $${this.counted.toFixed(4)} counted`;
  }
}

export const EVAL_OPTIONS = `Options:
  --model <provider:id> the model to test: anthropic:<id> (or claude-…), openai:<id>, openrouter:<vendor>/<id>; a name alone
                        belongs to the older AI_API_KEY. Left out: the models and keys already set on the local backend
  --hard-model <…>      guest eval, not for Claude: a second model of the same provider, for planning questions
  --key-file <path|->   a file with only that provider's key, or - to read it from stdin; removed from the backend afterwards
  --base-url <url>      that provider's address, when it is not the usual one
  --max-usd <amount>    stop before the run costs more (default 5)
  --help`;

export type EvalArgs = { positionals: string[]; model?: string; hardModel?: string; keyFile?: string; baseUrl?: string; maxUsd: number; help: boolean };

export function parseEvalArgs(argv: string[]): EvalArgs {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      model: { type: "string" }, "hard-model": { type: "string" }, "key-file": { type: "string" }, "base-url": { type: "string" },
      "max-usd": { type: "string", default: "5" }, help: { type: "boolean", default: false },
    },
  });
  const args = { positionals, model: values.model, hardModel: values["hard-model"], keyFile: values["key-file"], baseUrl: values["base-url"], maxUsd: Number(values["max-usd"]), help: values.help };
  if (!(args.maxUsd > 0)) throw new Error("--max-usd must be an amount above 0");
  if (!args.model && (args.hardModel || args.keyFile || args.baseUrl)) throw new Error("--hard-model, --key-file and --base-url need --model");
  if (args.model && args.hardModel) {
    const provider = providerOf(args.model);
    if (provider === "ANTHROPIC") throw new Error("--hard-model is not for Claude: one model answers, with more thinking for planning questions");
    if (provider !== providerOf(args.hardModel)) throw new Error("--hard-model must be of the same provider as --model: a run has one key");
  }
  return args;
}

/** The provider a model names, as its settings begin (convex/settings/aiProviders.ts); undefined: the one of the older AI_API_KEY. */
function providerOf(model: string): string | undefined {
  if (model.startsWith("claude-")) return "ANTHROPIC";
  const named = /^([\w-]+):/.exec(model)?.[1].toUpperCase();
  if (named && !["ANTHROPIC", "OPENAI", "OPENROUTER"].includes(named)) throw new Error("--model names no known provider: use anthropic:, openai: or openrouter:");
  return named;
}

/** The backend's settings for one run: the use's own model, and its provider's own key and address. */
export function evalEnv(suite: "guest" | "staff", args: EvalArgs, key?: string): { set: Record<string, string>; unset: string[] } {
  if (!args.model) return { set: {}, unset: [] };
  const own = suite === "guest" ? "AI_GUEST_MODEL" : "AI_STAFF_MODEL";
  const provider = providerOf(args.model);
  const set: Record<string, string> = suite === "guest" && args.hardModel ? { AI_SIMPLE_MODEL: args.model, AI_COMPLEX_MODEL: args.hardModel } : { [own]: args.model };
  if (key) set[`${provider ?? "AI"}_API_KEY`] = key;
  if (args.baseUrl) set[provider ? `${provider}_BASE_URL` : "AI_API_BASE_URL"] = args.baseUrl;
  for (const [name, value] of Object.entries(set)) if (!/^[\w.:/-]+$/.test(value)) throw new Error(`${name} has characters that do not belong there`);
  return { set, unset: own in set ? [] : [own] };
}

/** Ctrl-C reaches the backend command first; this ends the run in order, so the key is still removed and the result written. */
class Interrupted extends Error {}
export const isInterrupted = (error: unknown) => error instanceof Interrupted;

function convexCli(args: string[], input?: string): string {
  try {
    return execFileSync("bun", ["run", "convex", ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], input: input ?? "", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const { signal, status } = error as { signal?: string; status?: number };
    if (signal === "SIGINT" || status === 130) throw new Interrupted("Stopped by Ctrl-C");
    throw error;
  }
}

/** The command prints nothing for a function that returns null. */
export const convexRun = <T>(fn: string, args: unknown): T => JSON.parse(convexCli(["run", fn, JSON.stringify(args)]).trim() || "null") as T;
export const convexRows = <T>(table: string): T[] =>
  convexCli(["data", table, "--limit", "500", "--format", "jsonLines"]).split("\n").filter(Boolean).map((line) => JSON.parse(line) as T);

function readKey(path: string): string {
  const key = readFileSync(path === "-" ? 0 : path, "utf8").trim();
  // Never quote what was read: it may be the key all the same.
  if (!/^[\w.-]{8,}$/.test(key)) throw new Error("The key file must hold only the key, on one line");
  return key;
}

/**
 * Runs `work` with the chosen model and key set on the local backend, and takes them off again afterwards. The key goes to
 * the Convex command through stdin, so it is never in a command line, a log or the result file.
 */
export function withEvalModel(suite: "guest" | "staff", args: EvalArgs, work: () => void) {
  const refusal = deploymentRefusal(process.env, [".env.local", ".env"].filter((file) => existsSync(file)).map((file) => readFileSync(file, "utf8")));
  if (refusal) throw new Error(refusal);
  process.on("SIGINT", () => {});
  const { set, unset } = evalEnv(suite, args, args.keyFile ? readKey(args.keyFile) : undefined);
  const remove = (names: string[]) => {
    for (const name of names) {
      try { convexCli(["env", "remove", name]); }
      catch { console.error(`Could not remove ${name} from the local backend.`); }
    }
  };
  try {
    if (Object.keys(set).length) {
      try { convexCli(["env", "set", "--force"], Object.entries(set).map(([name, value]) => `${name}=${value}\n`).join("")); }
      // The command's own words could quote its input.
      catch (error) { throw isInterrupted(error) ? error : new Error(`Could not set ${Object.keys(set).join(", ")} on the local backend. Is it running?`); }
    }
    remove(unset);
    work();
  } finally {
    remove(Object.keys(set));
  }
}

/** Writes the result under output/ai-eval/ and returns its path. Called after every case, so a stopped run keeps what it has. */
export function writeResult(createdAt: string, name: string, report: unknown): string {
  const path = `output/ai-eval/${createdAt.replace(/[:.]/g, "-")}-${name.replace(/[^\w.-]+/g, "-")}.json`;
  mkdirSync("output/ai-eval", { recursive: true });
  writeFileSync(path, JSON.stringify(report, null, 2));
  return path;
}

const dollars = (value: number | null) => (value === null ? "unknown" : `$${value.toFixed(4)}`);

/** "$0.0123; 41,000 tokens in (80% cached), 900 out" */
export function spendLine({ tokensIn, cached, tokensOut, cost }: Pick<CaseSpend, "tokensIn" | "cached" | "tokensOut" | "cost">): string {
  return `${dollars(cost)}; ${tokensIn.toLocaleString("en")} tokens in (${tokensIn ? Math.round((cached / tokensIn) * 100) : 0}% cached), ${tokensOut.toLocaleString("en")} out`;
}
