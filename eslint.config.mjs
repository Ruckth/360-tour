import reactApp from "./scripts/eslint-react-app.mjs";
import formControls from "./scripts/eslint-form-controls.mjs";
import architecture from "./scripts/eslint-architecture.mjs";
import navigation from "./scripts/eslint-navigation.mjs";
import convexReact from "./scripts/eslint-convex-react.mjs";
import convexQueries from "./scripts/eslint-convex-queries.mjs";
import layout, { blockingRules as layoutRules } from "./scripts/eslint-layout.mjs";

const config = [
  ...reactApp,
  {
    ignores: [
      ".next/**", "out/**", ".output/**", ".nitro/**", ".tanstack/**", "dist/**", // .next/out: archived Next builds
      "src/start-app/routeTree.gen.ts",
      "node_modules/**",
      "opensrc/**",
      ".*/worktrees/**",
      ".cursor/**",
      ".vercel/**",
      "archive/**",
      "convex/_generated/**",
      "src/components/reui/**", // vendored ReUI registry code
      "build/**",
      "output/**", // local evaluation logs, recordings, and generated reports
      ".local-dev/**", // private checkout-local backend/home; source stays in convex/
      "public/guest-ocr-v1/**", // build output, gitignored like it
      "public/guide-stage/**", // build output, gitignored like it
    ],
  },
  {
    files: ["{src,convex}/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    plugins: { architecture },
    rules: { "architecture/ownership": "error", "architecture/raw-html-sink": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "architecture/raw-error-text": "error" },
  },
  {
    files: ["convex/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    ignores: ["convex/auth/model.ts", "convex/**/*.test.*"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["**/_generated/server", "**/_generated/server.*", "convex/server"],
          importNames: ["query", "mutation", "action", "httpAction", "queryGeneric", "mutationGeneric", "actionGeneric", "httpActionGeneric"],
          message: "Only convex/auth/model.ts owns raw public builders; use its explicit access builders.",
        }],
      }],
    },
  },
  {
    // Operator tooling under maintenance/ may throw plain Errors; tests and test harnesses never reach users.
    files: ["convex/**/*.ts"],
    ignores: ["convex/**/*.test.ts", "convex/testing/**", "convex/_generated/**", "convex/maintenance/**"],
    plugins: { architecture },
    rules: { "architecture/no-plain-convex-error": "error" },
  },
  {
    // Clock reads in queries (scripts/eslint-convex-queries.mjs). An exception is one `eslint-disable-next-line` with
    // its reason; it has to go when its read is gone.
    files: ["convex/**/*.{ts,tsx,js,mjs}"],
    ignores: ["convex/**/*.test.*", "convex/testing/**"],
    linterOptions: { reportUnusedDisableDirectives: "error" },
    plugins: { "convex-queries": convexQueries },
    rules: { "convex-queries/no-clock": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    plugins: { forms: formControls, navigation, "convex-react": convexReact },
    rules: {
      "forms/no-native-select": "error",
      "convex-react/stable-use-queries": "error",
      // updateParams/updateSearch: the pages' own URL helpers, which write through router.replace.
      "navigation/no-effect-url-writes": ["error", { helpers: ["updateParams", "updateSearch"] }],
      "no-restricted-imports": ["error", {
        patterns: [{ group: ["convex/lib/**", "convex/*/model", "convex/*/model.*", "convex/*/private/**"], message: "Use convex/shared rules or generated API/data types in browser code." },
          { group: ["**/reui/ui/**"], message: "Use the project UI primitives. ReUI primitives belong to calendar adapters." }],
      }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    ignores: ["src/shared/format/**"],
    plugins: { architecture },
    rules: { "architecture/no-currency-intl": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    ignores: ["src/shared/format/dates.ts", "src/shared/format/resort-date.ts"],
    plugins: { architecture },
    rules: { "architecture/no-date-intl": "error" },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/textarea.tsx"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "JSXOpeningElement[name.type='JSXIdentifier'][name.name='textarea']",
        message: "Use Textarea from @/components/ui/textarea for multiline fields.",
      }],
    },
  },
  {
    // Layout lint (scripts/eslint-layout.mjs). Old hits are listed in eslint-suppressions.json, which
    // scripts/layout-suppressions-limit.mjs holds to a per-file count limit in CI. The report-only
    // layout rules run in `bun run lint:layout-report`.
    files: ["src/**/*.{ts,tsx}"],
    plugins: { layout },
    rules: Object.fromEntries(layoutRules.map((rule) => [`layout/${rule}`, "error"])),
  },
  {
    // Same files scripts/eslint-react-app.mjs registers the react-hooks plugin for.
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
    rules: {
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/immutability": "error",
    },
  },
];

export default config;
