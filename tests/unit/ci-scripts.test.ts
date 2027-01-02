// CI helper scripts: shard planning (.github/scripts/{unit,booking}-shard.mjs), its measured seconds, and tracking-issue.sh.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { planComponentShards } from "../../.github/scripts/booking-shard.mjs";
import { summarize } from "../../.github/scripts/refresh-test-seconds.mjs";
import { planUnitShards } from "../../.github/scripts/unit-shard.mjs";

describe("planUnitShards", () => {
  it("partitions every file across shards once, spreads guards round-robin, and balances heavy files", () => {
    const projects = {
      guards: ["tests/unit/architecture-guards.test.ts", "tests/unit/locale-payloads.test.ts"],
      unit: [
        "tests/unit/customer-leaks.test.ts",
        "tests/unit/a.test.ts",
        "tests/unit/b.test.ts",
        "tests/unit/c.test.ts",
      ],
      convex: [
        "convex/customers.transactions.test.ts",
        "convex/commerce/stockValuationLimits.test.ts",
        "convex/visits/erasureThird.test.ts",
      ],
      dom: ["tests/unit/stock-count-ui.test.ts", "tests/unit/marketing-dashboard-view.test.ts"],
    };
    const all = Object.values(projects).flat().sort();
    const shards = planUnitShards(projects, () => 4_000, 4);

    expect(shards).toHaveLength(4);
    expect(shards.flat().sort()).toEqual(all);
    // The two serial guard files land on separate shards.
    const guardShards = projects.guards.map((file) => shards.findIndex((bucket) => bucket.includes(file)));
    expect(new Set(guardShards).size).toBe(2);
    // The three heaviest files do not pile onto the same shard.
    const heavy = [
      "convex/customers.transactions.test.ts",
      "tests/unit/customer-leaks.test.ts",
      "convex/commerce/stockValuationLimits.test.ts",
    ];
    const heavyShards = heavy.map((file) => shards.findIndex((bucket) => bucket.includes(file)));
    expect(new Set(heavyShards).size).toBe(3);
  });
});

describe("planComponentShards", () => {
  it("keeps same-line parameterized cases together and balances heavy specs across shards", () => {
    const discovered = [
      { file: "customer-visit-ahead.spec.ts", line: 12, id: "ahead-1" },
      { file: "customer-visit-ahead.spec.ts", line: 12, id: "ahead-2" },
      { file: "checkout-coupon.spec.ts", line: 20, id: "coupon-1" },
      { file: "checkout-coupon.spec.ts", line: 20, id: "coupon-2" },
      { file: "fast.spec.ts", line: 5, id: "fast-1" },
      { file: "fast.spec.ts", line: 10, id: "fast-2" },
    ];
    const shards = planComponentShards(discovered, 3);

    expect(shards).toHaveLength(3);
    expect(shards.flatMap((s) => s.ids).sort()).toEqual(discovered.map((d) => d.id).sort());
    // Parameterized cases on the same file:line stay in one shard.
    const aheadShard = shards.findIndex((s) => s.ids.includes("ahead-1"));
    expect(shards[aheadShard].ids).toContain("ahead-2");
    // The two heaviest groups land on different shards.
    const couponShard = shards.findIndex((s) => s.ids.includes("coupon-1"));
    expect(aheadShard).not.toBe(couponShard);
  });
});

describe("measured seconds", () => {
  it("takes the median of the runs, lists the slow unit files, and names a case far above its file's others", () => {
    const run = (slow: number, quick: number) => [
      { unit: { "convex/slow.test.ts": slow, "tests/unit/quick.test.ts": 0.2 } },
      { components: { "pay.spec.ts": { "pays": quick, "pays twice": quick + 1, "every page": slow } } },
    ];
    expect(summarize([...run(40, 2), ...run(90, 2), ...run(44, 3)])).toEqual({
      unit: { "convex/slow.test.ts": 44 },
      components: { "pay.spec.ts": { case: 2.5, slow: { "every page": 44 } } },
    });
  });

  it("plans with them: a slow case fills a shard of its own", () => {
    const discovered = ["slow", "a", "b", "c", "d", "e"].map((title, line) => ({ file: "pay.spec.ts", line, id: title, title }));
    const shards = planComponentShards(discovered, 2, { "pay.spec.ts": { case: 2, slow: { slow: 44 } } });
    expect(shards.map(({ ids }) => ids)).toEqual([["slow"], ["a", "b", "c", "d", "e"]]);
  });
});

describe("tracking-issue.sh", () => {
  const dirs: string[] = [];
  afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

  const script = path.resolve(import.meta.dirname, "../../.github/scripts/tracking-issue.sh");

  function runStub(initialIssues: { number: number; title: string }[], env: Record<string, string>) {
    const dir = mkdtempSync(path.join(tmpdir(), "tracking-issue-"));
    dirs.push(dir);
    const logPath = path.join(dir, "gh.log");
    const issuesPath = path.join(dir, "issues.json");
    writeFileSync(issuesPath, JSON.stringify(initialIssues));
    const stub = path.join(dir, "gh");
    writeFileSync(
      stub,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${logPath}"
if [ "$1" = "issue" ] && [ "$2" = "list" ]; then
  cat "${issuesPath}"
fi
`,
    );
    chmodSync(stub, 0o755);
    execFileSync("bash", [script], {
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        GH_TOKEN: "test-token",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "Ruckth/360-tour",
        GITHUB_RUN_ID: "42",
        ...env,
      },
      encoding: "utf8",
    });
    return readFileSync(logPath, "utf8").trim().split("\n");
  }

  it("opens a new issue when failing with none open, and safely handles quotes in titles", () => {
    const title = 'Nightly "quoted" check failed';
    const calls = runStub([], { TITLE: title, PROBLEM: "Something broke." });
    expect(calls[0]).toContain("--author app/github-actions");
    expect(calls[1]).toContain(`issue create -R Ruckth/360-tour --title ${title}`);
    expect(calls[1]).toContain("Something broke.");
  });

  it("edits an existing bot-opened issue matching the exact title", () => {
    const title = 'Nightly "quoted" check failed';
    const calls = runStub(
      [{ number: 10, title: "Other" }, { number: 12, title }],
      { TITLE: title, PROBLEM: "Still broken." },
    );
    expect(calls[1]).toContain("issue edit -R Ruckth/360-tour 12 --body");
  });

  it("closes the open issue once passing, and does nothing when none is open", () => {
    const title = "Nightly checks failed on main";
    const closed = runStub([{ number: 7, title }], { TITLE: title, PROBLEM: "" });
    expect(closed[1]).toContain("issue close -R Ruckth/360-tour 7 -c Passing again:");

    const noop = runStub([], { TITLE: title, PROBLEM: "" });
    expect(noop).toHaveLength(1);
  });
});
