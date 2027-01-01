import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A scanner that stops in the middle of a code leaves digits in a quantity box unless the window or page it is in
// checks for it. This reads the JSX of every Stock component, so no one keeps a list: a number box counts as checked
// when the window around it, or else whatever renders its component, holds `<SheetScanCheck>` or a scan target's marker.
const folder = path.join(__dirname, "../../src/components/stock");

const BOX_TAGS = new Set(["NumberField", "PackQuantityField", "StockLineEditor"]);
/** Elements that open a window of their own. A scan goes to the top window, so a check outside it doesn't count. */
const WINDOWS = new Set(["EditorSheet", "DialogContent", "SheetContent", "AlertDialogContent", "PopoverContent", "DrawerContent"]);
/** Number boxes that hold no stock quantity, and sit in a window that takes no scan. */
const NOT_A_QUANTITY: Record<string, string> = {
  "BranchStockAccessSheet.tsx PurchasingPolicyFields": "a money limit and a percentage",
  "StockSettingsSheet.tsx StockSettingsSheet": "the count rule",
  "ValuationNeedsCost.tsx EnterCostSheet": "a cost",
};

/** Where an element sits: the component that writes it, and the window inside that component, if there is one. */
type Place = { component: string; window: ts.Node | null };

function unchecked(sources: Record<string, string>) {
  const boxes: (Place & { at: string; key: string })[] = [];
  const checks: Place[] = [];
  const usages = new Map<string, Place[]>();

  for (const [file, text] of Object.entries(sources)) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node, component: string, window: ts.Node | null) => {
      let inside = window;
      if (ts.isSourceFile(node.parent) && ts.isFunctionDeclaration(node)) component = node.name?.text ?? "";
      if (ts.isVariableDeclaration(node) && ts.isSourceFile(node.parent.parent.parent)) component = node.name.getText(source);
      if (ts.isJsxExpression(node) && node.expression && /(\.marker|Marker)$/.test(node.expression.getText(source))) checks.push({ component, window });
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        // A drawing of a box: nobody, and no scanner, can type in it.
        if (opening.attributes.properties.some((one) => ts.isJsxAttribute(one) && one.name.getText(source) === "inert" && !one.initializer)) return;
        const tag = opening.tagName.getText(source);
        if (tag === "SheetScanCheck") checks.push({ component, window });
        if (/^[A-Z]\w*$/.test(tag)) usages.set(tag, [...usages.get(tag) ?? [], { component, window }]);
        if (BOX_TAGS.has(tag) || /\btype=\{?["']number["']|\binputMode=\{?["'](numeric|decimal)["']/.test(opening.attributes.getText(source))) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          boxes.push({ component, window, at: `${file}:${line} <${tag}> in ${component}`, key: `${file} ${component}` });
        }
        if (WINDOWS.has(tag)) inside = node;
      }
      ts.forEachChild(node, (child) => visit(child, component, inside));
    };
    ts.forEachChild(source, (child) => visit(child, "", null));
  }

  const checked = ({ component, window }: Place, seen: Set<string>): boolean => {
    if (checks.some((check) => check.component === component && check.window === window)) return true;
    // Its own window and no check in it.
    if (window) return false;
    if (seen.has(component)) return false;
    const renderedAt = usages.get(component) ?? [];
    return renderedAt.length > 0 && renderedAt.every((place) => checked(place, new Set([...seen, component])));
  };
  const failing = boxes.filter((box) => !checked(box, new Set()));
  return {
    boxes: boxes.length,
    failing: failing.filter((box) => !(box.key in NOT_A_QUANTITY)).map((box) => box.at),
    excused: [...new Set(failing.map((box) => box.key).filter((key) => key in NOT_A_QUANTITY))],
  };
}

const stock = Object.fromEntries(readdirSync(folder, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => [file, readFileSync(path.join(folder, file), "utf8")]));

describe("every Stock quantity box", () => {
  const result = unchecked(stock);

  it("is in a window or page that checks for a stopped scan", () => {
    expect(result.boxes).toBeGreaterThan(40);
    expect(result.failing).toEqual([]);
  });

  it("is excused only by an entry that is still needed", () => {
    expect(result.excused.sort()).toEqual(Object.keys(NOT_A_QUANTITY).sort());
  });

  it("is reported when its window has no check, wherever the check is instead", () => {
    const report = (text: string) => unchecked({ "Made.tsx": text }).failing;
    expect(report(`function Bare() { return <EditorSheet><NumberField /></EditorSheet>; }`)).toHaveLength(1);
    expect(report(`function Typed() { return <Dialog><DialogContent><Input inputMode="numeric" /></DialogContent></Dialog>; }`)).toHaveLength(1);
    expect(report(`function Behind() { return <><SheetScanCheck /><EditorSheet><NumberField /></EditorSheet></>; }`)).toHaveLength(1);
    expect(report(`function Next() { return <><EditorSheet><SheetScanCheck /></EditorSheet><EditorSheet><NumberField /></EditorSheet></>; }`)).toHaveLength(1);
    expect(report(`function Good() { return <EditorSheet><SheetScanCheck /><NumberField /></EditorSheet>; }`)).toEqual([]);
    expect(report(`const Page = () => <div>{scan.marker}<input type="number" /></div>;`)).toEqual([]);
  });

  it("is followed to every place that renders its component", () => {
    const fields = `function Fields() { return <NumberField />; }`;
    const report = (text: string) => unchecked({ "Made.tsx": `${fields}\n${text}` }).failing;
    expect(report("")).toHaveLength(1);
    expect(report(`function A() { return <EditorSheet><SheetScanCheck /><Fields /></EditorSheet>; }`)).toEqual([]);
    expect(report(`function A() { return <EditorSheet><SheetScanCheck /><Fields /></EditorSheet>; }
      function B() { return <EditorSheet><Fields /></EditorSheet>; }`)).toHaveLength(1);
    // Shown as an example that takes no typing; an `inert` that comes and goes proves nothing.
    const shown = (inert: string) => report(`function A() { return <EditorSheet><SheetScanCheck /><Fields /></EditorSheet>; }
      function B() { return <div ${inert}><Fields /></div>; }`);
    expect([shown("inert"), shown("inert={busy}")].map((found) => found.length)).toEqual([0, 1]);
  });
});
