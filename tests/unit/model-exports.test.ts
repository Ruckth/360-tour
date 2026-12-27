import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/*
 * A domain's model.ts is what the other domains may use, so every name in it has a user outside the domain.
 * Bookings, services and messaging are not held to it yet.
 */
const WAITING = ["bookings", "services", "messaging"];
// Two of the access builders every domain's endpoint files choose from: no endpoint needs them yet.
const BUILDERS = ["authenticatedAction", "staffAction"];
const root = path.resolve(__dirname, "../..");
const sources = readdirSync(path.join(root, "convex"), { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/(^|\/)(_generated|testing)\/|\.test\.ts$|\.test-support\.ts$|\.d\.ts$/.test(file))
  .map((file) => `convex/${file}`);
const parse = (file: string) => ts.createSourceFile(file, readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, true);

/** The names each model exports, and which of them a file outside its domain takes (`*` for all of them). */
function inspect() {
  const models = new Map(sources.filter((file) => /^convex\/[^/]+\/model\.ts$/.test(file)).map((file) => [file.slice(0, -3), new Set<string>()]));
  const used = new Map([...models.keys()].map((model) => [model, new Set<string>()]));
  // Declared in model.ts itself, not passed on from a private file.
  const declared = new Map([...models.keys()].map((model) => [model, new Set(parse(`${model}.ts`).statements.flatMap((node) =>
    ts.isVariableStatement(node) ? node.declarationList.declarations.map((declaration) => declaration.name.getText())
      : (ts.isFunctionDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name ? [node.name.text] : []))]));
  for (const file of sources) {
    const source = parse(file);
    const exported = models.get(file.slice(0, -3));
    const visit = (node: ts.Node) => {
      // `export *` hides its names from this test, so it counts as a name nobody uses.
      if (exported && ts.isExportDeclaration(node) && !(node.exportClause && ts.isNamedExports(node.exportClause))) exported.add(node.getText());
      if (exported && ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) node.exportClause.elements.forEach((element) => exported.add(element.name.text));
      if (exported && node.parent === source && ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
        if (ts.isVariableStatement(node)) node.declarationList.declarations.forEach((declaration) => exported.add(declaration.name.getText()));
        else exported.add((node as ts.FunctionDeclaration).name!.text);
      }
      // import { a } from, export { a } from, import * as m from, import('…/model').a and await import().
      const from = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier ? node.moduleSpecifier
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
          : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
      if (from && ts.isStringLiteral(from) && from.text.startsWith(".")) {
        const model = path.posix.join(path.posix.dirname(file), from.text).replace(/\.(ts|js)$/, "");
        const domain = model.split("/")[1];
        // What model.ts itself declares has its home there, so a file of its own domain may be the user.
        if (used.has(model) && (file.split("/")[1] !== domain || ts.isImportDeclaration(node))) {
          const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : ts.isExportDeclaration(node) ? node.exportClause : undefined;
          const own = file.split("/")[1] === domain;
          if (names && (ts.isNamedImports(names) || ts.isNamedExports(names))) names.elements.map((element) => (element.propertyName ?? element.name).text)
            .filter((name) => !own || declared.get(model)!.has(name)).forEach((name) => used.get(model)!.add(name));
          else if (ts.isImportTypeNode(node) && node.qualifier && ts.isIdentifier(node.qualifier)) used.get(model)!.add(node.qualifier.text);
          else used.get(model)!.add("*");
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...models].filter(([model]) => !WAITING.includes(model.split("/")[1]))
    .map(([model, exported]) => ({ model, unused: used.get(model)!.has("*") ? [] : [...exported].filter((name) => !used.get(model)!.has(name) && !BUILDERS.includes(name)).sort() }));
}

it("every model export has a user in another domain", () => {
  const found = inspect();
  expect(found.length).toBeGreaterThan(5);
  expect(found.filter(({ unused }) => unused.length)).toEqual([]);
  // Reads every backend file, 3 to 4 seconds alone: on a busy machine that passes the usual limit.
}, 30_000);
