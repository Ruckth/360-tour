import path from "node:path";
import { writeSeconds } from "./refresh-test-seconds.mjs";

/**
 * Vitest reporter: saves the seconds of every test file, with its hooks. The JSON reporter reads them from the clock of
 * the tests, so a file that sets its own clock counted as nothing.
 * https://vitest.dev/api/advanced/test-module#diagnostic
 * @implements {import("vitest/node").Reporter}
 */
export default class UnitSeconds {
  /** @param {readonly import("vitest/node").TestModule[]} modules */
  onTestRunEnd(modules) {
    writeSeconds(`unit-${process.env.UNIT_SHARD}`, {
      unit: Object.fromEntries(modules.map(module => [path.relative(process.cwd(), module.moduleId), module.diagnostic().duration / 1000])),
    });
  }
}
