import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDES, guideById } from "convex/shared/guides";
import type { Guide, GuideStep, Say } from "convex/shared/guides/types";
import { ADMIN_STOCK_PAGES, adminRedirectPath, adminStockPath } from "@/components/admin/admin-routes";
import pictures from "@/guides/pictures/index.json";
import { SCENES } from "@/guides/scenes";
import { pathOf, wayTo } from "@/guides/where";
import { plain, wordsFrom } from "@/guides/words";
import en from "../../messages/commerce/en.json";
import th from "../../messages/commerce/th.json";
import { textsUsed } from "../../scripts/guide-stage";
import { staticImports } from "../support/static-imports";

const guides = Object.values<Guide>(GUIDES), words = { en: wordsFrom("en", en), th: wordsFrom("th", th) };
const stepsIn = (guide: Guide): GuideStep[] => [...guide.steps, ...(guide.whatIf?.steps ?? [])];
const said = (guide: Guide): Say[] => [guide.title, ...(guide.who ? [guide.who] : []), ...(guide.whatIf ? [guide.whatIf.ask] : []), ...stepsIn(guide).flatMap((step) => [step.do, ...(step.why ? [step.why] : [])])];

describe("every guide", () => {
  it.each(Object.entries<Guide>(GUIDES))("%s is complete", (id, guide) => {
    expect(guide.id).toBe(id);
    expect(guideById(id)).toBe(guide);
    expect(Object.keys(SCENES)).toContain(guide.scene);
    // Five steps are what people keep in their head; a longer job is two guides.
    expect(guide.steps.length).toBeGreaterThan(0);
    expect(guide.steps.length).toBeLessThanOrEqual(5);
    expect(guide.whatIf?.steps.length ?? 0).toBeLessThanOrEqual(5);
    expect(new Set(guide.screens)).toEqual(new Set(["phone", "computer"]));
    expect(new Set(guide.steps.map((step) => step.id)).size).toBe(guide.steps.length);
    for (const say of said(guide)) {
      expect(say.en.trim(), say.th).not.toBe("");
      expect(say.th, say.en).toMatch(/[฀-๿]/);
    }
  });

  it.each(guides)("$id names its buttons from the screen in both languages", (guide) => {
    for (const step of stepsIn(guide)) for (const say of [step.do, step.why]) {
      if (!say) continue;
      // A slot that points at no move throws; a sentence without its slot would hide the button's name.
      expect(plain(say.en, step, words.en)).not.toMatch(/[{}]/);
      expect(plain(say.th, step, words.th)).not.toMatch(/[{}]/);
      expect([...say.th.matchAll(/\{\w+\}/g)].map(String).sort(), say.en).toEqual([...say.en.matchAll(/\{\w+\}/g)].map(String).sort());
    }
  });

  it.each(guides)("$id starts on a page in the menu, and the way there comes from the menu", (guide) => {
    for (const screen of guide.screens) {
      const way = wayTo(guide, screen), path = pathOf(guide.page.href, screen);
      expect(way.do.en).toContain(path.join(" › "));
      expect(path[0] === "Menu").toBe(screen === "phone");
    }
  });

  it.each(guides)("$id has a picture of each step, and no picture is left over", (guide) => {
    const taken = (pictures as Record<string, { shots: { file: string; step: string }[] }>)[guide.id];
    expect(taken?.shots.map((shot) => shot.step), "Run `bun run guides:pictures`").toEqual(guide.steps.map((step) => step.id));
    expect(readdirSync("src/guides/pictures").filter((file) => file.startsWith(`${guide.id}-`)).sort()).toEqual(taken?.shots.map((shot) => shot.file).sort());
  });

  it("shows nobody who exists: every address on a sample screen is made up", () => {
    const text = readdirSync("src/guides/scenes").map((file) => readFileSync(`src/guides/scenes/${file}`, "utf8")).join("\n");
    expect((text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []).filter((address) => !/@(\w+\.)?example\.com$/.test(address))).toEqual([]);
  });
});

describe("the Stock pages", () => {
  const nav = readFileSync("src/components/stock/StockSectionNav.tsx", "utf8");
  it.each(ADMIN_STOCK_PAGES)("$label opens a guide that is done on that page", ({ id }) => {
    const guide = guideById(new RegExp(`^  ${id}: "([\\w.]+)",$`, "m").exec(nav)?.[1] ?? "");
    expect(guide?.page.href).toBe(adminStockPath(id));
  });
});

describe("what a page carries before somebody presses How to", () => {
  const ofGuides = (file: string) => /^(convex\/shared\/guides|src\/guides)\//.test(file) || (file.startsWith("src/components/admin/how-to/") && !/\/(HowTo\.tsx|frame-files\.ts)$/.test(file));
  it.each(["src/start-app/routes/admin.tsx", "src/start-app/routes/admin.stock.tsx", "src/components/stock/StockSectionNav.tsx", "src/components/admin/AdminShell.tsx"])("%s loads the button only", (entry) => {
    expect(staticImports(entry).files.filter(ofGuides)).toEqual([]);
  });
  it("the chat loads a guide's name and place only", () => {
    expect(staticImports("src/start-app/routes/admin.ask-ai.tsx").files.filter((file) => /HowToCard|Walkthrough|ShareSheet|^convex\/shared\/guides\/(index|stock)/.test(file))).toEqual([]);
  });
  it("does find the player from the window that owns it", () => {
    expect(staticImports("src/components/admin/how-to/HowToDialog.tsx").files.some(ofGuides)).toBe(true);
  });
});

it("a guide's link stays where it is instead of going to the first page of the admin", () => {
  expect(adminRedirectPath("/admin/how-to")).toBeNull();
  expect(adminRedirectPath("/admin/how-to/stock.count")).toBeNull();
});

describe("the texts the frame carries", () => {
  const all = { Commerce: { pay: { cash: "Cash" }, refusals: { gone: "Gone" }, stock: { count: { title: "Counts", find: { label: "Find" } }, lots: { title: "Lots" } } } };
  it("keeps the parts the screens name, whole", () => {
    expect(textsUsed(all, ['useTranslations("Commerce.stock.count.find")', 'useTranslations("Commerce.stock.count")'])).toEqual({ Commerce: { stock: { count: all.Commerce.stock.count } } });
  });
  it("follows a screen that takes everything by the keys written in it", () => {
    expect(textsUsed(all, ['const t = useTranslations("Commerce"); t(`refusals.${code}`)'])).toEqual({ Commerce: { refusals: all.Commerce.refusals } });
  });
  it("finds a key where the translator comes from another file", () => {
    expect(textsUsed(all, ['import { t } from "./copy"; t("pay.cash"); t(`stock.lots.${key}`)'])).toEqual({ Commerce: { pay: all.Commerce.pay, stock: { lots: all.Commerce.stock.lots } } });
  });
});
