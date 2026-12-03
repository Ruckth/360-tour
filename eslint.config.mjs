import reactApp from "./scripts/eslint-react-app.mjs";
import architecture from "./scripts/eslint-architecture.mjs";

const config = [
  ...reactApp,
  {
    ignores: [
      ".next/**", "out/**", ".output/**", ".nitro/**", ".tanstack/**", "dist/**", // .next/out: archived Next builds
      "src/start-app/routeTree.gen.ts",
      "node_modules/**",
      "opensrc/**",
      ".claude/**",
      ".cursor/**",
      ".vercel/**",
      "archive/**",
      "convex/_generated/**",
      "src/components/reui/**", // vendored ReUI registry code
      "build/**",
      "output/**", // local evaluation logs, recordings, and generated reports
      ".semgrep/**", // Semgrep rule fixtures: deliberately unsafe code
      ".local-dev/**", // private checkout-local backend/home; source stays in convex/
    ],
  },
  {
    files: ["{src,convex}/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    plugins: { architecture },
    rules: { "architecture/ownership": "error" },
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
    files: ["src/**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{ group: ["convex/lib/**", "convex/*/model", "convex/*/model.*", "convex/*/private/**"], message: "Use convex/shared rules or generated API/data types in browser code." },
          { group: ["**/reui/ui/**"], message: "Use the project UI primitives. ReUI primitives belong to calendar adapters." }],
      }],
    },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/textarea.tsx"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "JSXOpeningElement[name.type='JSXIdentifier'][name.name='textarea']",
        message: "Use Textarea from @/components/ui/textarea for multiline fields.",
      }, {
        selector: "JSXOpeningElement[name.type='JSXIdentifier'][name.name='select']",
        message: "Use SelectField or the shared Select primitives for dropdowns.",
      }],
    },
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
