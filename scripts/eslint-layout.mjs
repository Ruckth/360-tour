// Layout lint rules (output/layout-overflow plan, L2). They read Tailwind classes only from
// class-bearing expressions: className and *ClassName attributes, cn/clsx/twMerge/twJoin and cva
// calls, and the same-file constants those name. Other strings and unreadable parts add nothing.
//
// One choice at a time. An expression gives its unconditional classes, then the same classes with
// exactly one conditional choice added: one ternary arm, one && operand, one object key, one cva
// variant value or compound class. Two conditionals are never combined, so `a && "flex"` next to
// `b && "truncate"` is a documented miss, not a guess. Constant-false parts add nothing. cn() and
// twMerge() results go through the installed tailwind-merge, as they do at runtime.
//
// A class counts only at the widths and pointers its variants allow. When two classes set the same
// property, a winner is settled only when it is certain: `!` beats no `!`, a variant beats no variant,
// and a larger min-width breakpoint beats a smaller one. Anything else is ambiguous and not reported.
// States and child selectors (hover:, data-*, [&>a]:) are ignored.
//
// eslint.config.mjs blocks the rules in `blockingRules`. Their old hits are counted in
// eslint-suppressions.json under a per-file count limit (scripts/layout-suppressions-limit.mjs). The
// `reportRules` only count (`bun run lint:layout-report`) until L10 makes them accurate enough to block.
import path from "node:path";
import { twMerge } from "tailwind-merge";

/** Calls that join class lists in argument order. */
const joiners = new Set(["clsx", "cx", "classNames", "twJoin"]);
/** Calls that join and then merge with tailwind-merge (src/lib/utils.ts `cn` uses the default config). */
const mergers = new Set(["cn", "twMerge"]);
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

