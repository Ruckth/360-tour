// Layout lint rules (output/layout-overflow plan, L2). They read Tailwind class strings statically:
// className literals, the whole tokens in the static parts of template literals, cn()/clsx()/cva()
// arguments, object keys and same-file constants. Anything they can't read adds nothing, so a rule
// reports only what the strings prove. Mutually exclusive branches (a ? "x" : "y", cva variants) stay
// separate, and a token counts only at the widths and pointers where its variants apply.
//
// Blocking (eslint.config.mjs): no-truncate-on-flex and no-bare-fr-track. Old hits are listed in
// eslint-suppressions.json under a per-file count limit (scripts/layout-suppressions-limit.mjs).
// Report-only (`bun run lint:layout-report`): the other five, until L10 makes them accurate enough to block.

/** Calls whose string arguments are class lists, merged in argument order. */
const builders = new Set(["cn", "clsx", "cx", "classNames", "twMerge", "twJoin"]);
/** UI primitives whose root merges the caller's className after a flex base (src/components/ui). */
const flexRoots = new Map([["Button", "inline-flex"], ["ButtonLink", "inline-flex"], ["Badge", "inline-flex"]]);
/** UI primitives that grow to a 44px touch target (`pointer-coarse:min-h-11`) unless told otherwise. */
const touchControls = new Set(["Button", "ButtonLink", "Input", "SelectTrigger", "ToggleGroupItem"]);
const breakpoints = ["sm", "md", "lg", "xl", "2xl"];
/** More combinations than this and only the tokens common to all of them are kept. */
const limit = 64;

/**
 * Splits a class token into its variants and utility. Colons inside [] or () belong to an arbitrary
 * value, so `max-md:[&>a]:grid-cols-[1fr_auto]` gives variants ["max-md", "[&>a]"].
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
  return { variants, utility: token.slice(start).replace(/^!|!$/g, "") };
}

// Widths: 0 is below sm, 1–5 are sm…2xl and up. Each paired with a fine and a coarse pointer.
const contexts = [0, 1, 2, 3, 4, 5].flatMap((width) => [{ width, coarse: false }, { width, coarse: true }]);

/**
 * Whether a token's variants apply in a context: false when they don't, null when they name a state,
 * child selector or condition these rules don't model (the token is ignored), otherwise its cascade
 * rank: the min-width breakpoint (0 for none), or undefined when its order against others is unknown.
 * @param {string[]} variants @param {{ width: number, coarse: boolean }} context
 * @returns {number | undefined | false | null}
 */
function rankIn(variants, context) {
  /** @type {number | undefined} */
  let rank = 0;
  for (const variant of variants) {
    const min = breakpoints.indexOf(variant);
    const max = variant.startsWith("max-") ? breakpoints.indexOf(variant.slice(4)) : -1;
    if (min >= 0) {
      if (context.width <= min) return false;
      if (rank !== undefined) rank = Math.max(rank, min + 1);
    } else if (max >= 0) {
      if (context.width > max) return false;
      rank = undefined;
    } else if (variant === "pointer-coarse" || variant === "pointer-fine") {
      if (context.coarse !== (variant === "pointer-coarse")) return false;
      rank = undefined;
    } else return null;
  }
  return rank;
}

/**
 * The value a property takes in a context, or undefined when the strings don't settle it (two
 * different values at the same or an unknown cascade rank).
 * @param {(utility: string) => string | undefined} property @param {string} fallback
 * @param {{ variants: string[], utility: string }[]} tokens @param {{ width: number, coarse: boolean }} context
 */
