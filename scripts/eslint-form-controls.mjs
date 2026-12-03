import { getStaticValue, ReferenceTracker } from "@eslint-community/eslint-utils";

const factory = { createElement: { [ReferenceTracker.CALL]: true } };
const reactImports = { react: { [ReferenceTracker.ESM]: true, ...factory, default: factory } };

/** @type {import("eslint").Rule.RuleModule} */
const noNativeSelect = {
  meta: {
    type: "problem",
    schema: [],
    messages: { useSelect: "Use SelectField or the shared Select primitives for dropdowns." },
  },
  create(context) {
    return {
      "JSXOpeningElement[name.type='JSXIdentifier'][name.name='select']"(node) {
        context.report({ node, messageId: "useSelect" });
      },
      "Program:exit"(program) {
        const scope = context.sourceCode.getScope(program);
        const tracker = new ReferenceTracker(scope);
        const factories = [
          tracker.iterateEsmReferences(reactImports),
          tracker.iterateGlobalReferences({ document: factory }),
        ];
        for (const calls of factories) {
          for (const { node } of calls) {
            if (node.type !== "CallExpression" || !node.arguments[0]) continue;
            if (getStaticValue(node.arguments[0], context.sourceCode.getScope(node))?.value === "select") {
              context.report({ node, messageId: "useSelect" });
            }
          }
        }
      },
    };
  },
};

const formControls = { rules: { "no-native-select": noNativeSelect } };
export default formControls;
