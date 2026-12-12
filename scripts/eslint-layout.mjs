// Layout lint rules (output/layout-overflow plan, L2). When in doubt, they skip: a miss is accepted
// (the layout suite checks real geometry), a false positive is not.
//
// Only className attributes are read, and only in these forms:
// - a string literal, or a template literal with no interpolation;
// - a cn/twMerge (merged with the installed tailwind-merge, as at runtime) or clsx/twJoin (joined)
//   call whose arguments are such strings plus at most one conditional: a ternary with two string
//   arms, or `condition && string`. Each outcome is checked. A literal condition folds; a condition
//   on a plain const skips the element, since it can't go both ways.
// Anything else skips the element: names, members, arrays, objects, interpolations, other calls, cva
// and a second conditional. So does a spread, a `style` prop, or `asChild` on a UI primitive.
// Each rule reports at most once per className attribute.
//
// A class counts only at the widths and pointers its variants allow. When two classes set the same
// property, a winner is settled only when it is certain: `!` beats no `!`, a variant beats no variant,
// and a larger min-width breakpoint beats a smaller one. Anything else is ambiguous and not reported.
// The truncate rule ignores states and child selectors (hover:, data-*, [&>a]:); a bare fr track is
// checked with its own states on.
//
// eslint.config.mjs blocks the rules in `blockingRules`. Their old hits are counted in
// eslint-suppressions.json under a per-file count limit (scripts/layout-suppressions-limit.mjs). The
// `reportRules` only count (`bun run lint:layout-report`) until L10 makes them accurate enough to block.
import path from "node:path";
import { twMerge } from "tailwind-merge";

/** Class helpers by local call name: the module they must come from, and whether they merge. */
const helpers = new Map([
  ["cn", { module: "src/lib/utils", imported: ["cn"], merge: true }],
  ["twMerge", { module: "tailwind-merge", imported: ["twMerge"], merge: true }],
  ["twJoin", { module: "tailwind-merge", imported: ["twJoin"], merge: false }],
  ["clsx", { module: "clsx", imported: ["clsx", "default"], merge: false }],
]);
/** UI primitives whose root runs cn(<inline-flex base>, className), by module. Update with D6 if they move. */
const flexPrimitives = new Map([["src/components/ui/button", new Set(["Button", "ButtonLink"])], ["src/components/ui/badge", new Set(["Badge"])]]);
/** UI primitives that grow to a 44px touch target (`pointer-coarse:min-h-11`) unless told otherwise. */
const touchControls = new Set(["Button", "ButtonLink", "Input", "SelectTrigger", "ToggleGroupItem"]);
const breakpoints = ["sm", "md", "lg", "xl", "2xl"];

/**
 * Splits a class token into variants, utility and the `!` important marker. Colons inside [] or ()
 * belong to an arbitrary value: `max-md:[&>a]:grid-cols-[1fr_auto]` has variants ["max-md", "[&>a]"].
 * @param {string} token
 */
export function parseToken(token) {
  const variants = [];
  let depth = 0, start = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth = Math.max(0, depth - 1);
    else if (c === ":" && depth === 0) { variants.push(token.slice(start, i)); start = i + 1; }
  }
  const utility = token.slice(start);
  return { variants, utility: utility.replace(/^!|!$/g, ""), important: /^!|!$/.test(utility) };
}

/** @typedef {ReturnType<typeof parseToken>} Token */

/** @param {string} text */
const tokensOf = (text) => text.split(/\s+/).filter(Boolean);

/** tailwind-merge over one class list. @param {string[]} list */
export const mergeClasses = (list) => tokensOf(twMerge(list.join(" ")));

// Widths: 0 is below sm, 1–5 are sm…2xl and up. Each paired with a fine and a coarse pointer.
const contexts = [0, 1, 2, 3, 4, 5].flatMap((width) => [{ width, coarse: false }, { width, coarse: true }]);

/**
 * Whether a token's variants apply in a context, or null when they name a state, child selector or
 * condition the rules don't model. @param {string[]} variants @param {{ width: number, coarse: boolean }} context
 */
