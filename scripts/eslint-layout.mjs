// Layout lint rules (output/layout-overflow plan, L2). When in doubt, they skip: a miss is accepted
// (the layout suite checks real geometry), a false positive is not.
//
// A class value is evaluated only when every part of it is known:
// - string literals, and template literals whose interpolations are same-file string consts;
// - cn/twMerge (merged with the installed tailwind-merge, as at runtime) and clsx/twJoin (joined)
//   calls whose arguments are all known;
// - same-file consts whose initializers are known, and `as const` object members;
// - at most one conditional part in the whole value: a ternary with two known arms, one `&&`, or one
//   object key. Each concrete outcome is checked after merging. Local boolean and string consts fold.
// Anything else (props, spreads, cva factory calls, other calls, a second conditional) skips the value.
// Findings are reported where a class attribute uses the value, never at a private intermediate.
//
// cva definitions are checked on their own: the base, then the base with one variant value or one
// compound class, the latter only when no other variant group or compound touches the property the
// rule checks.
//
// A class counts only at the widths and pointers its variants allow. When two classes set the same
// property, a winner is settled only when it is certain: `!` beats no `!`, a variant beats no variant,
// and a larger min-width breakpoint beats a smaller one. Anything else is ambiguous and not reported.
// The truncate rule ignores states and child selectors (hover:, data-*, [&>a]:); a bare fr track is
// checked with its own states on. An inline style that may set the checked property skips the element.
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
/** An arbitrary property such as `[display:block]` that sets one of these CSS properties. @param {string[]} properties */
const arbitrary = (properties) => (/** @type {string} */ u) => new RegExp(`^\\[(${properties.join("|")}):`).test(u);
const arbitraryTruncation = arbitrary(["display", "white-space", "text-overflow", "overflow", "overflow-x"]);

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

