import { globSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { fieldClass } from "@/components/account/AccountParts";

/*
 * iPhone zooms the whole page when a box with text under 16 px takes the focus, and stays zoomed. The shared Input and
 * Textarea are 16 px on a phone; a box drawn by hand has to say so itself.
 */
const OWN_FONT = /\btext-(base|lg|xl|\dxl)\b/;
const NOT_TYPED_IN = /type="(checkbox|radio|file|hidden|range|color)"|readOnly|sr-only/;

/** Every text box in `src` whose tag matches `tag` and that `wrong` finds fault with, as file:line. */
function boxes(tag: RegExp, wrong: (attributes: string) => boolean) {
  return globSync("src/**/*.tsx").flatMap((file) => {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && tag.test(node.tagName.getText()) && wrong(node.attributes.getText())) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

describe("text boxes on a phone", () => {
  it("are 16 px, so iPhone does not zoom the page", () => {
    expect(fieldClass).toMatch(OWN_FONT);
    expect(boxes(/^(input|textarea|select)$|\.Input$/, (attributes) =>
      !NOT_TYPED_IN.test(attributes) && !OWN_FONT.test(attributes) && !/className=\{fieldClass\}|render=\{<Input\b/.test(attributes))).toEqual([]);
  });

  it("open the number keys for a phone number", () => {
    expect(boxes(/^(input|Input)$/, (attributes) => /\bid="[^"]*phone[^"]*"/.test(attributes) && !/(type|inputMode)="tel"/.test(attributes))).toEqual([]);
  });
});
