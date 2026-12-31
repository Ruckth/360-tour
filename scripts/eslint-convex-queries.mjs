// Convex keeps a query's answer and runs it again only when the data it read changes, never because time
// passed. A query that reads the clock can show an old answer on an open page, and its answer is kept for less
// long. Convex's own rule, no-time-or-random-in-queries, knows `query` and `internalQuery`, not our builders.
// Only reads written inside the handler are found: never move one into a helper to satisfy this rule.
import { ACCESS_BUILDERS } from "./lib/convex-access.mjs";

/** Every builder of a query. A new one has to join ACCESS_BUILDERS before anything may use it, so it is known here too. */
export const QUERY_BUILDERS = new Set(["query", "internalQuery", "queryGeneric", "internalQueryGeneric", ...[...ACCESS_BUILDERS].filter((name) => name.endsWith("Query"))]);
const READS = new Set(["Date.now", "Math.random", "crypto.randomUUID", "crypto.getRandomValues", "performance.now"]);
/** Helpers of convex/shared/time.ts that take the time now when they are given none. */
const CLOCK_DEFAULTS = new Set(["resortTodayIso", "resortDayRange", "lateArrivalDay"]);

/** @type {import("eslint").Rule.RuleModule} */
const noClock = {
  meta: {
    type: "problem",
    docs: { description: "Disallow clock and random reads inside the handler of a Convex query" },
    schema: [],
    messages: {
      read:
        "A query must not read {{what}}: Convex does not run it again when time passes. Return the timestamp and let the open page go on from it, or take the time as an optional argument. When the server's time has to decide, keep the read and say why on the line above: // eslint-disable-next-line convex-queries/no-clock -- <reason>",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const handlers = new Set();
    /** @type {{ node: any, what: string }[]} */
    const reads = [];

    /** What declares a name, if this file does. @param {any} node */
    const definitionOf = (node) => {
      for (let scope = sourceCode.getScope(node); scope; scope = /** @type {any} */ (scope.upper)) {
        const found = scope.set.get(node.name)?.defs[0]?.node;
        if (found) return /** @type {any} */ (found);
      }
    };
    /** The value behind a name declared in this file, else the node itself. @param {any} node */
    const resolve = (node) => {
      if (node?.type !== "Identifier") return node;
      const found = definitionOf(node);
      return found?.type === "VariableDeclarator" ? found.init : found;
    };
    /** The name a called function was exported under, so a renamed import is still known. @param {any} callee */
    const calledName = (callee) => {
      if (callee.type !== "Identifier") return "";
      const found = definitionOf(callee);
      return found?.type === "ImportSpecifier" ? (found.imported.name ?? found.imported.value) : callee.name;
    };

    return {
      /** @param {any} node */
      CallExpression(node) {
        const name = calledName(node.callee);
        // Called without `new`, Date gives the time now, whatever it is given.
        if (name === "Date") reads.push({ node, what: "Date()" });
        if (CLOCK_DEFAULTS.has(name) && !node.arguments.length) reads.push({ node, what: `${name}() without a time` });
        if (!QUERY_BUILDERS.has(name)) return;
        const definition = resolve(node.arguments[0]);
        if (definition?.type !== "ObjectExpression") return void handlers.add(definition);
        const handler = definition.properties.find((/** @type {any} */ item) => item.type === "Property" && !item.computed && (item.key.name ?? item.key.value) === "handler");
        handlers.add(resolve(handler?.value));
      },
      /** @param {any} node */
      NewExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "Date" && !node.arguments.length) reads.push({ node, what: "new Date()" });
      },
      /** @param {any} node */
      MemberExpression(node) {
        const what = sourceCode.getText(node).replace("?.", ".").replace(/^globalThis\./, "");
        if (READS.has(what)) reads.push({ node, what });
      },
      // A handler may be declared below or above the query that uses it, so reads are judged at the end.
      "Program:exit"() {
        for (const { node, what } of reads) {
          let around = node.parent;
          while (around && !handlers.has(around)) around = around.parent;
          if (around) context.report({ node, messageId: "read", data: { what } });
        }
      },
    };
  },
};

const convexQueries = { rules: { "no-clock": noClock } };
export default convexQueries;