/** The raw initializer of a same-file `const name = …`. @param {any} context @param {any} node @param {string} name */
function constInit(context, node, name) {
  const def = definitionOf(context, node, name);
  return def?.type === "Variable" && def.parent.kind === "const" && def.node.id.type === "Identifier" ? def.node.init : undefined;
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

/** A cva() call: imported from class-variance-authority, or a global. @param {any} context @param {any} node */
function isCva(context, node) {
  if (node.callee.type !== "Identifier" || node.callee.name !== "cva") return false;
  const source = importOf(context, node, "cva");
  return source === undefined || (source?.module === "class-variance-authority" && source.imported === "cva");
}

/** @param {any} property */
const keyName = (property) => property.key.type === "Identifier" && !property.computed ? property.key.name : typeof property.key.value === "string" ? property.key.value : undefined;

/** true or false when a value is a literal or a same-file literal const, otherwise undefined. @param {any} context @param {any} node @param {Set<any>} [seen] @returns {boolean | undefined} */
function constant(context, node, seen = new Set()) {
  node = unwrap(node);
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  if (node.type === "Literal") return Boolean(node.value);
  if (node.type === "TemplateLiteral" && !node.expressions.length) return Boolean(node.quasis[0].value.cooked);
  if (node.type === "UnaryExpression" && node.operator === "void") return false;
  if (node.type === "UnaryExpression" && node.operator === "!") { const inner = constant(context, node.argument, seen); return inner === undefined ? undefined : !inner; }
  if (node.type === "Identifier") return node.name === "undefined" ? false : constant(context, constInit(context, node, node.name), seen);
  return undefined;
}

/** @typedef {{ context: any, conditionals: number }} Reader */

/** Every combination of the parts' outcomes, joined in order (one part at most has two). @param {string[][][]} parts */
const combine = (parts) => parts.reduce((lists, outcomes) => lists.flatMap((list) => outcomes.map((more) => [...list, ...more])), /** @type {string[][]} */ ([[]]));

/**
 * The concrete class lists a value can produce, or null when a part isn't known or there is more than
 * one conditional part. Arrays and objects count only inside a class helper call (`list`).
 * @param {Reader} reader @param {any} node @param {Set<any>} seen @param {boolean} list @returns {string[][] | null}
 */
function outcomes(reader, node, seen, list) {
  node = unwrap(node);
  if (!node || seen.has(node)) return null;
  seen = new Set(seen).add(node);
  /** @param {any} next */
  const read = (next, inList = list) => outcomes(reader, next, seen, inList);
  /** A conditional part: counted, with every branch known and itself unconditional. @param {any[]} branches */
  const branch = (branches) => {
    if (++reader.conditionals > 1) return null;
    const lists = branches.map((b) => (b === null ? [[]] : read(b)));
    return lists.every((l) => l && l.length === 1) ? lists.map((l) => /** @type {string[][]} */ (l)[0]) : null;
  };
  /** Joins parts in order, or null if any is unknown. @param {(string[][] | null)[]} parts */
  const join = (parts) => parts.every(Boolean) ? combine(/** @type {string[][][]} */ (parts)) : null;
  switch (node.type) {
    case "Literal":
      if (typeof node.value === "string") return [tokensOf(node.value)];
      return node.value === null || node.value === false || node.value === true || node.value === 0 ? [[]] : null;
    case "JSXExpressionContainer": return read(node.expression);
    case "TemplateLiteral": {
      // Known only when each interpolation is a same-file string standing as whole tokens; the text is
      // then exact, in source order. Tailwind never generates a class glued to an interpolation.
      let text = node.quasis[0].value.cooked;
      for (let i = 0; i < node.expressions.length; i++) {
        const value = stringValue(reader.context, node.expressions[i], seen);
        const after = node.quasis[i + 1].value.cooked;
        if (value === undefined || text === null || after === null || /\S$/.test(text) || /^\S/.test(after)) return null;
        text += value + after;
      }
      return text === null ? null : [tokensOf(text)];
    }
    case "ConditionalExpression": {
      const test = constant(reader.context, node.test);
      return test === true ? read(node.consequent) : test === false ? read(node.alternate) : branch([node.consequent, node.alternate]);
    }
    case "LogicalExpression": {
      const left = constant(reader.context, node.left);
      if (node.operator === "&&") return left === false ? [[]] : left === true ? read(node.right) : branch([node.right, null]);
      if (node.operator === "||") return left === true ? read(node.left) : left === false ? read(node.right) : null;
      return null;
    }
    case "ArrayExpression":
      return list ? join(node.elements.map((/** @type {any} */ e) => (e === null ? [[]] : e.type === "SpreadElement" ? null : read(e)))) : null;
    case "ObjectExpression":
      return list ? join(node.properties.map((/** @type {any} */ property) => {
        const key = property.type === "Property" ? keyName(property) : undefined;
        if (key === undefined) return null;
        const on = constant(reader.context, property.value);
        return on === true ? [tokensOf(key)] : on === false ? [[]] : branch([{ type: "Literal", value: key }, null]);
      })) : null;
    case "CallExpression": {
      const helper = helperOf(reader.context, node);
      if (!helper) return null;
      const lists = join(node.arguments.map((/** @type {any} */ a) => (a.type === "SpreadElement" ? null : read(a, true))));
      return lists && helper.merge ? lists.map(mergeClasses) : lists;
    }
    case "Identifier": {
      if (node.name === "undefined") return [[]];
      const init = constInit(reader.context, node, node.name);
      return init ? read(init) : null;
    }
    case "MemberExpression": {
      const value = memberValue(reader.context, node);
      return value ? read(value) : null;
    }
    default:
      return null;
  }
}

/** The text of a same-file string const or string literal, if known. @param {any} context @param {any} node @param {Set<any>} seen @returns {string | undefined} */
function stringValue(context, node, seen) {
  node = unwrap(node);
  if (!node || seen.has(node)) return undefined;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && !node.expressions.length) return node.quasis[0].value.cooked ?? undefined;
  if (node.type === "Identifier") return stringValue(context, constInit(context, node, node.name), new Set(seen).add(node));
  return undefined;
}

/** `OBJECT.key` where OBJECT is a same-file `const … = { … } as const`, so its members can't change. @param {any} context @param {any} node MemberExpression */
function memberValue(context, node) {
  if (node.object.type !== "Identifier") return undefined;
  const init = constInit(context, node, node.object.name);
  const readonly = init?.type === "TSAsExpression" && init.typeAnnotation.type === "TSTypeReference" && init.typeAnnotation.typeName.name === "const";
  const object = readonly ? unwrap(init) : undefined;
  const name = !node.computed && node.property.type === "Identifier" ? node.property.name : node.property.type === "Literal" ? String(node.property.value) : undefined;
  return object?.type === "ObjectExpression" ? object.properties.find((/** @type {any} */ p) => p.type === "Property" && keyName(p) === name)?.value : undefined;
}

