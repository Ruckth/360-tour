// convex/react's useQueriesHelper memoizes subscriptions on the `queries` object's reference
// identity. Passing a fresh object literal each render (including `{}` in a ternary) triggers a
// render-phase setState loop (React #301) under the real ConvexProvider.
// Only reads that need several queries at once (a dynamic set, pages) call useQueries directly; a
// single read that wants its error back uses useQueryStatus (src/shared/convex/use-query-status.ts),
// which compares args by value, so this rule never has to look at it.

/** @param {any} node */
function unwrap(node) {
  let current = node;
  while (
    current &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression")
  ) {
    current = current.expression;
  }
  return current;
}

/** @param {any} node */
const calleeName = (node) =>
  node?.type === "Identifier" ? node.name
  : node?.type === "MemberExpression" && !node.computed && node.property.type === "Identifier" ? node.property.name
  : undefined;

/**
 * True when `node` constructs a fresh object on every render, either directly or through a
 * non-module local binding. Module-level constants and `useMemo(...)` results return false.
 * @param {any} node
 * @param {any} scope
 * @param {Set<string>} [seen]
 */
function constructsFreshObject(node, scope, seen = new Set()) {
  const value = unwrap(node);
  if (!value) return false;
  if (value.type === "ObjectExpression") return true;
  if (value.type === "ConditionalExpression") {
    return constructsFreshObject(value.consequent, scope, seen) || constructsFreshObject(value.alternate, scope, seen);
  }
  if (value.type === "LogicalExpression") {
    return constructsFreshObject(value.left, scope, seen) || constructsFreshObject(value.right, scope, seen);
  }
  if (
    value.type === "CallExpression" &&
    value.callee.type === "MemberExpression" &&
    !value.callee.computed &&
    value.callee.object.type === "Identifier" &&
    value.callee.object.name === "Object" &&
    value.callee.property.type === "Identifier" &&
    (value.callee.property.name === "fromEntries" || value.callee.property.name === "assign")
  ) {
    return true;
  }
  if (value.type === "Identifier" && scope && !seen.has(value.name)) {
    for (let current = scope; current; current = current.upper) {
      const variable = current.set.get(value.name);
      if (!variable) continue;
      if (variable.scope.type === "module" || variable.scope.type === "global") return false;
      const nextSeen = new Set(seen);
      nextSeen.add(value.name);
      return variable.defs.some(
        (/** @type {any} */ def) =>
          def.node.type === "VariableDeclarator" &&
          def.node.id === def.name &&
          constructsFreshObject(def.node.init, variable.scope, nextSeen),
      );
    }
  }
  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
const stableUseQueries = {
  meta: {
    type: "problem",
    docs: { description: "Require a stable (memoized or module-constant) request object for convex/react useQueries" },
    schema: [],
    messages: {
      unstableRequest:
        "Pass a stable request object to useQueries (memoized with useMemo or a module-level constant, including an empty constant when off); a fresh object each render loops under ConvexProvider. For one query, use useQueryStatus instead.",
    },
  },
  create(context) {
    const queryHooks = new Set(["useQueries"]);
    return {
      ImportDeclaration(node) {
        if (node.source.value !== "convex/react") return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier" && specifier.imported.name === "useQueries") {
            queryHooks.add(specifier.local.name);
          }
        }
      },
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (!name || !queryHooks.has(name)) return;
        const firstArg = node.arguments[0];
        if (!firstArg) return;
        if (constructsFreshObject(firstArg, context.sourceCode.getScope(node))) {
          context.report({ node: firstArg, messageId: "unstableRequest" });
        }
      },
    };
  },
};

const convexReact = { rules: { "stable-use-queries": stableUseQueries } };
export default convexReact;
