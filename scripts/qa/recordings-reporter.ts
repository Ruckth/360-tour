import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from "@playwright/test/reporter";
import { captureRun, errorKind, type CaptureRun } from "../../tests/qa/personas";

type Outcome = CaptureRun & { status: TestResult["status"]; durationMs: number; error?: ReturnType<typeof errorKind> };

/** Writes the run manifest and a per-workflow summary with error categories (the built-in JSON report stays private). */
export default class RecordingsReporter implements Reporter {
  private readonly outcomes: Outcome[] = [];
  constructor(private readonly options: { run: string }) {}

  onBegin(_config: FullConfig, suite: Suite) {
    const runs = suite.allTests().filter((test) => test.parent.project()?.name !== "clerk-setup")
      .map((test) => captureRun(test.parent.project()!.name, test.tags, test.repeatEachIndex + 1));
    mkdirSync(this.options.run, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(this.options.run, "manifest.json"), JSON.stringify(runs, null, 2), { mode: 0o600 });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const project = test.parent.project()!.name;
    if (project === "clerk-setup") return;
    // Published as a category only; the full message appears in the redacted terminal output.
    const error = result.errors[0]?.message;
    this.outcomes.push({
      ...captureRun(project, test.tags, test.repeatEachIndex + 1), status: result.status, durationMs: result.duration,
      ...(error && { error: errorKind(error) }),
    });
  }

  onEnd(result: FullResult) {
    const summary = { status: result.status, durationMs: Math.round(result.duration), workflows: this.outcomes };
    writeFileSync(path.join(this.options.run, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  }
}
