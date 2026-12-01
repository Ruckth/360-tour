import { passportMrzPairs, type PassportMrz } from "./document-fields";
import type { Word } from "tesseract.js";

type PrintedWord = Pick<Word, "text" | "confidence" | "bbox">;

type PrintedBlock = {
  paragraphs: ReadonlyArray<{ lines: ReadonlyArray<{ words: readonly PrintedWord[] }> }>;
};

const nameLabels = ["SURNAME", "GIVEN NAMES"] as const;

function readBelowLabel(
  words: readonly PrintedWord[],
  label: readonly PrintedWord[],
  lines: readonly PrintedWord[][],
) {
  const { x0, y0, y1 } = label[0].bbox;
  const height = y1 - y0;
  // Another label on this row starts a different field, even if OCR puts both
  // values in a single line.
  const right = words
    .filter(({ bbox }) => bbox.x0 >= label.at(-1)!.bbox.x1 && Math.abs(bbox.y0 - y0) < height)
    .reduce((edge, word) => Math.min(edge, word.bbox.x0), Infinity);
  const inColumn = (word: PrintedWord) =>
    word.bbox.x0 >= x0 - height && word.bbox.x1 <= right;
  const anchors = lines.flatMap(line => {
    const first = line.find(inColumn);
    if (!first) return [];
    const { bbox } = first;
    return Math.abs(bbox.x0 - x0) <= height &&
      bbox.y0 >= y1 && bbox.y0 - y1 <= 2 * height ? [first] : [];
  });
  if (anchors.length !== 1) return;
  const anchor = anchors[0].bbox;
  const row = words.filter(word =>
    inColumn(word) && word.bbox.x0 >= anchor.x0 &&
    Math.min(word.bbox.y1, anchor.y1) - Math.max(word.bbox.y0, anchor.y0) > (anchor.y1 - anchor.y0) / 2,
  ).sort((a, b) => a.bbox.x0 - b.bbox.x0);
  if (!row.length || row.some((word, index) =>
    word.confidence < 85 ||
    !/^[A-Za-z]+(?:[-'’][A-Za-z]+)*$/.test(word.text) ||
    (index > 0 && word.bbox.x0 - row[index - 1].bbox.x1 > 3 * height),
  )) return;
  return row.map(word => word.text.toUpperCase()).join(" ");
}

function mrzNamePattern(name: string) {
  // Keep the name letters exact. A separator can pick up a stray K after
  // its chevron, but cannot consume any other characters.
  return name.replace(/['’]/g, "").split(/[ -]/).join("(?:<K?<|<K?)");
}

export function readPrintedPassportName(
  blocks: readonly PrintedBlock[] | null,
  mrz: PassportMrz,
  visualText: string,
) {
  const lines = blocks?.flatMap(block => block.paragraphs.flatMap(paragraph =>
    paragraph.lines.map(line => [...line.words].sort((a, b) => a.bbox.x0 - b.bbox.x0)),
  )) ?? [];
  const words = lines.flat();
  const [surname, givenNames] = nameLabels.map(label => {
    const parts = label.split(" ");
    const matches = lines.flatMap(line => line.flatMap((_, index) =>
      parts.every((part, offset) => {
        const word = line[index + offset];
        return word?.confidence >= 85 && word.text.toUpperCase().replace(/:$/, "") === part;
      }) ? [line.slice(index, index + parts.length)] : [],
    ));
    return matches.length === 1 ? readBelowLabel(words, matches[0], lines) : undefined;
  });
  if (!surname || !givenNames) return;
  const expected = new RegExp(
    "^" + mrzNamePattern(surname) + "(?:<K?)+<" + mrzNamePattern(givenNames) + "(?:<+|<K?L{5,}|L{5,})?$",
  );
  const nameEvidence = mrz.header.slice(5);
  const printedName = givenNames + " " + surname;
  const reread = passportMrzPairs(visualText);
  if (reread.length > 1) return;
  const [other] = reread;
  if (other && (other.numberLine !== mrz.numberLine || other.header.slice(0, 5) !== mrz.header.slice(0, 5))) return;
  if (expected.test(nameEvidence)) return printedName;

  // When the first pass confuses both separators with letters, require the
  // other pass to read the exact surname, given names and their separators.
  if (!other) return;
  const parts = (value: string) => value.replace(/['’]/g, "").split(/[ -]/);
  const canonical = parts(surname).join("<") + "<<" + parts(givenNames).join("<");
  const secondHeader = other.header.slice(5);
  if (!secondHeader.startsWith(canonical)) return;
  const tail = secondHeader.slice(canonical.length);
  if (!/^(?:<*|<+[KL]*L{5,})$/.test(tail)) return;
  const observed = parts(surname).join("<K?") + "(?:<K?){2}" + parts(givenNames).join("<K?");
  if (new RegExp("^" + observed + "(?:<*|<?K?L{5,})$").test(nameEvidence)) return printedName;
}
