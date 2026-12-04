import { expect, it } from "vitest";
import { readDocumentFields } from "../../src/lib/intake/document-fields";

const sample =
  "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36THA7408122F1204159ZE184226B<<<<<10";
const all = [
  "documentType",
  "documentNumber",
  "nationality",
  "dateOfBirth",
  "legalName",
];
it("reads checked TD3 specimen fields and flags the expired passport", () => {
  const read = readDocumentFields(
    "passport",
    sample,
    all,
    new Date("2026-12-01T00:00:00Z"),
  );
  expect(read.values).toEqual({
    documentType: "passport",
    documentNumber: "L898902C3",
    legalName: "ANNA MARIA ERIKSSON",
    nationality: "THA",
    dateOfBirth: "1974-08-12",
  });
  expect(read.warnings.join(" ")).toMatch(/expired/);
});
it("withholds a passport number with a failed check and never returns unapproved fields", () => {
  const invalid = sample.replace("L898902C36", "L898902C30");
  expect(
    readDocumentFields("passport", invalid, ["documentNumber"]).values,
  ).toEqual({});
  expect(readDocumentFields("passport", "unreadable", all).values).toEqual({});
});
it("reads a Thai-card name and validated number without including adjacent personal details", () => {
  const text =
    "Thai National ID Card\n1 2345 67890 12 1\nชื่อตัวและชื่อสกุล นาย ทดสอบ ตัวอย่าง\nDate of Birth 14 Mar. 1995\nที่อยู่ SAMPLE ONLY";
  expect(readDocumentFields("thaiId", text, all).values).toEqual({
    documentType: "thaiId",
    documentNumber: "1234567890121",
    dateOfBirth: "1995-03-14",
    legalName: "ทดสอบ ตัวอย่าง",
  });
  expect(readDocumentFields("thaiId", text, ["legalName"]).values).toEqual({
    legalName: "ทดสอบ ตัวอย่าง",
  });
  expect(
    readDocumentFields("thaiId", text.replace("12 1", "12 0"), [
      "documentNumber",
    ]).values,
  ).toEqual({});
});

it("recovers the checked number line without guessing the name from damaged OCR", () => {
  const damaged =
    "P<SWEERIKSSON<K<ANNA<KMARIA<KLLLLLLLLLLLLLLLLLLL\n\nL898902C36SWE7408122F34041592345678912345616";
  const read = readDocumentFields("passport", damaged, all);
  expect(read.values).toEqual({
    documentType: "passport",
    documentNumber: "L898902C3",
    nationality: "SWE",
    dateOfBirth: "1974-08-12",
  });
  expect(read.warnings).toContain("Enter the legal name as printed on the passport.");
  expect(readDocumentFields("passport", damaged.replace(/6$/, "8"), all).values).toEqual({});
  expect(readDocumentFields("passport", damaged.split("\n").at(-1)!, all).values).toEqual({});
});

it("requires one passport per image", () => {
  const two = readDocumentFields("passport", [sample, sample].join("\n"), all);
  expect(two.values).toEqual({});
  expect(two.warnings).toContain("Scan one passport at a time.");
});

it("accepts a filler-padded issuing state even when the name line is damaged", () => {
  const german = sample.replace("P<UTO", "P<D<<");
  const complete = readDocumentFields("passport", german, all);
  expect(complete.values.legalName).toBe("ANNA MARIA ERIKSSON");
  const damaged = readDocumentFields("passport", german.replace("ERIKSSON", "ERIKS"), all);
  expect(damaged.values.documentNumber).toBe("L898902C3");
  expect(damaged.values.legalName).toBeUndefined();
});

it.each(["", "<", "<K"])("withholds a long OCR filler tail after the separator %j", separator => {
  const [header, number] = sample.split("\n");
  const damagedHeader = (header.replace(/MARIA<+/, "MARIA") + separator).padEnd(44, "L");
  const read = readDocumentFields("passport", damagedHeader + "\n" + number, all);
  expect(read.values.documentNumber).toBe("L898902C3");
  expect(read.values.legalName).toBeUndefined();
  expect(read.warnings).toContain("Enter the legal name as printed on the passport.");
});

it("reads complete MRZ names with a given name starting in K", () => {
  const complete = sample.replace("MARIA", "KATJA");
  expect(readDocumentFields("passport", complete, all).values.legalName).toBe("ANNA KATJA ERIKSSON");
});

it.each([
  "P<SWEERIKSSON<<ANNA<MARIA<KLLLLLLLLLLLLLLLKL",
  "P<SWEERIKSSON<<ANNA<MARIA<LLLLLLLLLLLLLLL<K<",
  "P<SWEERIKSSON<K<ANNA<MARIA<<<K<<<<<<<<<<<<<<",
  "P<SWEERIKSSON<<ANNA<MARIA<<<<<K<<<<<<<<<<<<<",
])("withholds the name on a full-width header with damaged separators or padding: %s", header => {
  expect(header).toHaveLength(44);
  const read = readDocumentFields("passport", header + "\n" + sample.split("\n")[1], all);
  expect(read.values.documentNumber).toBe("L898902C3");
  expect(read.values.legalName).toBeUndefined();
  expect(read.warnings).toContain("Enter the legal name as printed on the passport.");
});

it("keeps valid separators in compound surnames and given names", () => {
  const header = "P<UTOVAN<DER<MEER<<ANNA<KATJA".padEnd(44, "<");
  const read = readDocumentFields("passport", header + "\n" + sample.split("\n")[1], all);
  expect(read.values.legalName).toBe("ANNA KATJA VAN DER MEER");
});