/** The concrete class lists of a value, or null when it can't be known. @param {any} context @param {any} node */
export const classOutcomes = (context, node) => outcomes({ context, conditionals: 0 }, node, new Set(), false);

/** One unconditional known class list in a cva definition (which joins arrays like clsx), or null. @param {any} context @param {any} node */
function knownList(context, node) {
  const reader = { context, conditionals: 0 };
  const lists = outcomes(reader, node, new Set(), true);
  return lists && reader.conditionals === 0 ? lists[0] : null;
}

/** @param {any} attribute JSXAttribute */
const isClassAttribute = (attribute) =>
  attribute.type === "JSXAttribute" && attribute.name.type === "JSXIdentifier" && /^(class|className)$|ClassName$/.test(attribute.name.name);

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

/**
 * An element's className outcomes, merged after the inline-flex base of a UI primitive. Null when
 * unknown, or when a spread after className could replace it. @param {any} context @param {any} opening JSXOpeningElement
 */
function elementOutcomes(context, opening) {
  const index = opening.attributes.findIndex((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === "className");
  if (opening.attributes.slice(index + 1).some((/** @type {any} */ a) => a.type === "JSXSpreadAttribute")) return null;
  const attribute = opening.attributes[index];
  const lists = attribute?.value ? classOutcomes(context, attribute.value) : [[]];
  return lists && isFlexPrimitive(context, opening) ? lists.map((list) => mergeClasses(["inline-flex", ...list])) : lists;
}

/**
 * Whether an element's inline style may set one of these keys: a spread may carry a style, and a style
 * may set them unless it is an object literal without them. @param {any} opening @param {string[]} keys
 */
function styleMaySet(opening, keys) {
  if (opening.attributes.some((/** @type {any} */ a) => a.type === "JSXSpreadAttribute")) return true;
  const style = opening.attributes.find((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === "style");
  if (!style) return false;
  const value = style.value?.type === "JSXExpressionContainer" ? unwrap(style.value.expression) : undefined;
  return value?.type !== "ObjectExpression" || value.properties.some((/** @type {any} */ p) => p.type !== "Property" || keys.includes(keyName(p) ?? ""));
}

/**
 * The class lists a cva definition produces on its own: the base, then the base with one variant
 * value or compound class, only when no other variant group or compound touches what the rule checks.
 * @param {any} context @param {any} node @param {(token: string) => boolean} touches
 */
function cvaOutcomes(context, node, touches) {
  const [base, options] = node.arguments.map(unwrap);
  const baseList = base ? knownList(context, base) : [];
  if (!baseList) return [];
  /** @param {any} object @param {string} name */
  const field = (object, name) => object?.type === "ObjectExpression"
    ? unwrap(object.properties.find((/** @type {any} */ p) => p.type === "Property" && keyName(p) === name)?.value) : undefined;
  const variants = field(options, "variants");
  /** @type {(string[] | null)[][]} */
  const groups = variants?.type === "ObjectExpression" ? variants.properties.map((/** @type {any} */ group) => {
    const values = group.type === "Property" ? unwrap(group.value) : undefined;
    return values?.type === "ObjectExpression"
      ? values.properties.map((/** @type {any} */ p) => (p.type === "Property" ? knownList(context, p.value) : null))
      : [null];
  }) : [];
  const compounds = field(options, "compoundVariants");
  /** @type {(string[] | null)[]} */
  const compoundLists = compounds?.type === "ArrayExpression"
    ? compounds.elements.map((/** @type {any} */ e) => { const entry = unwrap(e); return entry?.type === "ObjectExpression" ? knownList(context, field(entry, "class") ?? field(entry, "className")) : null; })
    : [];
  /** An unknown list may touch anything. @param {(string[] | null)[]} lists */
  const touchesAny = (lists) => lists.some((list) => !list || list.some(touches));
  const lists = [baseList];
  groups.forEach((values, g) => {
    if (touchesAny(groups.filter((_, other) => other !== g).flat()) || touchesAny(compoundLists)) return;
    for (const value of values) if (value) lists.push([...baseList, ...value]);
  });
  compoundLists.forEach((compound, c) => {
    if (!compound || touchesAny(groups.flat()) || touchesAny(compoundLists.filter((_, other) => other !== c))) return;
    lists.push([...baseList, ...compound]);
  });
  return lists;
}

/**
 * Visits each class attribute (the consumer of a class value) and each cva definition, and reports
 * each finding once per location.
 * @param {any} context
 * @param {{ touches: (token: string) => boolean, styleKeys?: string[], findings: (lists: string[][]) => string[], report: (node: any, key: string) => void }} rule
 */
function eachClassValue(context, { touches, styleKeys = [], findings, report }) {
  return {
    /** @param {any} node */
    JSXAttribute(node) {
      if (!isClassAttribute(node) || !node.value) return;
      const element = node.name.name === "className";
      if (element && styleKeys.length && styleMaySet(node.parent, styleKeys)) return;
      const lists = element ? elementOutcomes(context, node.parent) : classOutcomes(context, node.value);
      if (lists) for (const key of new Set(findings(lists))) report(node, key);
    },
    /** @param {any} node */
    CallExpression(node) {
      if (isCva(context, node)) for (const key of new Set(findings(cvaOutcomes(context, node, touches)))) report(node, key);
    },
  };
}

/** @param {string} message @returns {any} */
const meta = (message) => ({ type: "problem", schema: [], messages: { violation: message } });

// ---- Blocking rules ----

/** @param {string} token */
const touchesTruncation = (token) => {
  const { utility } = parseToken(token);
  return [display, textOverflow, whiteSpace, overflowX].some((property) => property(utility) !== undefined) || arbitraryTruncation(utility);
};

/** @type {import("eslint").Rule.RuleModule} */
const noTruncateOnFlex = {
  meta: meta("`truncate` on a flex or grid box never shows an ellipsis: the text sits in an anonymous flex item. Put `truncate` on an inner text span with `min-w-0` (<span className=\"min-w-0 truncate\">)."),
  create(context) {
    return eachClassValue(context, {
      touches: touchesTruncation,
      styleKeys: ["display"],
      findings: (lists) => lists.some(truncatesOnFlex) ? ["truncate"] : [],
      report: (node) => context.report({ node, messageId: "violation" }),
    });
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noBareFrTrack = {
  meta: meta("`{{token}}` has {{tracks}}. A bare `fr` track can't shrink below its content's min-content width, so a long word or wide child widens the grid. Use `minmax(0,1fr)`: `{{fixed}}`."),
  create(context) {
    return eachClassValue(context, {
      touches: (token) => setsColumns(parseToken(token).utility),
      styleKeys: ["gridTemplateColumns", "gridTemplate", "grid"],
      findings: (lists) => lists.flatMap((list) => list.filter((token, i) => bareTracks(token).length && winsColumns(list, i))),
      report: (node, token) => {
        const template = /** @type {string} */ (columnTemplate(token));
        const at = token.lastIndexOf(template);
        const named = [...new Set(bareTracks(token))].map((track) => `\`${track}\``);
        const fixed = token.slice(0, at) + minmaxTemplate(template) + token.slice(at + template.length);
        context.report({ node, messageId: "violation", data: { token, tracks: named.length > 1 ? `bare ${named.join(", ")} tracks` : `a bare ${named[0]} track`, fixed } });
      },
    });
  },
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
    return eachClassValue(context, {
      touches: () => false,
      findings: (lists) => lists.flat().filter((token) => { const { variants, utility } = parseToken(token); return utility === "contents" && variants.length > 0; }),
      report: (node, token) => context.report({ node, messageId: "violation", data: { token } }),
    });
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noBreakAll = {
  meta: meta("`break-all` splits words anywhere, even words that would fit on the next line. Use `[overflow-wrap:anywhere]` for text; keep `break-all` for codes, URLs and IDs."),
  create(context) {
    return eachClassValue(context, {
      touches: () => false,
      findings: (lists) => lists.flat().filter((token) => parseToken(token).utility === "break-all"),
      report: (node) => context.report({ node, messageId: "violation" }),
    });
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