/** `truncate` (or text-ellipsis + overflow + nowrap) certainly co-active with a flex or grid display. @param {string[]} list */
export function truncatesOnFlex(list) {
  const tokens = list.map(parseToken);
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

/** @param {string} text */
const tokensOf = (text) => text.split(/\s+/).filter(Boolean);

/** Whole tokens in the static parts of a template literal; a token touching `${…}` is skipped. @param {any} node TemplateLiteral */
function templateTokens(node) {
  return node.quasis.flatMap((/** @type {any} */ quasi, /** @type {number} */ index) => {
    const text = quasi.value.cooked ?? quasi.value.raw;
    const tokens = tokensOf(text);
    if (index > 0 && /^\S/.test(text)) tokens.shift();
    if (index < node.quasis.length - 1 && /\S$/.test(text)) tokens.pop();
    return tokens;
  });
}

/** Drops repeated lists, keeping the first (the unconditional one). @param {string[][]} lists */
const unique = (lists) => [...new Map(lists.map((list) => [list.join(" "), list])).values()];

/**
 * Joins parts in order: first every part's unconditional list, then each single choice of one part
 * with the other parts' unconditional lists. @param {string[][][]} parts @returns {string[][]}
 */
function concat(parts) {
  const fixed = parts.map((part) => part[0]);
  const lists = [fixed.flat()];
  parts.forEach((part, i) => { for (const choice of part.slice(1)) lists.push(fixed.flatMap((list, j) => (j === i ? choice : list))); });
  return unique(lists);
}

/** One of the alternatives may apply, or none: nothing is unconditional. @param {...string[][]} alternatives */
const choose = (...alternatives) => unique([[], ...alternatives.flat()]);

/** @param {any} node */
const unwrap = (node) => {
  while (node && (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression")) node = node.expression;
  return node;
};

/** true or false when the value is a constant, otherwise undefined. @param {any} node @returns {boolean | undefined} */
function constant(node) {
  node = unwrap(node);
  if (node?.type === "Literal") return Boolean(node.value);
  if (node?.type === "Identifier" && node.name === "undefined") return false;
  if (node?.type === "UnaryExpression" && node.operator === "void") return false;
  if (node?.type === "UnaryExpression" && node.operator === "!") { const inner = constant(node.argument); return inner === undefined ? undefined : !inner; }
  if (node?.type === "TemplateLiteral" && !node.expressions.length) return Boolean(node.quasis[0].value.cooked);
  return undefined;
}

/** @param {any} node */
const calleeName = (node) => node.callee.type === "Identifier" ? node.callee.name : undefined;
/** A cn/clsx/twMerge/twJoin/cva call. @param {any} node */
const isBuilder = (node) => {
  const name = node?.type === "CallExpression" ? calleeName(node) ?? "" : "";
  return joiners.has(name) || mergers.has(name) || name === "cva";
};

/** The initializer of a same-file `const`, found from the scope at `node`. @param {any} context @param {any} node @param {string} name */
function constInit(context, node, name) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (!variable) continue;
    const def = /** @type {any} */ (variable.defs[0]);
    return def?.type === "Variable" && def.parent.kind === "const" && def.node.id.type === "Identifier" ? unwrap(def.node.init) : undefined;
  }
  return undefined;
}

/** @param {any} property */
const keyName = (property) => property.key.type === "Identifier" && !property.computed ? property.key.name : typeof property.key.value === "string" ? property.key.value : undefined;

/** The value of a named property of an object literal, unwrapped. @param {any} object @param {string | undefined} name */
const field = (object, name) => object?.type === "ObjectExpression" && name !== undefined
  ? unwrap(object.properties.find((/** @type {any} */ p) => p.type === "Property" && keyName(p) === name)?.value)
  : undefined;

/** @param {any} member MemberExpression */
const memberName = (member) => !member.computed && member.property.type === "Identifier" ? member.property.name
  : member.property.type === "Literal" ? String(member.property.value) : undefined;

/** The object literal an identifier or member chain names, if it's a same-file const. @param {any} context @param {any} node @param {Set<any>} seen @returns {any} */
function objectOf(context, node, seen) {
  node = unwrap(node);
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  if (node.type === "ObjectExpression") return node;
  if (node.type === "Identifier") return objectOf(context, constInit(context, node, node.name), seen);
  if (node.type === "MemberExpression") return objectOf(context, field(objectOf(context, node.object, seen), memberName(node)), seen);
  return undefined;
}

/** @typedef {{ context: any, resolved: Set<any> }} Reader `resolved` collects the same-file builder calls a root names. */

/**
 * The class lists an expression can produce: [0] is unconditional, each later list adds exactly one
 * conditional choice. @param {Reader} reader @param {any} node @param {Set<any>} [seen] @returns {string[][]}
 */
export function classLists(reader, node, seen = new Set()) {
  node = unwrap(node);
  if (!node || seen.has(node)) return [[]];
  seen = new Set(seen).add(node);
  /** @param {any} next */
  const read = (next) => classLists(reader, next, seen);
  /** Follows a same-file constant, noting a builder call so its own findings are reported there. @param {any} init */
  const follow = (init) => { if (isBuilder(init)) reader.resolved.add(init); return init ? read(init) : [[]]; };
  switch (node.type) {
    case "Literal": return [typeof node.value === "string" ? tokensOf(node.value) : []];
    case "JSXExpressionContainer": return read(node.expression);
    case "TemplateLiteral": {
      // An interpolation glued to text (`grid-cols-${n}`) is part of a token, not a class list.
      const loose = node.expressions.filter((/** @type {any} */ _, /** @type {number} */ i) =>
        /(^|\s)$/.test(node.quasis[i].value.raw) && /^(\s|$)/.test(node.quasis[i + 1].value.raw));
      return concat([[templateTokens(node)], ...loose.map(read)]);
    }
    case "ConditionalExpression": {
      const test = constant(node.test);
      return test === true ? read(node.consequent) : test === false ? read(node.alternate) : choose(read(node.consequent), read(node.alternate));
    }
    case "LogicalExpression": {
      const left = constant(node.left);
      if (node.operator === "&&") return left === false ? [[]] : left === true ? read(node.right) : choose(read(node.right));
      if (node.operator === "||" && left !== undefined) return left ? read(node.left) : read(node.right);
      return choose(read(node.left), read(node.right));
    }
    case "ArrayExpression": return concat(node.elements.map(read));
    case "ObjectExpression": return concat(node.properties.map((/** @type {any} */ property) => {
      const key = property.type === "Property" ? keyName(property) : undefined;
      const on = key === undefined ? false : constant(property.value);
      return on === true ? [tokensOf(/** @type {string} */ (key))] : on === false ? [[]] : [[], tokensOf(/** @type {string} */ (key))];
    }));
    case "CallExpression": {
      const name = calleeName(node) ?? "";
      if (joiners.has(name)) return concat(node.arguments.map(read));
      if (mergers.has(name)) return concat(node.arguments.map(read)).map(mergeClasses);
      if (name === "cva") return cvaLists(read, node);
      // buttonVariants({ … }) for a same-file `const buttonVariants = cva(…)`.
      const init = name ? constInit(reader.context, node, name) : undefined;
      return init?.type === "CallExpression" && calleeName(init) === "cva" ? follow(init) : [[]];
    }
    case "Identifier": return follow(constInit(reader.context, node, node.name));
    case "MemberExpression": return follow(field(objectOf(reader.context, node.object, new Set()), memberName(node)));
    default: return [[]];
  }
}

/** cva(base, options): the base, plus one variant value or one compound class at a time. @param {(node: any) => string[][]} read @param {any} node */
function cvaLists(read, node) {
  const [base, options] = node.arguments.map(unwrap);
  const variants = field(options, "variants");
  const values = variants?.type === "ObjectExpression"
    ? variants.properties.flatMap((/** @type {any} */ group) => {
      const choices = group.type === "Property" ? unwrap(group.value) : undefined;
      return choices?.type === "ObjectExpression" ? choices.properties.filter((/** @type {any} */ p) => p.type === "Property").map((/** @type {any} */ p) => read(p.value)) : [];
    })
    : [];
  const compounds = field(options, "compoundVariants");
  const classes = compounds?.type === "ArrayExpression"
    ? compounds.elements.map(unwrap).filter((/** @type {any} */ e) => e?.type === "ObjectExpression").map((/** @type {any} */ e) => read(field(e, "class") ?? field(e, "className")))
    : [];
  return concat([read(base), choose(...values, ...classes)]);
}

/** @param {any} attribute JSXAttribute */
const isClassAttribute = (attribute) =>
  attribute.type === "JSXAttribute" && attribute.name.type === "JSXIdentifier" && /^(class|className)$|ClassName$/.test(attribute.name.name);

/** @param {any} element JSXOpeningElement */
const elementName = (element) =>
  element.name.type === "JSXIdentifier" ? element.name.name
  : element.name.type === "JSXMemberExpression" ? element.name.property.name
  : undefined;

/**
 * Whether an element is Button, ButtonLink or Badge imported from the UI primitive modules, under any
 * local name. Local and shadowed bindings, and member names (Other.Button), are not.
 * @param {any} context @param {any} opening JSXOpeningElement
 */
function isFlexPrimitive(context, opening) {
  if (opening.name.type !== "JSXIdentifier") return false;
  for (let scope = context.sourceCode.getScope(opening); scope; scope = scope.upper) {
    const variable = scope.set.get(opening.name.name);
    if (!variable) continue;
    const def = /** @type {any} */ (variable.defs[0]);
    if (def?.type !== "ImportBinding" || def.node.type !== "ImportSpecifier") return false;
    const source = String(def.parent.source.value);
    const file = source.startsWith("@/") ? `src/${source.slice(2)}`
      : source.startsWith(".") ? path.relative(context.cwd, path.resolve(path.dirname(context.filename), source)).split(path.sep).join("/")
      : undefined;
    const imported = def.node.imported.type === "Identifier" ? def.node.imported.name : def.node.imported.value;
    return Boolean(file && flexPrimitives.get(file.replace(/\.(tsx?|jsx?)$/, ""))?.has(imported));
  }
  return false;
}

/** An element's className lists, merged after the inline-flex base when it is a UI primitive. @param {Reader} reader @param {any} opening JSXOpeningElement */
function elementLists(reader, opening) {
  const attribute = opening.attributes.find((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === "className");
  const own = attribute?.value ? classLists(reader, attribute.value) : [[]];
  return isFlexPrimitive(reader.context, opening) ? concat([[["inline-flex"]], own]).map(mergeClasses) : own;
}

/** Inside a class attribute or another builder call, so read there. @param {any} context @param {any} node */
const isNested = (context, node) => context.sourceCode.getAncestors(node).some((/** @type {any} */ a) => isClassAttribute(a) || isBuilder(a));
/** A builder call that is read on its own: not inside a class attribute or another builder call. @param {any} context @param {any} node */
const isRoot = (context, node) => isBuilder(node) && !isNested(context, node);

/**
 * Visits every class-bearing root (a class attribute, or a builder call outside one) and reports each
 * finding once: where it is written, or at a same-file builder constant that has it on its own.
 * @param {any} context @param {(lists: string[][]) => string[]} findings keys of what is wrong
 * @param {(node: any, key: string) => void} report
 */
function eachRoot(context, findings, report) {
  /** @param {any} node @param {(reader: Reader) => string[][]} read */
  const check = (node, read) => {
    const reader = { context, resolved: new Set() };
    const found = new Set(findings(read(reader)));
    if (!found.size) return;
    const elsewhere = new Set([...reader.resolved].filter((init) => isRoot(context, init))
      .flatMap((init) => findings(classLists({ context, resolved: new Set() }, init))));
    for (const key of found) if (!elsewhere.has(key)) report(node, key);
  };
  return {
    /** @param {any} node */
    JSXAttribute(node) {
      if (!isClassAttribute(node) || !node.value) return;
      check(node, (reader) => node.name.name === "className" ? elementLists(reader, node.parent) : classLists(reader, node.value));
    },
    /** @param {any} node */
    CallExpression(node) { if (isRoot(context, node)) check(node, (reader) => classLists(reader, node)); },
  };
}

/** @param {string} message @returns {any} */
const meta = (message) => ({ type: "problem", schema: [], messages: { violation: message } });

// ---- Blocking rules ----

/** @type {import("eslint").Rule.RuleModule} */
const noTruncateOnFlex = {
  meta: meta("`truncate` on a flex or grid box never shows an ellipsis: the text sits in an anonymous flex item. Put `truncate` on an inner text span with `min-w-0` (<span className=\"min-w-0 truncate\">)."),
  create(context) {
    return eachRoot(context, (lists) => lists.some(truncatesOnFlex) ? ["truncate"] : [], (node) => context.report({ node, messageId: "violation" }));
  },
};

/** @param {string} token */
const bareTracks = (token) => { const template = columnTemplate(token); return template ? bareFrTracks(template) : []; };

/** @type {import("eslint").Rule.RuleModule} */
const noBareFrTrack = {
  meta: meta("`{{token}}` has {{tracks}}. A bare `fr` track can't shrink below its content's min-content width, so a long word or wide child widens the grid. Use `minmax(0,1fr)`: `{{fixed}}`."),
  create(context) {
    return eachRoot(context, (lists) => lists.flat().filter((token) => bareTracks(token).length), (node, token) => {
      const template = /** @type {string} */ (columnTemplate(token));
      const at = token.lastIndexOf(template);
      const named = [...new Set(bareTracks(token))].map((track) => `\`${track}\``);
      const fixed = token.slice(0, at) + minmaxTemplate(template) + token.slice(at + template.length);
      context.report({ node, messageId: "violation", data: { token, tracks: named.length > 1 ? `bare ${named.join(", ")} tracks` : `a bare ${named[0]} track`, fixed } });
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

/** @param {any} context @param {any} opening */
const listsOf = (context, opening) => elementLists({ context, resolved: new Set() }, opening);
/** @param {string[]} list */
const parsedIn = (list) => list.map(parseToken);
/** A `pointer-coarse:` height or size of 44px or more. @param {Token} t */
const touchHeight = (t) => t.variants.includes("pointer-coarse") && /^(min-h|h|size)-(1[1-9]|[2-9]\d|\[.+\])$/.test(t.utility);

/** @param {any} context @param {any} element JSXElement */
function growsOnTouch(context, element) {
  const name = elementName(element.openingElement) ?? "";
  const lists = listsOf(context, element.openingElement);
  const reset = lists.every((list) => parsedIn(list).some((t) => t.variants.includes("pointer-coarse") && /^(min-h|h)-(0|auto)$/.test(t.utility)));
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
    return eachRoot(context, (lists) => lists.flat().filter((token) => {
      const { variants, utility } = parseToken(token);
      return utility === "contents" && variants.length > 0;
    }), (node, token) => context.report({ node, messageId: "violation", data: { token } }));
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noBreakAll = {
  meta: meta("`break-all` splits words anywhere, even words that would fit on the next line. Use `[overflow-wrap:anywhere]` for text; keep `break-all` for codes, URLs and IDs."),
  create(context) {
    return eachRoot(context, (lists) => lists.flat().filter((token) => parseToken(token).utility === "break-all"), (node) => context.report({ node, messageId: "violation" }));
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
