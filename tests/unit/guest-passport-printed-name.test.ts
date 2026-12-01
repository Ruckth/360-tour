import { expect, it } from "vitest";
import { analyzePassport } from "../../src/lib/intake/document-fields";
import { readPrintedPassportName as readName } from "../../src/lib/intake/passport-printed-name";

function word(text: string, x0: number, y0: number, width: number, height: number, confidence = 96) {
  return { text, confidence, bbox: { x0, y0, x1: x0 + width, y1: y0 + height } };
}

const surname = [word("Surname", 640, 217, 148, 20), word("Document", 1150, 216, 178, 21), word("No.", 1347, 216, 51, 21)];
const surnameValue = [word("ERIKSSON", 644, 260, 280, 38), word("L898902C3", 1155, 259, 305, 39)];
const given = [word("Given", 640, 335, 96, 21), word("Names", 755, 335, 111, 21)];
const givenValue = [word("ANNA", 641, 377, 144, 37), word("MARIA", 822, 377, 174, 37)];
const lines = [surname, surnameValue, given, givenValue];
const blocks = (rows: typeof lines) => [{ paragraphs: [{ lines: rows.map(words => ({ words })) }] }];
const evidence = "ERIKSSON<K<ANNA<KMARIA<KLLLLLLLLLLLLLLLLLLL";
const damaged = "P<SWE" + evidence + "\nL898902C36SWE7408122F34041592345678912345616";

function readPrintedPassportName(segments: ReturnType<typeof blocks>, header: string, visualText = "") {
  return readName(segments, { header: "P<SWE" + header, numberLine: damaged.split("\n")[1] }, visualText);
}

it("accepts the printed names on the basis of a single checked MRZ and adjacent labels", () => {
  expect(analyzePassport(damaged, ["legalName"]).nameEvidence?.header).toBe("P<SWE" + evidence);
  expect(readPrintedPassportName(blocks(lines), evidence)).toBe("ANNA MARIA ERIKSSON");
  const capturedEvidence = "ERIKSSON<K<ANNA<KMARIALLLLLLLLLLLLLLLLLLL";
  expect(analyzePassport(damaged.replace(evidence, capturedEvidence), ["legalName"]).nameEvidence?.header).toBe("P<SWE" + capturedEvidence);
  expect(readPrintedPassportName(blocks(lines), capturedEvidence)).toBe("ANNA MARIA ERIKSSON");
  const splitRows = [surname.slice(0, 1), surname.slice(1), ...lines.slice(1, 3), ...givenValue.map(value => [value])];
  expect(readPrintedPassportName(blocks(splitRows), evidence)).toBe("ANNA MARIA ERIKSSON");
});

it("rejects differing, incomplete, uncertain or ambiguously labelled printed names", () => {
  expect(readPrintedPassportName(blocks(lines), evidence.replace("ANNA", "EMMA"))).toBeUndefined();
  expect(readPrintedPassportName(blocks(lines), "ERIKSSON<<ANNA<MARIA<LISA<<")).toBeUndefined();
  expect(readPrintedPassportName(blocks([...lines.slice(0, 3), givenValue.slice(0, 1)]), evidence)).toBeUndefined();
  expect(readPrintedPassportName(blocks([...lines.slice(0, 3), [givenValue[0], { ...givenValue[1], confidence: 75 }]]), evidence)).toBeUndefined();
  expect(readPrintedPassportName(blocks([...lines, given]), evidence)).toBeUndefined();
  expect(readPrintedPassportName(blocks([surname.slice(1), ...lines.slice(1)]), evidence)).toBeUndefined();
});

it("withholds printed-name evidence without permission or a single checked MRZ", () => {
  const numberOnly = analyzePassport(damaged, ["documentNumber"]);
  expect(numberOnly.nameEvidence).toBeUndefined();
  expect(numberOnly.warnings).not.toContain("Enter the legal name as printed on the passport.");
  expect(analyzePassport(damaged.replace(/6$/, "8"), ["legalName"]).nameEvidence).toBeUndefined();
  expect(analyzePassport([damaged, damaged].join("\n"), ["legalName"]).nameEvidence).toBeUndefined();
  expect(analyzePassport(damaged.split("\n")[1], ["legalName"]).nameEvidence).toBeUndefined();
});

it("requires matching passport and exact name evidence on the other pass when both separators are damaged", () => {
  const captured = "ERIKSSON<K<KANNA<KMARIAKLLLLLLLLLLLLLLLLLLL";
  const reread = damaged.replace(evidence, "ERIKSSON<<ANNA<MARIA<KKLLLLL LLL LLL LLL LLL");
  expect(readPrintedPassportName(blocks(lines), captured, reread)).toBe("ANNA MARIA ERIKSSON");
  expect(readPrintedPassportName(blocks(lines), captured)).toBeUndefined();
  expect(readPrintedPassportName(blocks(lines), captured, reread.replace("MARIA", "MARTA"))).toBeUndefined();
  expect(readPrintedPassportName(blocks(lines), captured, reread.replace("L898902C3", "L998902C3"))).toBeUndefined();
  expect(readPrintedPassportName(blocks(lines), captured, [reread, reread].join("\n"))).toBeUndefined();
});