function applies(variants, context) {
  for (const variant of variants) {
    const min = breakpoints.indexOf(variant);
    const max = variant.startsWith("max-") ? breakpoints.indexOf(variant.slice(4)) : -1;
    if (min >= 0) { if (context.width <= min) return false; }
    else if (max >= 0) { if (context.width > max) return false; }
    else if (variant === "pointer-coarse" || variant === "pointer-fine") { if (context.coarse !== (variant === "pointer-coarse")) return false; }
    else return null;
  }
  return true;
}

/** The largest min-width breakpoint of a chain made only of min-width breakpoints. @param {string[]} variants */
const minWidthRank = (variants) => variants.every((v) => breakpoints.includes(v)) ? Math.max(...variants.map((v) => breakpoints.indexOf(v) + 1)) : undefined;

/** Whether `a` certainly wins over `b` in the cascade. @param {Token} a @param {Token} b */
function beats(a, b) {
  if (a.important !== b.important) return a.important;
  if (!a.variants.length || !b.variants.length) return a.variants.length > 0 && !b.variants.length;
  const ra = minWidthRank(a.variants), rb = minWidthRank(b.variants);
  return ra !== undefined && rb !== undefined && ra > rb;
}

/**
 * The value a property takes in a context, or undefined when no class certainly wins.
 * @param {(utility: string) => string | undefined} property @param {string} fallback
 * @param {Token[]} tokens @param {{ width: number, coarse: boolean }} context
 */
function valueIn(property, fallback, tokens, context) {
  /** @type {{ value: string, token: Token }[]} */
  const active = [];
  for (const token of tokens) {
    const value = property(token.utility);
    if (value !== undefined && applies(token.variants, context) === true) active.push({ value, token });
  }
  if (!active.length) return fallback;
  const winners = new Set(active.filter((a) => active.every((b) => b.value === a.value || beats(a.token, b.token))).map((a) => a.value));
  return winners.size === 1 ? [...winners][0] : undefined;
}

/** @param {string} u */
const display = (u) =>
  /^(inline-)?(flex|grid)$/.test(u) ? "flex"
  : /^(block|inline-block|inline|hidden|contents|flow-root|list-item|(inline-)?table(-[a-z-]+)?|line-clamp-(\d+|none))$/.test(u) ? "other"
  : undefined;
/** @param {string} u */
const direction = (u) => /^flex-col(-reverse)?$/.test(u) ? "column" : /^flex-row(-reverse)?$/.test(u) ? "row" : undefined;
/** @param {string} u */
const textOverflow = (u) => u === "truncate" || u === "text-ellipsis" ? "ellipsis" : u === "text-clip" ? "clip" : undefined;
/** @param {string} u */
const whiteSpace = (u) =>
  u === "truncate" || u === "whitespace-nowrap" || u === "whitespace-pre" ? "nowrap"
  : /^whitespace-(normal|pre-wrap|pre-line|break-spaces)$/.test(u) ? "wrap"
  : undefined;
/** @param {string} u */
const overflowX = (u) =>
  u === "truncate" || /^overflow-(x-)?(hidden|clip|auto|scroll)$/.test(u) ? "clips"
  : /^overflow-(x-)?visible$/.test(u) ? "visible"
  : undefined;
