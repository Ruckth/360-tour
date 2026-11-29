import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const gate = path.resolve("scripts/semgrep-gate.mjs");
const source = "export const a = <p>Stock & lots</p>;\nexport const b = <p>Links & QR</p>;\n";
const span = (line: number, col: number, end: number) => ({ start: { line, col, offset: 0 }, end: { line, col: end, offset: 0 } });
const partial = (...spans: ReturnType<typeof span>[]) => ({ type: ["PartialParsing", []], path: "View.tsx", spans });
const finding = { check_id: "semgrep.raw-html-sink", path: "View.tsx", start: { line: 1 }, extra: { severity: "ERROR" } };

function run(errors: object[], baseline: object[], { results = [] as object[], file = source } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "semgrep-gate-"));
  writeFileSync(path.join(dir, "View.tsx"), file);
  writeFileSync(path.join(dir, "Whole.tsx"), "whole file\n");
  writeFileSync(path.join(dir, "semgrep.json"), JSON.stringify({ results, errors }));
  writeFileSync(path.join(dir, "semgrep.sarif"), JSON.stringify({ runs: [{ results: [] }] }));
  writeFileSync(path.join(dir, "baseline.json"), JSON.stringify(baseline));
  const { status, stdout } = spawnSync(process.execPath, [gate, "semgrep.json", "semgrep.sarif", "baseline.json"], { cwd: dir, encoding: "utf8" });
  return { status, stdout, complete: existsSync(path.join(dir, "scan-complete")) };
}
const reviewed = (text: string, count = 1) => ({ type: "PartialParsing", path: "View.tsx", rule: "*", text, count, reason: "test" });

it("passes reviewed spans and marks the scan complete", () => {
  expect(run([partial(span(1, 27, 33))], [reviewed("& lots")])).toMatchObject({ status: 0, complete: true });
});

it("fails a new skipped span in an already-listed file, and a repeat beyond its count", () => {
  const twoSpans = partial(span(1, 27, 33), span(2, 27, 31));
  expect(run([twoSpans], [reviewed("& lots")])).toMatchObject({ status: 1, complete: false });
  expect(run([twoSpans], [reviewed("& lots"), reviewed("& QR")])).toMatchObject({ status: 0, complete: true });
  const again = run([partial(span(1, 27, 33)), partial(span(1, 27, 33))], [reviewed("& lots")]);
  expect(again).toMatchObject({ status: 1, complete: false });
  expect(again.stdout).toContain("seen 2, reviewed 1");
});

it("binds a whole-file exception to the reviewed content", () => {
  const whole = { type: "Syntax error", path: "Whole.tsx" };
  const hash = createHash("sha256").update("whole file\n").digest("hex");
  const entry = { type: "Syntax error", path: "Whole.tsx", rule: "*", sha256: hash, reason: "test" };
  expect(run([whole], [entry]).status).toBe(0);
  expect(run([whole], [{ ...entry, sha256: createHash("sha256").update("older review\n").digest("hex") }]).status).toBe(1);
});

it("fails unreviewed timeouts and config errors", () => {
  expect(run([{ type: "Timeout", path: "View.tsx", rule_id: "output.semgrep.rules.x.y" }], []).status).toBe(1);
  expect(run([{ type: "SemgrepError", message: "invalid config" }], []).status).toBe(1);
});

it("blocks ERROR findings but still marks a complete scan for publishing", () => {
  expect(run([], [], { results: [finding] })).toMatchObject({ status: 1, complete: true });
});
