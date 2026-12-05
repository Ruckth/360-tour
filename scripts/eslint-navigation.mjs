// A page that is still on screen must act on its own route, never on a navigation that has started
// (output/navigation/navigation-expectations.html, rules R1 and R2). An effect that writes the URL
// runs while the next page loads, and its push or replace aborts that navigation: the click bounces.

/** Methods of `@/platform/navigation`'s router (and TanStack's) that change the URL. */
const routerMethods = new Set(["push", "replace", "navigate"]);
const effects = new Set(["useEffect", "useLayoutEffect"]);

/** @param {any} node */
const nameOf = (node) =>
  node?.type === "Identifier" ? node.name
  : node?.type === "MemberExpression" && !node.computed && node.property.type === "Identifier" ? node.property.name
  : undefined;

/** `nav` in `const nav = useRouter()`, under any name. @param {any} scope @param {any} identifier */
function boundToUseRouter(scope, identifier) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(identifier.name);
    if (variable) return variable.defs.some((/** @type {any} */ def) =>
      def.node.type === "VariableDeclarator" && def.node.id === def.name &&
      def.node.init?.type === "CallExpression" && nameOf(def.node.init.callee) === "useRouter");
  }
  return false;
}

/**
 * `router.push(…)`, `props.router.replace(…)`, or a router from `useRouter()` under another name; not
 * `items.push(…)`. @param {any} callee @param {any} scope
 */
const isRouterWrite = (callee, scope) =>
  callee.type === "MemberExpression" && routerMethods.has(nameOf(callee) ?? "") &&
  (/router$/i.test(nameOf(callee.object) ?? "") || (callee.object.type === "Identifier" && boundToUseRouter(scope, callee.object)));

/** `useEffect(() => …)` or `React.useLayoutEffect(function () { … })`: the effect's own callback. @param {any} node */
const isEffectCallback = (node) =>
  (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") &&
  node.parent.type === "CallExpression" && node.parent.arguments[0] === node && effects.has(nameOf(node.parent.callee) ?? "");

/** `undefined`, `null` or `void …`: an `onlyWhileOn` that drops nothing. @param {any} value */
const isNullish = (value) =>
  (value.type === "Identifier" && value.name === "undefined") ||
  (value.type === "Literal" && value.value === null && !value.regex) ||
  (value.type === "UnaryExpression" && value.operator === "void");

/**
 * The options argument (the second, after the href or the params) is an object literal with an
 * `onlyWhileOn` that names something. TanStack's own `navigate` has no such option. @param {any[]} args
 */
const passesOnlyWhileOn = ([, options]) => options?.type === "ObjectExpression" && options.properties.some((/** @type {any} */ property) =>
  property.type === "Property" && !property.computed && (property.key.name ?? property.key.value) === "onlyWhileOn" && !isNullish(property.value));

/** @type {import("eslint").Rule.RuleModule} */
const noEffectUrlWrites = {
  meta: {
    type: "problem",
    docs: { description: "Disallow URL writes in effects unless they pass onlyWhileOn" },
    schema: [{
      type: "object",
      properties: { helpers: { type: "array", items: { type: "string" }, uniqueItems: true } },
      additionalProperties: false,
    }],
    messages: {
      effectWrite: "{{name}}() in an effect runs while another page loads and aborts that navigation. Pass { onlyWhileOn: <this page's path> }, move a fixed rewrite to the route's beforeLoad, or explain an exemption.",
    },
  },
  create(context) {
    const helpers = new Set(context.options[0]?.helpers ?? []);
    return {
      CallExpression(node) {
        const callee = /** @type {any} */ (node.callee);
        const helper = helpers.has(nameOf(callee) ?? "");
        if (!helper && !isRouterWrite(callee, context.sourceCode.getScope(node))) return;
        if (passesOnlyWhileOn(node.arguments)) return;
        // Anywhere inside the effect callback, including timers, listeners and promise callbacks it creates.
        if (!context.sourceCode.getAncestors(node).some(isEffectCallback)) return;
        context.report({ node, messageId: "effectWrite", data: { name: helper ? nameOf(callee) : `${nameOf(callee.object) ?? "router"}.${nameOf(callee)}` } });
      },
    };
  },
};

const navigation = { rules: { "no-effect-url-writes": noEffectUrlWrites } };
export default navigation;
