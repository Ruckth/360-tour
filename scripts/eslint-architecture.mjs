import { relative } from 'node:path';
import ts from 'typescript';
import { inspectArchitecture, isSkippedSource } from './lib/architecture.mjs';
import { inspectConvexAccess } from './lib/convex-access.mjs';

/** @param {any} node */
const isStaticString = node => node?.type === 'Literal' && typeof node.value === 'string'
  || node?.type === 'TemplateLiteral' && node.expressions.length === 0;
/** Static key of a property or member access, if any. @param {any} key @param {boolean} computed */
const keyName = (key, computed) => !computed && key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : undefined;
/** @param {any} node */
const isStaticHtml = node => isStaticString(node) || node?.type === 'ObjectExpression' && node.properties.length === 1
  && node.properties[0].type === 'Property' && keyName(node.properties[0].key, node.properties[0].computed) === '__html'
  && isStaticString(node.properties[0].value);

/** Intl.DateTimeFormat options: any of them on toLocaleString means a date is being formatted. */
const DATE_OPTION_KEYS = new Set(['dateStyle', 'timeStyle', 'timeZone', 'timeZoneName', 'calendar', 'era', 'weekday', 'year', 'month', 'day', 'dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits', 'hour12', 'hourCycle']);

/** `invariant-only` plus a reason, e.g. `// invariant-only: Stripe webhook reconciliation`. @param {any} comment */
const isInvariantMarker = comment => /^\s*invariant-only\b\s*[:—–-]+\s*\S/.test(comment.value);

