import { readdirSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/postcss";
import react from "@vitejs/plugin-react";
import { build, type InlineConfig, type Plugin } from "vite";

/**
 * The how-to guides' locked frame (src/guides/stage) is a small build of its own: the app's real screens over sample
 * data, with stand-ins for the router, the login and the camera. It is served from /guide-stage/, and the page opens
 * it in <iframe sandbox="allow-scripts allow-forms">, so it has no origin, no storage and no way to the server.
 */
export const GUIDE_STAGE = "/guide-stage/";
const here = (relative: string) => fileURLToPath(new URL(`../${relative}`, import.meta.url));
/** Built with the app into public/, gitignored like the OCR files. */
const GUIDE_STAGE_DIR = here("public/guide-stage");

// A frame without an origin asks for its files as a stranger, so they allow anyone. They hold no data.
const FILES = { "access-control-allow-origin": "*", "x-robots-tag": "noindex" };
export const guideStageHeaders = {
  // Hashed names: kept for a year.
  [`${GUIDE_STAGE}assets/**`]: { headers: { ...FILES, "cache-control": "public, max-age=31536000, immutable" } },
  // `sandbox` locks it even when somebody opens the address itself. index.html adds the rules that need the address.
  [`${GUIDE_STAGE}index.html`]: {
    headers: {
      ...FILES,
      "cache-control": "no-cache",
      "content-security-policy": "sandbox allow-scripts allow-forms; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; frame-ancestors 'self'",
    },
  },
};
/** The headers of one file, for the servers that do not read route rules (dev and tests). */
export function setGuideStageHeaders(path: string, response: Pick<ServerResponse, "setHeader">) {
  const { headers } = guideStageHeaders[path.startsWith(`${GUIDE_STAGE}assets/`) ? `${GUIDE_STAGE}assets/**` : `${GUIDE_STAGE}index.html`];
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
}

/** App screens to run outside the app: the router, the login and the camera are stand-ins. */
const outsideApp = (root: string): InlineConfig => ({
  configFile: false,
  root: here(root),
  publicDir: false,
  logLevel: "warn",
  envDir: false,
  define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
  resolve: {
    alias: [
      { find: /^tailwindcss$/, replacement: here("node_modules/tailwindcss/index.css") },
      { find: /^@\/platform\/navigation$/, replacement: here("src/guides/stage/nav-shim.ts") },
      { find: /^@\/platform\/link$/, replacement: here("src/guides/stage/link-shim.tsx") },
      { find: /^@clerk\/tanstack-react-start$/, replacement: here("src/guides/stage/clerk-shim.tsx") },
      { find: /^qr-scanner$/, replacement: here("src/guides/stage/camera-shim.ts") },
      { find: /^convex\/(shared|_generated)\//, replacement: `${here("convex")}/$1/` },
      { find: "@", replacement: here("src") },
    ],
  },
});
/** The app's own files that end up in a build, found by a first pass that writes nothing. */
async function filesUsed(root: string, plugins: Plugin[]) {
  const files = new Set<string>();
  const list: Plugin = {
    name: "guide-stage-files",
    enforce: "pre",
    // Styles are what this pass is for; they are read in the second.
    load: (id) => (id.endsWith(".css") ? "" : undefined),
    generateBundle(_, bundle) {
      for (const file of Object.values(bundle)) if (file.type === "chunk") for (const [id, { renderedLength }] of Object.entries(file.modules)) {
        if (renderedLength && /\.tsx?$/.test(id) && !id.includes("node_modules")) files.add(id);
      }
    },
  };
  const base = outsideApp(root);
  await build({ ...base, plugins: [...plugins, list, react()], build: { write: false, minify: false, target: "es2022", reportCompressedSize: false } });
  return [...files].sort();
}

type Texts = { [key: string]: string | Texts };
const at = (texts: Texts, path: string) => path.split(".").reduce<string | Texts | undefined>((part, key) => (typeof part === "object" ? part[key] : undefined), texts);
/**
 * The parts of the app's texts these files can ask for: every section they name ("Commerce.stock.count"), and every key
 * or beginning of one written in them ("pay.cash", `stock.goLive.${key}`), as some files borrow another's translator.
 * Rather a part too many than one too few: a missing text shows its key to the reader, and fails the guide checks.
 */
export function textsUsed(messages: Texts, sources: string[]): Texts {
  const paths = new Set<string>();
  for (const source of sources) {
    for (const [, path] of source.matchAll(/["'`](Commerce(?:\.\w+)+)/g)) if (path !== "Commerce.stock") paths.add(path);
    for (const [, whole, start] of source.matchAll(/["'`](\w+(?:\.\w+)+)["'`]|`(\w+(?:\.\w+)*)\.\$\{/g)) paths.add(`Commerce.${whole ?? start}`);
    // A file that takes everything, or all of stock, may also name a section by one word.
    for (const [, root] of source.matchAll(/["'`](Commerce(?:\.stock)?)["'`]/g)) for (const [, key] of source.matchAll(/["'`](\w+)["'`]/g)) if (key !== "stock") paths.add(`${root}.${key}`);
  }
  const kept: Texts = {};
  // Short paths first: a whole section already holds the parts of it that are named too.
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    const value = at(messages, path), keys = path.split("."), last = keys.pop()!;
    if (value === undefined || at(kept, path) !== undefined) continue;
    const into = keys.reduce<Texts>((part, key) => (part[key] ??= {}) as Texts, kept);
    into[last] = structuredClone(value);
  }
  return kept;
}

/** Only what these files use: their styles instead of the whole app's, and their texts instead of every shop text. */
function onlyUsed(files: string[]): Plugin {
  const sources = files.map((file) => readFileSync(file, "utf8"));
  return {
    name: "guide-stage-only-used",
    enforce: "pre",
    transform(code, id) {
      if (id.endsWith("/messages/commerce/en.json") || id.endsWith("/messages/commerce/th.json")) return { code: JSON.stringify(textsUsed(JSON.parse(code) as Texts, sources)), map: null };
      if (/\/(stage|host)\.css$/.test(id)) return { code: `${code}\n${files.map((file) => `@source ${JSON.stringify(file)};`).join("\n")}`, map: null };
      return undefined;
    },
  };
}

/** Writes into the frame's page which files each guide, language and way needs, so the page asks for them at once. */
function filesTogether(): Plugin {
  const folder = here("convex/shared/guides/"), guides = readdirSync(folder).flatMap((file) => {
    const text = readFileSync(folder + file, "utf8"), [, id] = /^  id: "(\w+\.\w+)"/m.exec(text) ?? [], [, scene] = /\bscene: "(.+?)"/.exec(text) ?? [];
    return id && scene ? [[id, scene] as const] : [];
  });
  return {
    name: "guide-stage-files-together",
    transformIndexHtml: { order: "post", handler(html, { bundle = {} }) {
      const chunks = Object.values(bundle).filter((file) => file.type === "chunk"), byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
      const all = (end: string, without: Set<string> = new Set()) => {
        const first = chunks.find(({ moduleIds }) => moduleIds.some((id) => id.endsWith(end))), found = new Set<string>();
        if (!first) throw new Error(`The frame has no ${end}`);
        for (const todo = [first.fileName]; todo.length;) { const name = todo.pop()!; if (found.has(name) || without.has(name)) continue; found.add(name); todo.push(...byName.get(name)!.imports); }
        return found;
      };
      const frame = all("/stage/stage.tsx"), files: string[] = [];
      const number = (names: Set<string>) => [...names].map((name) => { const file = name.replace("assets/", ""), at = files.indexOf(file); return at < 0 ? files.push(file) - 1 : at; });
      const scenes = guides.map(([id, scene]) => [id, all(`/scenes/${scene}.tsx`, frame)] as const);
      // Before anybody has picked a guide, it is worth having what most of them share.
      const shared = new Set([...byName.keys()].filter((name) => scenes.filter(([, names]) => names.has(name)).length > scenes.length / 2));
      const needs = Object.fromEntries([
        ["frame", number(frame)], ["shared", number(shared)], ...["en", "th"].map((language) => [language, number(all(`/messages/commerce/${language}.json`))]), ["way", number(all("/stage/way.tsx", frame))],
        ...scenes.map(([id, names]) => [id, number(names)]),
      ]);
      return html.replace(/\/\*FILES\*\/.*\/\*END\*\//, () => JSON.stringify({ files, needs }));
    } },
  };
}

export async function buildOutsideApp(root: string, base: string, outDir: string, plugins: Plugin[] = []) {
  const files = await filesUsed(root, plugins.filter(({ transformIndexHtml }) => !transformIndexHtml));
  await build({
    ...outsideApp(root),
    base,
    // Looks for class names in the files listed by onlyUsed; `base` has none of its own.
    css: { postcss: { plugins: [tailwindcss({ base: here("src/guides/stage/none") })] } },
    plugins: [...plugins, onlyUsed(files), react()],
    build: { outDir, emptyOutDir: true, target: "es2022", reportCompressedSize: false },
  });
}
/** Stand-ins for parts of the app that are large and not needed for the first screen (or, the player, not at all). */
const LATER: Record<string, string> = {
  [here("src/components/ui/calendar.tsx")]: here("src/guides/stage/calendar-shim.tsx"),
  [here("src/components/ui/more-menu.tsx")]: here("src/guides/stage/more-menu-shim.tsx"),
  // No guide inside a guide: with this one the frame would carry the whole player and every step picture.
  [here("src/components/admin/how-to/HowTo.tsx")]: here("src/guides/stage/how-to-shim.ts"),
};
const standIns: Plugin = {
  name: "guide-stage-stand-ins",
  enforce: "pre",
  resolveId: { filter: { id: /\/(calendar|more-menu|HowTo)$/ }, async handler(id, importer, options) {
    const real = await this.resolve(id, importer, { ...options, skipSelf: true }), shim = real && LATER[real.id];
    return shim && importer !== shim ? shim : real;
  } },
};
export const buildGuideStage = (outDir = GUIDE_STAGE_DIR) => buildOutsideApp("src/guides/stage", GUIDE_STAGE, outDir, [standIns, filesTogether()]);

/** Under `vite dev` the frame is built when somebody first opens a guide, and again after a restart. */
export function guideStageInDev(): Plugin {
  let ready: Promise<void> | undefined;
  return {
    name: "guide-stage-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?")[0] ?? "";
        if (!path.startsWith(GUIDE_STAGE)) { next(); return; }
        ready ??= buildGuideStage();
        ready.then(() => { setGuideStageHeaders(path, response); next(); }, (error: unknown) => { ready = undefined; next(error); });
      });
    },
  };
}
