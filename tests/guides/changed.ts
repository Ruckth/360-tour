import type { Guide } from "../../convex/shared/guides/types";
import { SCENES } from "../../src/guides/scenes/index";
import { staticImports } from "../support/static-imports";

/** A change here can show in any guide: the player, the frame and its build, the sample resort, the checks themselves. */
const EVERY = /^(src\/guides\/(engine|stage|sample)\/|src\/components\/admin\/how-to\/|src\/guides\/(where|words)\.ts$|convex\/shared\/guides\/(types|list|index|check)\.ts$|scripts\/guide-stage\.ts$|playwright\.guides\.config\.ts$|tests\/(guides|support\/static-imports)|package\.json$|bun\.lock$|src\/.*\.css$)/;
/** "stock.write_off" is written in stockWriteOff.ts. */
export const scriptOf = (id: string) => `convex/shared/guides/${id.replace(/[._](\w)/g, (_, letter: string) => letter.toUpperCase())}.ts`;
/** A sheet or panel the screen fetches when it is opened. The How to button's own late part is the player. */
const opened = (file: string) => !file.startsWith("src/components/admin/how-to/");
const areaOf = (guide: Guide) => guide.page.href.split(/[/?]/)[2]!;

/**
 * The guides a change can break: those whose script, sample screen or one of the screen's files changed, and one of each
 * part of the app besides. A change to something they all stand on plays them all. CI does this on a pull request; the
 * nightly run plays everything.
 */
export function guidesToPlay(changed: readonly string[], guides: readonly Guide[]): Guide[] {
  // What the frame itself is made of: the menu on the way to a page, the providers around every screen.
  const frame = new Set(["src/guides/stage/stage.tsx", "src/guides/stage/way.tsx"].flatMap((entry) => staticImports(entry).files));
  if (changed.some((file) => EVERY.test(file) || frame.has(file))) return [...guides];
  const texts = new Set(changed.flatMap((file) => /^messages\/(\w+)\//.exec(file)?.[1] ?? []));
  const touched = guides.filter((guide) => {
    const own = new Set([scriptOf(guide.id), ...staticImports(`src/guides/scenes/${guide.scene}.tsx`, opened).files]);
    return SCENES[guide.scene]!.texts.some((file) => texts.has(file)) || changed.some((file) => own.has(file));
  });
  const played = new Set(touched);
  for (const area of new Set(guides.map(areaOf))) if (!touched.some((guide) => areaOf(guide) === area)) played.add(guides.find((guide) => areaOf(guide) === area)!);
  return guides.filter((guide) => played.has(guide));
}
