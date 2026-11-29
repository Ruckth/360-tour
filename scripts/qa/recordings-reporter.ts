import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FullConfig, Reporter, Suite, TestCase, TestResult } from "@playwright/test/reporter";
import { captureDirectory, captureRun } from "../../tests/qa/personas";

// The runner merges the browser and test-step traces after fixture teardown.
// Publish the completed trace even for unsuccessful tests.
export default class RecordingsReporter implements Reporter {
  constructor(private readonly options: { run: string }) {}

  onBegin(_config: FullConfig, suite: Suite) {
    const runs = suite.allTests().filter((test) => test.parent.project()?.name !== "clerk-setup")
      .map((test) => captureRun(test.parent.project()!.name, test.tags, test.repeatEachIndex + 1));
    mkdirSync(this.options.run, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(this.options.run, "manifest.json"), JSON.stringify(runs, null, 2), { mode: 0o600 });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const project = test.parent.project()!.name;
    const trace = result.attachments.find((attachment) => attachment.name === "trace")?.path;
    if (project === "clerk-setup" || !trace) return;
    const dir = captureDirectory(this.options.run, captureRun(project, test.tags, test.repeatEachIndex + 1));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(trace, path.join(dir, "trace.zip"));
  }
}