/** An arbitrary property such as `[display:block]` that sets display or truncation. @param {string} u */
const arbitraryTruncation = (u) => /^\[(display|white-space|text-overflow|overflow|overflow-x):/.test(u);

/** `truncate` (or text-ellipsis + overflow + nowrap) certainly co-active with a flex or grid display. @param {string[]} list */
export function truncatesOnFlex(list) {
  const tokens = list.map(parseToken);
  if (tokens.some((t) => arbitraryTruncation(t.utility))) return false;
  return contexts.some((context) =>
    valueIn(display, "other", tokens, context) === "flex" &&
    valueIn(textOverflow, "clip", tokens, context) === "ellipsis" &&
    valueIn(whiteSpace, "wrap", tokens, context) === "nowrap" &&
    valueIn(overflowX, "visible", tokens, context) === "clips");
}

/** Splits at separators outside (), [] and {}. @param {string} text @param {RegExp} separator */
function splitTop(text, separator) {
  const parts = [];
  let depth = 0, current = "";
  for (const c of text) {
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
    if (depth === 0 && separator.test(c)) { if (current) parts.push(current); current = ""; }
    else current += c;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * The bare `fr` tracks of a grid template, top level and inside repeat(); minmax() and other
 * functions are left alone. "22rem_1fr" gives ["1fr"], "repeat(2,minmax(0,1fr))" gives [].
 * @param {string} template A CSS template, with Tailwind's `_` for spaces.
 * @returns {string[]}
 */
export function bareFrTracks(template) {
  const css = template.replace(/\\_/g, "\0").replace(/_/g, " ").replace(/\0/g, "_");
  return splitTop(css, /\s/).flatMap((track) => {
    const repeat = /^repeat\((.*)\)$/s.exec(track);
    if (repeat) return bareFrTracks(splitTop(repeat[1], /,/).slice(1).join(" "));
    return /^\d*\.?\d+fr$/.test(track) ? [track] : [];
  });
}

/** The same template with each bare `fr` track wrapped in minmax(0,…). @param {string} template @returns {string} */
function minmaxTemplate(template) {
  return splitTop(template, /_/).map((track) => {
    const repeat = /^repeat\((.*)\)$/s.exec(track);
    if (repeat) {
      const [count, ...body] = splitTop(repeat[1], /,/);
      return `repeat(${count},${minmaxTemplate(body.join(","))})`;
    }
    return /^\d*\.?\d+fr$/.test(track) ? `minmax(0,${track})` : track;
  }).join("_");
}

/** The column template of `grid-cols-[…]` or `[grid-template-columns:…]`, whatever its variants. @param {string} token */
const columnTemplate = (token) => {
  const { utility } = parseToken(token);
  return /^grid-cols-\[(.+)\]$/s.exec(utility)?.[1] ?? /^\[grid-template-columns:(.+)\]$/s.exec(utility)?.[1];
};
/** @param {string} token */
const bareTracks = (token) => { const template = columnTemplate(token); return template ? bareFrTracks(template) : []; };
/** @param {string} u */
const setsColumns = (u) => /^(grid-cols-|\[grid(-template(-columns)?)?:)/.test(u);

/**
 * Whether the column token at `index` certainly sets the columns somewhere: at some width and pointer,
 * with its own states and selectors on, no other column class that applies there ties or beats it.
 * @param {string[]} list @param {number} index
 */
function winsColumns(list, index) {
  const tokens = list.map(parseToken), token = tokens[index];
  const states = token.variants.filter((v) => applies([v], contexts[0]) === null);
  /** @param {Token} t @param {{ width: number, coarse: boolean }} context */
  const active = (t, context) => applies(t.variants.filter((v) => !states.includes(v)), context) === true;
  return contexts.some((context) => active(token, context) && tokens.every((other, i) =>
    i === index || other.utility === token.utility || !setsColumns(other.utility) || !active(other, context) || beats(token, other)));
}

// ---- Reading class values ----

/** @param {any} node */
const unwrap = (node) => {
  while (node && (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression")) node = node.expression;
  return node;
};

/** The definition of the variable `name` visible at `node`, or undefined for a global. @param {any} context @param {any} node @param {string} name */
function definitionOf(context, node, name) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return /** @type {any} */ (variable.defs[0]) ?? null;
  }
  return undefined;
}

/**
 * Where an imported name comes from: a repo path ("src/lib/utils") or a package, and the imported name.
 * Undefined for a global, null for a local binding. @param {any} context @param {any} node @param {string} name
 */
function importOf(context, node, name) {
  const def = definitionOf(context, node, name);
  if (def === undefined) return undefined;
  if (def?.type !== "ImportBinding") return null;
  const source = String(def.parent.source.value);
  const file = source.startsWith("@/") ? `src/${source.slice(2)}`
    : source.startsWith(".") ? path.relative(context.cwd, path.resolve(path.dirname(context.filename), source)).split(path.sep).join("/")
    : source;
  const imported = def.node.type === "ImportSpecifier" ? (def.node.imported.name ?? def.node.imported.value) : "default";
  return { module: file.replace(/\.(tsx?|jsx?)$/, ""), imported };
}

/** The class helper a call uses, if it is one: imported under its own name from its module, or a global. @param {any} context @param {any} node CallExpression */
function helperOf(context, node) {
  if (node.callee.type !== "Identifier") return undefined;
  const helper = helpers.get(node.callee.name);
  if (!helper) return undefined;
  const source = importOf(context, node, node.callee.name);
  return source === undefined || (source && source.module === helper.module && helper.imported.includes(source.imported)) ? helper : undefined;
}

/** The text of a string literal or of a template literal with no interpolation. @param {any} node @returns {string | undefined} */
function stringOf(node) {
  node = unwrap(node);
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0].value.cooked ?? undefined;
  return undefined;
}

/**
 * Whether a condition can go both ways: it reads a parameter, a `let`, a destructured value, a member,
 * a call or a global. Literals and plain same-file consts can't. @param {any} context @param {any} node @returns {boolean}
 */
function varies(context, node) {
  node = unwrap(node);
  switch (node.type) {
    case "Literal": return false;
    case "Identifier": {
      const def = definitionOf(context, node, node.name);
      return node.name !== "undefined" && !(def?.type === "Variable" && def.parent.kind === "const" && def.node.id.type === "Identifier");
    }
    case "UnaryExpression": return varies(context, node.argument);
    case "BinaryExpression": case "LogicalExpression": return varies(context, node.left) || varies(context, node.right);
    case "TemplateLiteral": return node.expressions.some((/** @type {any} */ e) => varies(context, e));
    default: return true;
  }
}

/**
 * The class lists a className value can produce, or null when it isn't one of the read forms: a string
 * literal, a template literal with no interpolation, or a class helper call whose arguments are such
 * strings plus at most one conditional (a ternary with two string arms, or `condition && string`).
 * @param {any} context @param {any} value JSXAttribute value @returns {string[][] | null}
 */
export function classOutcomes(context, value) {
  const node = unwrap(value?.type === "JSXExpressionContainer" ? value.expression : value);
  const text = stringOf(node);
  if (text !== undefined) return [tokensOf(text)];
  const helper = node?.type === "CallExpression" ? helperOf(context, node) : undefined;
  if (!helper) return null;
  /** @type {string[][]} */
  let lists = [[]];
  let conditionals = 0;
  for (const argument of node.arguments) {
    const part = unwrap(argument);
    const ternary = part.type === "ConditionalExpression", and = part.type === "LogicalExpression" && part.operator === "&&";
    const arms = ternary ? [stringOf(part.consequent), stringOf(part.alternate)] : and ? [stringOf(part.right), ""] : [stringOf(part)];
    if (arms.some((arm) => arm === undefined)) return null;
    let choices = /** @type {string[]} */ (arms);
    if (ternary || and) {
      const test = unwrap(ternary ? part.test : part.left);
      if (varies(context, test)) { if (++conditionals > 1) return null; }
      else if (test.type === "Literal") choices = [test.value ? choices[0] : choices[1]];
      else return null; // a const condition can't go both ways, and its value isn't read
    }
    lists = lists.flatMap((list) => choices.map((choice) => [...list, ...tokensOf(choice)]));
  }
  return helper.merge ? lists.map(mergeClasses) : lists;
}

/** @param {any} element JSXOpeningElement */
const elementName = (element) =>
  element.name.type === "JSXIdentifier" ? element.name.name
  : element.name.type === "JSXMemberExpression" ? element.name.property.name
  : undefined;

/** Button, ButtonLink or Badge imported from the UI primitive modules, under any local name. @param {any} context @param {any} opening JSXOpeningElement */
function isFlexPrimitive(context, opening) {
  if (opening.name.type !== "JSXIdentifier") return false;
  const source = importOf(context, opening, opening.name.name);
  return Boolean(source && flexPrimitives.get(source.module)?.has(source.imported));
}

/** @param {any} opening JSXOpeningElement @param {string} name */
const hasAttribute = (opening, name) => opening.attributes.some((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === name);

/** Native form controls: their text isn't laid out as flex or grid items, so truncate still shows the ellipsis. */
const formControls = new Set(["input", "select", "textarea"]);

/**
 * An element's className outcomes, merged after the inline-flex base of a UI primitive. Null when the
 * value isn't read, when the element is a native form control, or when something else may restyle it:
 * a spread, a `style` prop, or `asChild` (the child's classes join its root). @param {any} context @param {any} opening JSXOpeningElement
 */
function elementOutcomes(context, opening) {
  if (opening.attributes.some((/** @type {any} */ a) => a.type === "JSXSpreadAttribute") || hasAttribute(opening, "style") || hasAttribute(opening, "asChild")) return null;
  if (opening.name.type === "JSXIdentifier" && formControls.has(opening.name.name)) return null;
  const attribute = opening.attributes.find((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === "className");
  const lists = attribute?.value ? classOutcomes(context, attribute.value) : [[]];
  return lists && isFlexPrimitive(context, opening) ? lists.map((list) => mergeClasses(["inline-flex", ...list])) : lists;
}

/**
 * Reports at most once per className attribute: the distinct findings of all its element's outcomes.
 * @param {any} context @param {(lists: string[][]) => string[]} findings @param {(node: any, found: string[]) => void} report
 */
const eachClassName = (context, findings, report) => ({
  /** @param {any} node */
  JSXAttribute(node) {
    if (node.name.name !== "className" || !node.value) return;
    const lists = elementOutcomes(context, node.parent);
    const found = lists ? [...new Set(findings(lists))] : [];
    if (found.length) report(node, found);
  },
});

/** @param {string} message @returns {any} */
const meta = (message) => ({ type: "problem", schema: [], messages: { violation: message } });

// ---- Blocking rules ----

/** @type {import("eslint").Rule.RuleModule} */
const noTruncateOnFlex = {
  meta: meta("`truncate` on a flex or grid box never shows an ellipsis: the text sits in an anonymous flex item. Put `truncate` on an inner text span with `min-w-0` (<span className=\"min-w-0 truncate\">)."),
  create: (context) => eachClassName(context,
    (lists) => lists.some(truncatesOnFlex) ? ["truncate"] : [],
    (node) => context.report({ node, messageId: "violation" })),
};

/** @param {string} token */
const fixedToken = (token) => {
  const template = /** @type {string} */ (columnTemplate(token));
  const at = token.lastIndexOf(template);
  return token.slice(0, at) + minmaxTemplate(template) + token.slice(at + template.length);
};
/** @param {string} token */
const describeTracks = (token) => {
  const named = [...new Set(bareTracks(token))].map((track) => `\`${track}\``);
  return `\`${token}\` has ${named.length > 1 ? `bare ${named.join(", ")} tracks` : `a bare ${named[0]} track`}`;
};

/** @type {import("eslint").Rule.RuleModule} */
const noBareFrTrack = {
  meta: meta("{{tokens}}. A bare `fr` track can't shrink below its content's min-content width, so a long word or wide child widens the grid. Use `minmax(0,1fr)`: {{fixed}}."),
  create: (context) => eachClassName(context,
    (lists) => lists.flatMap((list) => list.filter((token, i) => bareTracks(token).length && winsColumns(list, i))),
    (node, tokens) => context.report({ node, messageId: "violation", data: {
      tokens: tokens.map(describeTracks).join("; "),
      fixed: tokens.map((token) => `\`${fixedToken(token)}\``).join(", "),
    } })),
};

// ---- Report-only rules (scripts/layout-lint-report.mjs) ----

/** JSX elements directly inside `element` or one level further, through {cond && <X />}, ternaries and .map(). @param {any} element JSXElement @param {number} depth @returns {any[]} */
function childElements(element, depth) {
  /** @param {any} node @returns {any[]} */
  const fromNode = (node) => {
    node = unwrap(node);
    if (!node) return [];
    if (node.type === "JSXElement") return [node];
    if (node.type === "JSXFragment") return node.children.flatMap(fromNode);
    if (node.type === "JSXExpressionContainer") return fromNode(node.expression);
    if (node.type === "LogicalExpression") return fromNode(node.right);
    if (node.type === "ConditionalExpression") return [...fromNode(node.consequent), ...fromNode(node.alternate)];
    // {items.map((item) => <X />)}: the element the callback returns.
    const callback = node.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.property.name === "map" ? node.arguments[0] : undefined;
    if (callback?.type === "ArrowFunctionExpression" || callback?.type === "FunctionExpression") {
      return callback.body.type === "BlockStatement"
        ? callback.body.body.filter((/** @type {any} */ s) => s.type === "ReturnStatement").flatMap((/** @type {any} */ s) => fromNode(s.argument))
        : fromNode(callback.body);
    }
    return [];
  };
  const direct = element.children.flatMap(fromNode);
  return depth > 1 ? [...direct, ...direct.flatMap((/** @type {any} */ child) => childElements(child, depth - 1))] : direct;
}

/** Known className outcomes of an element, or none. @param {any} context @param {any} opening */
const listsOf = (context, opening) => elementOutcomes(context, opening) ?? [];
/** @param {string[]} list */
const parsedIn = (list) => list.map(parseToken);
/** A `pointer-coarse:` height or size of 44px or more. @param {Token} t */
const touchHeight = (t) => t.variants.includes("pointer-coarse") && /^(min-h|h|size)-(1[1-9]|[2-9]\d|\[.+\])$/.test(t.utility);

/** @param {any} context @param {any} element JSXElement */
function growsOnTouch(context, element) {
  const name = elementName(element.openingElement) ?? "";
  const lists = listsOf(context, element.openingElement);
  const reset = lists.length > 0 && lists.every((list) => parsedIn(list).some((t) => t.variants.includes("pointer-coarse") && /^(min-h|h)-(0|auto)$/.test(t.utility)));
  const linkButton = element.openingElement.attributes.some((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === "variant" && a.value?.value === "link");
  return (touchControls.has(name) && !reset && !linkButton) || lists.some((list) => parsedIn(list).some(touchHeight));
}

/** @type {import("eslint").Rule.RuleModule} */
const noFixedHeightAroundTouch = {
  meta: meta("A fixed `{{height}}` around controls that grow to 44px on touch (`pointer-coarse:min-h-11`) clips them. Use `min-h-*`, or give the wrapper a `pointer-coarse:` height."),
  create(context) {
    return {
      /** @param {any} node */
      JSXElement(node) {
        for (const list of listsOf(context, node.openingElement)) {
          const tokens = parsedIn(list);
          const height = tokens.find((t) => !t.variants.length && /^h-(8|9|10)$/.test(t.utility));
          if (!height || tokens.some((t) => t.variants.includes("pointer-coarse") && /^(min-h|h|size)-/.test(t.utility))) continue;
          if (valueIn(display, "other", tokens, contexts[0]) !== "flex") continue;
          if (!childElements(node, 2).some((child) => growsOnTouch(context, child))) continue;
          context.report({ node: node.openingElement, messageId: "violation", data: { height: height.utility } });
          return;
        }
      },
    };
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noResponsiveContents = {
  meta: meta("`{{token}}` removes this box at some widths, so its children join the parent's layout and lose their own sizing and wrapping. Restructure the row instead of flattening it."),
  create(context) {
    return eachClassName(context,
      (lists) => lists.flat().filter((token) => { const { variants, utility } = parseToken(token); return utility === "contents" && variants.length > 0; }),
      (node, tokens) => context.report({ node, messageId: "violation", data: { token: tokens.join("`, `") } }));
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noBreakAll = {
  meta: meta("`break-all` splits words anywhere, even words that would fit on the next line. Use `[overflow-wrap:anywhere]` for text; keep `break-all` for codes, URLs and IDs."),
  create(context) {
    return eachClassName(context,
      (lists) => lists.flat().filter((token) => parseToken(token).utility === "break-all"),
      (node) => context.report({ node, messageId: "violation" }));
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noHeaderOffset = {
  meta: meta("`{{token}}` on a page root hardcodes clearance under the fixed SiteHeader. It breaks when the header's height changes (L5 gives the shell one owner)."),
  create(context) {
    return {
      /** @param {any} node */
      JSXElement(node) {
        // A component's outermost element, or the first element inside it (<div className="pb-32"><div className="pt-20">).
        const ancestors = context.sourceCode.getAncestors(node);
        const fn = ancestors.findLastIndex((/** @type {any} */ a) => /Function/.test(a.type));
        const outer = ancestors.slice(fn + 1).filter((/** @type {any} */ a) => a.type === "JSXElement");
        if (outer.length > 1 || (outer.length === 1 && (node.parent !== outer[0] || childElements(outer[0], 1)[0] !== node))) return;
        const offset = listsOf(context, node.openingElement).flat().find((token) => {
          const { variants, utility } = parseToken(token);
          return /^p[ty]-(16|20|24|28|32)$/.test(utility) && variants.every((v) => breakpoints.includes(v));
        });
        if (offset) context.report({ node: node.openingElement, messageId: "violation", data: { token: offset } });
      },
    };
  },
};

/** A child that is a button, link or input of some kind. @param {any} element JSXElement */
const isControl = (element) => {
  const name = elementName(element.openingElement) ?? "";
  return /^(button|a|input|select|textarea)$/.test(name) || /^(Button|ButtonLink|CopyButton|RowMenu|MoreMenu|ThemeToggle)$|(Button|Menu|Trigger|Select|Link|Toggle)$/.test(name);
};

/** @type {import("eslint").Rule.RuleModule} */
const wrapControlRows = {
  meta: meta("A flex row with {{count}} controls and no `flex-wrap` overflows on narrow screens. Add `flex-wrap`, or move secondary actions into a menu."),
  create(context) {
    return {
      /** @param {any} node */
      JSXElement(node) {
        const nowrapRow = listsOf(context, node.openingElement).some((list) => {
          const tokens = parsedIn(list);
          return valueIn(display, "other", tokens, contexts[0]) === "flex" && !tokens.some((t) => /^(inline-)?grid$/.test(t.utility)) &&
            valueIn(direction, "row", tokens, contexts[0]) === "row" && !tokens.some((t) => /^flex-wrap(-reverse)?$/.test(t.utility));
        });
        if (!nowrapRow) return;
        const count = childElements(node, 1).filter(isControl).length;
        if (count >= 3) context.report({ node: node.openingElement, messageId: "violation", data: { count: String(count) } });
      },
    };
  },
};

/** Rules that fail lint; eslint.config.mjs turns on exactly these. */
export const blockingRules = ["no-truncate-on-flex", "no-bare-fr-track"];
/** Rules that only count, in `bun run lint:layout-report`, until L10 moves them to `blockingRules`. */
export const reportRules = ["no-fixed-height-around-touch", "no-responsive-contents", "no-break-all", "no-header-offset", "wrap-control-rows"];

const layout = {
  rules: {
    "no-truncate-on-flex": noTruncateOnFlex,
    "no-bare-fr-track": noBareFrTrack,
    "no-fixed-height-around-touch": noFixedHeightAroundTouch,
    "no-responsive-contents": noResponsiveContents,
    "no-break-all": noBreakAll,
    "no-header-offset": noHeaderOffset,
    "wrap-control-rows": wrapControlRows,
  },
};
export default layout;