function valueIn(property, fallback, tokens, context) {
  const active = [];
  for (const token of tokens) {
    const value = property(token.utility);
    if (value === undefined) continue;
    const rank = rankIn(token.variants, context);
    if (rank === false || rank === null) continue;
    active.push({ value, rank });
  }
  if (!active.length) return fallback;
  if (new Set(active.map((item) => item.value)).size === 1) return active[0].value;
  if (active.some((item) => item.rank === undefined)) return undefined;
  const top = Math.max(...active.map((item) => /** @type {number} */ (item.rank)));
  const winners = new Set(active.filter((item) => item.rank === top).map((item) => item.value));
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
const wrapping = (u) => /^flex-wrap(-reverse)?$/.test(u) ? "wrap" : u === "flex-nowrap" ? "nowrap" : undefined;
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

/** `truncate` (or text-ellipsis + overflow + nowrap) co-active with a flex or grid display. @param {string[]} list */
export function truncatesOnFlex(list) {
  const tokens = list.map(parseToken);
  return contexts.some((context) =>
    valueIn(display, "other", tokens, context) === "flex" &&
    valueIn(textOverflow, "clip", tokens, context) === "ellipsis" &&
    valueIn(whiteSpace, "wrap", tokens, context) === "nowrap" &&
    valueIn(overflowX, "visible", tokens, context) === "clips");
}

/**
 * Splits at separators outside (), [] and {}. @param {string} text @param {RegExp} separator
 */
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

/**
 * Whole tokens in the static parts of a template literal. A token touching `${…}` is only part of a
 * class, so it is skipped. @param {any} node TemplateLiteral
 */
function templateTokens(node) {
  return node.quasis.flatMap((/** @type {any} */ quasi, /** @type {number} */ index) => {
    const text = quasi.value.cooked ?? quasi.value.raw;
    const tokens = tokensOf(text);
    if (index > 0 && /^\S/.test(text)) tokens.shift();
    if (index < node.quasis.length - 1 && /\S$/.test(text)) tokens.pop();
    return tokens;
  });
}

/** @param {string[][]} alternatives */
const common = (alternatives) => alternatives.length ? alternatives.reduce((shared, list) => shared.filter((token) => list.includes(token))) : [];
/** @param {string[][]} alternatives */
const unique = (alternatives) => [...new Map(alternatives.map((list) => [list.join(" "), list])).values()];

/** Every list the parts can produce together, one alternative from each part. @param {string[][][]} parts */
function product(parts) {
  const size = parts.reduce((total, alternatives) => total * alternatives.length, 1);
  const choices = size > limit ? parts.map((alternatives) => [common(alternatives)]) : parts;
  return unique(choices.reduce((lists, alternatives) => lists.flatMap((list) => alternatives.map((more) => [...list, ...more])), /** @type {string[][]} */ ([[]])));
}

/** Either side's lists. @param {...string[][]} sides */
function either(...sides) {
  const all = unique(sides.flat());
  return all.length > limit ? [common(all)] : all;
}

/** @param {any} node */
const unwrap = (node) => {
  while (node && (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSNonNullExpression")) node = node.expression;
  return node;
};

/** @param {any} node */
const calleeName = (node) => node.callee.type === "Identifier" ? node.callee.name : undefined;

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

/** The object literal an identifier or member chain names, if it's a same-file const. @param {any} context @param {any} node @param {Set<any>} seen @returns {any} */
function objectOf(context, node, seen) {
  node = unwrap(node);
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  if (node.type === "ObjectExpression") return node;
  if (node.type === "Identifier") return objectOf(context, constInit(context, node, node.name), seen);
  if (node.type === "MemberExpression") {
    const value = propertyValue(objectOf(context, node.object, seen), node);
    return value && objectOf(context, value, seen);
  }
  return undefined;
}

/** @param {any} property */
const keyName = (property) => property.key.type === "Identifier" && !property.computed ? property.key.name : typeof property.key.value === "string" ? property.key.value : undefined;

/** The value of `object.name` in an object literal. @param {any} object @param {any} member MemberExpression */
function propertyValue(object, member) {
  if (!object) return undefined;
  const name = !member.computed && member.property.type === "Identifier" ? member.property.name
    : member.property.type === "Literal" ? String(member.property.value) : undefined;
  if (name === undefined) return undefined;
  return object.properties.find((/** @type {any} */ property) => property.type === "Property" && keyName(property) === name)?.value;
}

/**
 * The class lists an expression can produce. Branches stay apart; an unreadable part adds nothing.
 * @param {any} context @param {any} node @param {Set<any>} [seen]
 * @returns {string[][]}
 */
export function classLists(context, node, seen = new Set()) {
  node = unwrap(node);
  if (!node || seen.has(node)) return [[]];
  seen = new Set(seen).add(node);
  switch (node.type) {
    case "Literal": return [typeof node.value === "string" ? tokensOf(node.value) : []];
    case "JSXExpressionContainer": return classLists(context, node.expression, seen);
    case "TemplateLiteral": {
      // An interpolation glued to text (`grid-cols-${n}`) is part of a token, not a class list.
      const loose = node.expressions.filter((/** @type {any} */ _, /** @type {number} */ i) =>
        /(^|\s)$/.test(node.quasis[i].value.raw) && /^(\s|$)/.test(node.quasis[i + 1].value.raw));
      return product([[templateTokens(node)], ...loose.map((/** @type {any} */ e) => classLists(context, e, seen))]);
    }
    case "ConditionalExpression": return either(classLists(context, node.consequent, seen), classLists(context, node.alternate, seen));
    case "LogicalExpression":
      return node.operator === "&&" ? either([[]], classLists(context, node.right, seen))
        : either(classLists(context, node.left, seen), classLists(context, node.right, seen));
    case "ArrayExpression": return product(node.elements.map((/** @type {any} */ e) => classLists(context, e, seen)));
    case "ObjectExpression": return product(node.properties.map((/** @type {any} */ property) => {
      const key = property.type === "Property" ? keyName(property) : undefined;
      if (key === undefined) return [[]];
      const value = unwrap(property.value);
      if (value.type === "Literal" && value.value === true) return [tokensOf(key)];
      if (value.type === "Literal" && !value.value) return [[]];
      return [[], tokensOf(key)];
    }));
    case "CallExpression": {
      const name = calleeName(node);
      if (name && builders.has(name)) return product(node.arguments.map((/** @type {any} */ a) => classLists(context, a, seen)));
      if (name === "cva") return cvaLists(context, node, seen);
      return [[]];
    }
    case "Identifier": {
      const init = constInit(context, node, node.name);
      // A builder call is checked where it's written; following it here would report it twice.
      return init && !(init.type === "CallExpression" && (builders.has(calleeName(init) ?? "") || calleeName(init) === "cva"))
        ? classLists(context, init, seen) : [[]];
    }
    case "MemberExpression": {
      const value = propertyValue(objectOf(context, node.object, new Set()), node);
      return value ? classLists(context, value, seen) : [[]];
    }
    default: return [[]];
  }
}

/** cva(base, { variants }): the base with at most one value from each variant group. @param {any} context @param {any} node @param {Set<any>} seen */
function cvaLists(context, node, seen) {
  const [base, config] = node.arguments;
  const variants = unwrap(config)?.type === "ObjectExpression" ? propertyValue(config, { computed: false, property: { type: "Identifier", name: "variants" } }) : undefined;
  const groups = unwrap(variants)?.type === "ObjectExpression"
    ? unwrap(variants).properties.filter((/** @type {any} */ p) => p.type === "Property" && unwrap(p.value).type === "ObjectExpression")
      .map((/** @type {any} */ p) => either([[]], ...unwrap(p.value).properties.filter((/** @type {any} */ v) => v.type === "Property").map((/** @type {any} */ v) => classLists(context, v.value, seen))))
    : [];
  return product([base ? classLists(context, base, seen) : [[]], ...groups]);
}

/** @param {any} attribute JSXAttribute */
const isClassAttribute = (attribute) =>
  attribute.type === "JSXAttribute" && attribute.name.type === "JSXIdentifier" && /^(class|className)$|ClassName$/.test(attribute.name.name);

/** @param {any} element JSXOpeningElement */
const elementName = (element) =>
  element.name.type === "JSXIdentifier" ? element.name.name
  : element.name.type === "JSXMemberExpression" ? element.name.property.name
  : undefined;

/** The class lists of an element's className, with a known primitive's flex base first. @param {any} context @param {any} element JSXOpeningElement */
function elementLists(context, element) {
  const attribute = element.attributes.find((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === "className");
  const own = attribute?.value ? classLists(context, attribute.value) : [[]];
  const root = flexRoots.get(elementName(element) ?? "");
  return root ? product([[[root]], own]) : own;
}

/** Inside a className attribute or another builder call, so already checked there. @param {any} context @param {any} node */
const isNested = (context, node) => context.sourceCode.getAncestors(node).some((/** @type {any} */ a) =>
  isClassAttribute(a) || (a.type === "CallExpression" && (builders.has(calleeName(a) ?? "") || calleeName(a) === "cva")));

/**
 * Calls `check` with every whole class token of a string literal or template part, and the node.
 * Import paths, type literals and directives are not class strings.
 * @param {(token: string, node: any) => void} check
 */
function eachToken(check) {
  return {
    /** @param {any} node */
    Literal(node) {
      if (typeof node.value !== "string" || node.directive) return;
      const parent = node.parent;
      if (parent.type === "TSLiteralType" || parent.type === "ImportDeclaration" || parent.type === "ExportNamedDeclaration" ||
        parent.type === "ExportAllDeclaration" || parent.type === "ImportExpression" || parent.type === "TSExternalModuleReference") return;
      for (const token of tokensOf(node.value)) check(token, node);
    },
    /** @param {any} node */
    TemplateLiteral(node) {
      if (node.parent.type === "TaggedTemplateExpression") return;
      for (const token of templateTokens(node)) check(token, node);
    },
  };
}

/** @param {string} message @param {Record<string, any>} [extra] @returns {any} */
const meta = (message, extra = {}) => ({ type: "problem", schema: [], messages: { violation: message }, ...extra });

// ---- Blocking rules ----

/** @type {import("eslint").Rule.RuleModule} */
const noTruncateOnFlex = {
  meta: meta("`truncate` on a flex or grid box never shows an ellipsis: the text sits in an anonymous flex item. Put `truncate` on an inner text span with `min-w-0` (<span className=\"min-w-0 truncate\">)."),
  create(context) {
    /** @param {any} node @param {string[][]} lists */
    const check = (node, lists) => { if (lists.some(truncatesOnFlex)) context.report({ node, messageId: "violation" }); };
    return {
      /** @param {any} node */
      JSXAttribute(node) {
        if (!isClassAttribute(node) || !node.value) return;
        check(node, node.name.name === "className" ? elementLists(context, node.parent) : classLists(context, node.value));
      },
      /** @param {any} node */
      CallExpression(node) {
        const name = calleeName(node);
        if ((name && builders.has(name)) || name === "cva") { if (!isNested(context, node)) check(node, classLists(context, node)); }
      },
    };
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noBareFrTrack = {
  meta: meta("`{{token}}` has {{tracks}}. A bare `fr` track can't shrink below its content's min-content width, so a long word or wide child widens the grid. Use `minmax(0,1fr)`: `{{fixed}}`."),
  create(context) {
    return eachToken((token, node) => {
      const template = columnTemplate(token);
      const tracks = template ? bareFrTracks(template) : [];
      if (!template || !tracks.length) return;
      const at = token.lastIndexOf(template);
      const named = [...new Set(tracks)].map((track) => `\`${track}\``);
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

/** @param {string[]} list */
const parsedIn = (list) => list.map(parseToken);
/** A `pointer-coarse:` height or size of 44px or more. @param {{ variants: string[], utility: string }} t */
const touchHeight = (t) => t.variants.includes("pointer-coarse") && /^(min-h|h|size)-(1[1-9]|[2-9]\d|\[.+\])$/.test(t.utility);

/** @param {any} context @param {any} element JSXElement */
function growsOnTouch(context, element) {
  const name = elementName(element.openingElement) ?? "";
  const lists = elementLists(context, element.openingElement);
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
        const lists = elementLists(context, node.openingElement);
        for (const list of lists) {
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
    return eachToken((token, node) => {
      const { variants, utility } = parseToken(token);
      if (utility === "contents" && variants.length) context.report({ node, messageId: "violation", data: { token } });
    });
  },
};

/** @type {import("eslint").Rule.RuleModule} */
const noBreakAll = {
  meta: meta("`break-all` splits words anywhere, even words that would fit on the next line. Use `[overflow-wrap:anywhere]` for text; keep `break-all` for codes, URLs and IDs."),
  create(context) {
    return eachToken((token, node) => { if (parseToken(token).utility === "break-all") context.report({ node, messageId: "violation" }); });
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
        const offset = elementLists(context, node.openingElement).flat().find((token) => {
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
        const lists = elementLists(context, node.openingElement);
        const nowrapRow = lists.some((list) => {
          const tokens = parsedIn(list);
          return valueIn(display, "other", tokens, contexts[0]) === "flex" && !list.some((t) => /^(inline-)?grid$/.test(parseToken(t).utility)) &&
            valueIn(direction, "row", tokens, contexts[0]) === "row" && !tokens.some((t) => wrapping(t.utility) === "wrap");
        });
        if (!nowrapRow) return;
        const count = childElements(node, 1).filter(isControl).length;
        if (count >= 3) context.report({ node: node.openingElement, messageId: "violation", data: { count: String(count) } });
      },
    };
  },
};

/** Rules that fail lint (eslint.config.mjs). */
export const blockingRules = ["no-truncate-on-flex", "no-bare-fr-track"];
/** Rules that only count, in `bun run lint:layout-report`, until L10 promotes them. */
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
