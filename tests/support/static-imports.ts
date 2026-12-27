import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Files and packages reached by static, non-type imports. A dynamic import("…") is followed only where `late` says so,
 * asked with the file it leads to.
 */
export function staticImports(entry: string, late?: (file: string) => boolean) {
  const project = process.cwd();
  const local = (from: string, spec: string) => {
    const base = spec.startsWith("@/") ? join(project, "src", spec.slice(2))
      : /^convex\/(?!(server|values|browser|react|react-clerk)$)/.test(spec) ? join(project, spec)
        : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
    if (!base) return null;
    return [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, "index.ts"), join(base, "index.tsx")]
      .find(candidate => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
  };
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [join(project, entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, spec] of source.matchAll(/^\s*(?:import|export)\s+(?!type\s)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
      const next = local(file, spec!);
      if (next) queue.push(next);
      else if (!spec!.startsWith(".")) packages.add(spec!.startsWith("@") ? spec!.split("/").slice(0, 2).join("/") : spec!.split("/")[0]!);
    }
    if (late) for (const [, spec] of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
      const next = local(file, spec!);
      if (next && late(next.slice(project.length + 1))) queue.push(next);
    }
  }
  return { files: [...files].map(file => file.slice(project.length + 1)), packages: [...packages] };
}
