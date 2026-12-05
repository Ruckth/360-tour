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

/** `router.push(…)`, `props.router.replace(…)`; not `items.push(…)`. @param {any} callee */
const isRouterWrite = (callee) => callee.type === "MemberExpression" && routerMethods.has(nameOf(callee) ?? "") && /router$/i.test(nameOf(callee.object) ?? "");

/** `useEffect(() => …)` or `React.useLayoutEffect(function () { … })`: the effect's own callback. @param {any} node */
const isEffectCallback = (node) =>
  (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") &&
  node.parent.type === "CallExpression" && node.parent.arguments[0] === node && effects.has(nameOf(node.parent.callee) ?? "");

/** An options object literal that names `onlyWhileOn`. @param {any[]} args */
const passesOnlyWhileOn = (args) => args.some((arg) => arg.type === "ObjectExpression" && arg.properties.some((/** @type {any} */ property) =>
  property.type === "Property" && !property.computed && (property.key.name ?? property.key.value) === "onlyWhileOn"));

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
        const callee = node.callee;
        const helper = helpers.has(nameOf(callee) ?? "");
        if (!helper && !isRouterWrite(callee)) return;
        if (passesOnlyWhileOn(node.arguments)) return;
        // Anywhere inside the effect callback, including timers, listeners and promise callbacks it creates.
        if (!context.sourceCode.getAncestors(node).some(isEffectCallback)) return;
        context.report({ node, messageId: "effectWrite", data: { name: helper ? nameOf(callee) : `router.${nameOf(callee)}` } });
      },
    };
  },
};

const navigation = { rules: { "no-effect-url-writes": noEffectUrlWrites } };
export default navigation;