// One source-aware rule supplements no-restricted-imports for relative paths,
// namespace/reexports, dynamic imports and ownership of registration/ctx code.
const plugin = {
  rules: {
    /** @type {import('eslint').Rule.RuleModule} */
    ownership: {
      meta: { type: 'problem', schema: [] },
      create(context) {
        return {
          Program() {
            const path = relative(context.cwd, context.filename).replaceAll('\\', '/');
            if (isSkippedSource(path)) return;
            const source = context.sourceCode.text;
            // One TypeScript parse shared by both inspections.
            const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
            for (const issue of inspectArchitecture(path, source, parsed)) context.report({ loc: { line: issue.line, column: 0 }, message: issue.message });
            if (path.startsWith('convex/')) for (const message of inspectConvexAccess(path, source, parsed).violations) context.report({ loc: { line: Number(/:(\d+) /.exec(message)?.[1] ?? 1), column: 0 }, message });
          },
        };
      },
    },
    // `error instanceof Error ? error.message : …` puts "[CONVEX M(…)] Server Error" on a screen.
    /** @type {import('eslint').Rule.RuleModule} */
    'raw-error-text': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        /** @param {any} node */
        const check = node => {
          if (node.type === 'LogicalExpression' && node.parent.test === node) return;
          const guard = node.type === 'LogicalExpression' ? node.left : node.test, shown = node.type === 'LogicalExpression' ? node.right : node.consequent;
          const text = context.sourceCode.getText(guard);
          // Checked against the sentences this app throws itself.
          if (/\.test\(/.test(text)) return;
          for (let value = shown; value; value = value.type === 'CallExpression' && value.callee.type === 'MemberExpression' && ['trim', 'replace', 'slice'].includes(keyName(value.callee.property, false) ?? '') ? value.callee.object : value.type === 'ConditionalExpression' ? value.consequent : undefined) {
            if (value.type === 'MemberExpression' && keyName(value.property, value.computed) === 'message' && value.object.type === 'Identifier' && new RegExp(`\\b${value.object.name} instanceof Error\\b`).test(text))
              context.report({ node: value, message: 'This shows a computer\'s own words. Use errorText(error, "What went wrong. The next step.") from @/shared/format/errors.' });
          }
        };
        return { ConditionalExpression: check, LogicalExpression: check };
      },
    },
    // Raw HTML from a non-literal value is an XSS sink. A reviewed sink carries
    // `nosemgrep: raw-html-sink -- <why it is safe>` on its line or the line above (Semgrep honours it too).
    /** @type {import('eslint').Rule.RuleModule} */
    'raw-html-sink': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const comments = context.sourceCode.getAllComments().filter(c => /raw-html-sink -- \S/.test(c.value));
        /** @param {any} node @param {any} [at] */
        const report = (node, at = node) => {
          const line = at.loc.start.line;
          if (comments.some(c => c.loc?.start.line === line || c.loc?.end.line === line - 1)) return;
          context.report({ node, message: 'Raw HTML from a non-literal value is an XSS sink. Render text through React, or build the HTML from escaped parts and mark the line `nosemgrep: raw-html-sink -- <why it is safe>`.' });
        };
        return {
          /** @param {any} node */
          JSXAttribute(node) {
            if (node.name.name === 'dangerouslySetInnerHTML' && !isStaticHtml(node.value?.expression)) report(node, node.parent);
          },
          /** @param {any} node */
          Property(node) {
            if (keyName(node.key, node.computed) === 'dangerouslySetInnerHTML' && !isStaticHtml(node.value)) report(node);
          },
          /** @param {any} node */
          AssignmentExpression(node) {
            const left = node.left;
            if (left.type === 'MemberExpression' && ['innerHTML', 'outerHTML'].includes(keyName(left.property, left.computed) ?? '') && !isStaticString(node.right)) report(node);
          },
          /** @param {any} node */
          CallExpression(node) {
            const callee = node.callee;
            if (callee.type !== 'MemberExpression') return;
            const method = keyName(callee.property, callee.computed);
            if (method === 'insertAdjacentHTML' && !isStaticString(node.arguments[1])) report(node);
            if ((method === 'write' || method === 'writeln') && callee.object.type === 'Identifier' && callee.object.name === 'document' && !node.arguments.every(isStaticString)) report(node);
          },
        };
      },
    },
    // Production redacts a plain Error to "Server Error"; a ConvexError keeps its message. A file whose header
    // carries `// invariant-only: <reason>` is exempt, as is a throw marked on its first or last line, or by a
    // comment on its own line directly above.
    /** @type {import('eslint').Rule.RuleModule} */
    'no-plain-convex-error': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const { sourceCode } = context;
        const markers = sourceCode.getAllComments().filter(isInvariantMarker);
        const headerEnd = sourceCode.ast.body[0]?.range?.[0] ?? Infinity;
        if (markers.some(c => (c.range?.[1] ?? Infinity) <= headerEnd)) return {};
        const onLine = new Set(markers.flatMap(c => c.loc ? [c.loc.start.line, c.loc.end.line] : []));
        const above = new Set(markers.filter(c => sourceCode.getTokenBefore(c)?.loc.end.line !== c.loc?.start.line).map(c => c.loc?.end.line));
        return {
          /** @param {any} node */
          ThrowStatement(node) {
            const thrown = node.argument;
            if (!['NewExpression', 'CallExpression'].includes(thrown?.type) || thrown.callee.type !== 'Identifier' || thrown.callee.name !== 'Error') return;
            const { start, end } = node.loc;
            if (onLine.has(start.line) || onLine.has(end.line) || above.has(start.line - 1)) return;
            context.report({ node, message: 'Production shows a plain Error as "Server Error". Use refuse(code, message) or ConvexError for user-facing errors, or annotate genuine internal invariants with // invariant-only — <reason>.' });
          },
        };
      },
    },
    // Currency formatting lives in src/shared/format/ so symbol, decimal, locale and rounding rules stay uniform.
    /** @type {import('eslint').Rule.RuleModule} */
    'no-currency-intl': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        /** @param {any} node */
        const check = (node) => {
          const callee = node.callee;
          if (callee?.type !== 'MemberExpression') return;
          if (callee.object?.type !== 'Identifier' || callee.object.name !== 'Intl') return;
          if (keyName(callee.property, callee.computed) !== 'NumberFormat') return;
          const opts = node.arguments?.[1];
          if (opts?.type !== 'ObjectExpression') return;
          const hasCurrencyStyle = opts.properties.some(
            (/** @type {any} */ prop) =>
              prop.type === 'Property'
              && keyName(prop.key, prop.computed) === 'style'
              && isStaticString(prop.value)
              && (prop.value.type === 'Literal' ? prop.value.value : prop.value.quasis[0]?.value?.cooked) === 'currency',
          );
          if (hasCurrencyStyle) {
            context.report({ node, message: 'Use formatMoney from @/shared/format instead of Intl.NumberFormat with style: "currency".' });
          }
        };
        return { NewExpression: check, CallExpression: check };
      },
    },
    // Date and time formatting lives in src/shared/format/dates.ts so locale, calendar and time zone stay uniform.
    /** @type {import('eslint').Rule.RuleModule} */
    'no-date-intl': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const message = 'Format dates and times with a helper in @/shared/format/dates (formatDate, staffDate, ...), not ad-hoc Intl or toLocale*String.';
        /** @param {any} node */
        const check = (node) => {
          const callee = node.callee;
          if (callee?.type !== 'MemberExpression') return;
          const name = keyName(callee.property, callee.computed);
          if (callee.object?.type === 'Identifier' && callee.object.name === 'Intl' && name === 'DateTimeFormat') {
            context.report({ node, message });
            return;
          }
          if (node.type !== 'CallExpression') return;
          if (name === 'toLocaleDateString' || name === 'toLocaleTimeString') {
            context.report({ node, message });
            return;
          }
          // Number#toLocaleString stays allowed: flag a Date receiver or date/time options only.
          if (name !== 'toLocaleString') return;
          const onDate = callee.object?.type === 'NewExpression' && callee.object.callee?.type === 'Identifier' && callee.object.callee.name === 'Date';
          const opts = node.arguments?.[1];
          const dateOptions = opts?.type === 'ObjectExpression' && opts.properties.some(
            (/** @type {any} */ prop) => prop.type === 'Property' && DATE_OPTION_KEYS.has(keyName(prop.key, prop.computed) ?? ''),
          );
          if (onDate || dateOptions) context.report({ node, message });
        };
        return { NewExpression: check, CallExpression: check };
      },
    },
  },
};

export default plugin;
