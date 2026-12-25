import { globSync } from "node:fs";
import path from "node:path";
import { createServer, defineConfig } from "vite";
import { bookingUIPort } from '../../scripts/worktree-ports.mjs';

// Return items (W2B·L3), Stock and the customer visit page seed their own databases.
const HARNESSES: Record<string, string> = {
  checkout: "/tests/support/checkout-backend.ts",
  returns: "/tests/support/returns-desk-harness.ts",
  stock: "/tests/support/stock-backend.ts",
  visit: "/tests/support/visit-backend.ts",
};

export default defineConfig({
  plugins: [{
    // Pages read the fixture store; the test database behind /__checkout-fixture (SSR) keeps the real client.
    name: 'browser-convex-react',
    enforce: 'pre',
    resolveId(id, _importer, options) {
      if (id === "convex/react" && !options?.ssr) return path.resolve("tests/browser/convex-mock.ts");
    },
  }, {
    name: 'checkout-real-function-fixtures',
    async configurePreviewServer(preview) {
      // Only the test database RPC needs Vite's SSR loader. Chromium receives
      // built files from the preview server for the lifetime of the suite.
      const backend = await createServer({
        configFile: "tests/browser/vite.config.ts",
        server: { middlewareMode: true, watch: null, hmr: false },
      });
      preview.httpServer.once("close", () => { void backend.close(); });
      // The first database of each kind loads its Convex code, for longer than a page waits. Do that before any test runs.
      for (const harness of Object.values(HARNESSES)) await (await backend.ssrLoadModule(harness)).createFixtureBackend();
      preview.middlewares.use((req, res, next) => {
        if (req.url === "/__checkout-fixture") backend.middlewares(req, res, next);
        else next();
      });
    },
    configureServer(server) {
      const sessions = new Map<string, Awaited<ReturnType<typeof import('../support/checkout-backend').createFixtureBackend>>>();
      server.middlewares.use('/__checkout-fixture', async (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        try {
          let raw = ''; for await (const chunk of req) raw += chunk;
          const input = JSON.parse(raw);
          let value: unknown;
          if (input.kind === 'create') {
            const fixtureModule = await server.ssrLoadModule(HARNESSES[String(input.harness)] ?? HARNESSES.checkout);
            const backend = await fixtureModule.createFixtureBackend(input.options);
            value = crypto.randomUUID(); sessions.set(String(value), backend);
          } else {
            const backend = sessions.get(input.session); if (!backend) throw new Error('Missing browser fixture database');
            const method = input.method.startsWith('action:') ? backend.useActions()[input.method.slice(7) as keyof ReturnType<typeof backend.useActions>] : backend[input.method as keyof typeof backend];
            if (typeof method !== 'function') throw new Error('Unknown fixture operation');
            value = await Reflect.apply(method, backend, input.args);
          }
          res.setHeader('content-type','application/json');res.end(JSON.stringify({value}));
        } catch (error) {
          res.statusCode = 500;res.setHeader('content-type','application/json');
          res.end(JSON.stringify({message:error instanceof Error?error.message:'Fixture operation failed',data:error&&typeof error==='object'&&'data' in error?error.data:undefined}));
        }
      });
    },
  }],
  build: {
    outDir: `node_modules/.cache/360-tour/booking-ui-${bookingUIPort(process.cwd())}`,
    target: "esnext",
    rolldownOptions: {
      input: [...globSync("tests/browser/**/*.html"), "tests/browser/fixture-modules.ts"],
      preserveEntrySignatures: "strict",
      output: { entryFileNames: "assets/[name].js" },
    },
  },
  define: { "process.env": "{}" },
  // The customer visit fixture's switches: convex code in the test server reads them per database (tests/support/visit-backend.ts).
  environments: {
    ssr: {
      define: Object.fromEntries(["CUSTOMER_VISIT_ENABLED", "HEALTH_RECORDS_ENABLED", "TAX_DOCUMENTS_ENABLED", "GUEST_RECEIPT_LINKS_ENABLED", "CUSTOMER_ERASE_ENABLED"]
        .map((name) => [`process.env.${name}`, `globalThis.__${name}`])),
    },
  },
  optimizeDeps: {
    entries: ["tests/browser/*.html"],
    // Calendar and checkout dependencies must be ready before parallel fixture pages load.
    // Discovering it later replaces shared chunks and reloads in-flight accessibility scans.
    include: [
      "@date-fns/tz",
      "@base-ui/react/button", "@base-ui/react/menu", "@base-ui/react/merge-props",
      "@base-ui/react/popover", "@base-ui/react/tooltip", "@base-ui/react/use-render",
    ],
  },
  resolve: {
    alias: [
      // Checkout's camera coupon scanner reads codes from a spec, not a camera.
      { find: /^qr-scanner$/, replacement: path.resolve("tests/browser/qr-scanner-mock.ts") },
      // Outside the router and Clerk: the route comes from the page URL, and no one signs in.
      { find: /^@\/platform\/navigation$/, replacement: path.resolve("tests/browser/navigation-mock.ts") },
      { find: /^@\/platform\/auth$/, replacement: path.resolve("tests/browser/clerk-mock.tsx") },
      { find: /^@clerk\/tanstack-react-start$/, replacement: path.resolve("tests/browser/clerk-mock.tsx") },
      { find: /^@\/platform\/link$/, replacement: path.resolve("tests/browser/link-mock.tsx") },
      { find: "@", replacement: path.resolve("src") },
      {
        find: /^convex\/(?!server$|values$|browser$|react$)/,
        replacement: `${path.resolve("convex")}/`,
      },
    ],
  },
  server: { host: "127.0.0.1", port: bookingUIPort(process.cwd()), strictPort: true },
});
