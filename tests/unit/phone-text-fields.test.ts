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

/** Every text box in `src` as its tag, its attributes and its file:line. Files without one are not parsed. */
const boxes = globSync("src/**/*.tsx").flatMap((file) => {
  const text = readFileSync(file, "utf8");
  if (!/<(input|textarea|select|Input|\w+\.Input)\b/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { tag: string; attributes: string; at: string }[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && /^(input|textarea|select|Input)$|\.Input$/.test(node.tagName.getText())) {
      found.push({ tag: node.tagName.getText(), attributes: node.attributes.getText(), at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}` });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
});

describe("text boxes on a phone", () => {
  it("are 16 px, so iPhone does not zoom the page", () => {
    expect(fieldClass).toMatch(OWN_FONT);
    expect(boxes.filter(({ tag, attributes }) =>
      tag !== "Input" && !NOT_TYPED_IN.test(attributes) && !OWN_FONT.test(attributes) && !/className=\{fieldClass\}|render=\{<Input\b/.test(attributes)).map(({ at }) => at)).toEqual([]);
  });

  it("open the number keys for a phone number", () => {
    const phones = boxes.filter(({ attributes }) => /\bid="[^"]*phone[^"]*"/.test(attributes));
    expect(phones.length).toBeGreaterThan(2);
    expect(phones.filter(({ attributes }) => !/(type|inputMode)="tel"/.test(attributes)).map(({ at }) => at)).toEqual([]);
  });
});
