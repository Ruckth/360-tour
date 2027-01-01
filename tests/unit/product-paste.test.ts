import { describe, expect, it } from "vitest";
import { readPastedProducts } from "@/components/stock/product-paste";

const read = (text: string) => readPastedProducts(text).products;
const problems = (text: string) => read(text).map((row) => row.problem ?? "");

describe("a product list pasted from a spreadsheet", () => {
  it("reads name, price, category and barcode, in that order", () => {
    expect(read("Balm\t290\tSpa\t8850123456789\r\nBeach towel\t฿1,450.50\t\t\n\n")).toEqual([
      { line: 1, name: "Balm", price: 29_000, priceText: "290", category: "Spa", barcode: "8850123456789" },
      { line: 2, name: "Beach towel", price: 145_050, priceText: "฿1,450.50", category: "", barcode: "" },
    ]);
  });

  it("follows the headings when the first row has them, in English or Thai", () => {
    expect(read("Barcode\tNote\tPrice\tProduct\n885\tnew\t45 บาท\tWater")).toEqual([{ line: 2, name: "Water", price: 4_500, priceText: "45 บาท", category: "", barcode: "885" }]);
    expect(read("ราคา\tชื่อสินค้า\n๙๐\tน้ำมะพร้าว")[0]).toMatchObject({ name: "น้ำมะพร้าว" });
    // A product called "Item" is no heading row: the row has no other heading… and one row of headings alone adds nothing.
    expect(read("Name\tPrice")).toEqual([]);
  });

  it("reads quoted cells with commas, quotes and line breaks in them", () => {
    expect(read('"Oil, 100 mL",290,Spa\n"The ""big"" towel",450\n"Two\nlines",10')).toMatchObject([
      { line: 1, name: "Oil, 100 mL", category: "Spa" }, { line: 2, name: 'The "big" towel' }, { line: 3, name: "Two lines", price: 1_000 },
    ]);
  });

  it("says what is wrong with a line instead of leaving it out", () => {
    expect(problems([
      "\t10", "Mug\t", "Cap\tcheap", "Hat\t-5", `${"x".repeat(151)}\t1`, `Pen\t1\t${"c".repeat(61)}`, "Bag\t5\t\t8.85012E+12", "Rope\t5", "rope\t6", "Tape\t7\t\t885", "Glue\t8\t\t885",
    ].join("\n"))).toEqual([
      "No name", "No price", "“cheap” is not a price", "“-5” is not a price", "Name is over 150 characters", "Category is over 60 characters",
      "The spreadsheet shortened this barcode. Format that column as text", "", "Twice in this list", "", "Barcode is twice in this list",
    ]);
  });

  it("asks about a price split by its own comma, never reading ฿1,290 as ฿1", () => {
    expect(problems("Oil,1,290\nSoap,฿12,500.00,Spa\nMug,90,100 percent wool\nCap,\"1,290\"\nPen,1290")).toEqual([
      "Is the price 1,290? Write it without the comma", "Is the price ฿12,500.00? Write it without the comma", "", "", "",
    ]);
  });

  it("asks about a price split by a decimal comma, and leaves other columns of numbers alone", () => {
    expect(problems("Oil,1290,50\nSoap,290,Spa")).toEqual(["Is the price 1290,50? Write it with a point", ""]);
    expect(problems("Name,Price,Stock,Category\nOil,90,350,Spa\nSoap,45,12,Spa\nMug,1,290,12,Spa")).toEqual(["", "", "Is the price 1,290? Write it without the comma"]);
    expect(problems("Name,Price,Category\nMug,1,290")).toEqual(["Is the price 1,290? Write it without the comma"]);
  });

  it("knows a heading with more words on it, but takes no cost price or price before VAT for the price", () => {
    for (const heading of ["Price (incl. VAT)", "Price THB", "Retail price", "ราคาขาย (บาท)"]) expect(read(`Product name (EN) *\t${heading}\nBalm\t290`)).toMatchObject([{ name: "Balm", price: 29_000 }]);
    for (const heading of ["Cost price", "Price excl. VAT", "ราคาทุน"]) expect(problems(`Name\t${heading}\nBalm\t290`)).toEqual(["No price column. Give it the heading “Price”"]);
  });

  it("reads thousands of lines without holding up the page", () => {
    const started = performance.now();
    const rows = read(Array.from({ length: 5_000 }, (_, index) => `Product ${index}\t100\t\t${8_850_000_000_000 + index}`).join("\n") + "\nproduct 7\t1\nLast\t1\t\t08850000000009");
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(rows.slice(-2).map((row) => row.problem)).toEqual(["Twice in this list", "Barcode is twice in this list"]);
  });

  it("gives the text back without the lines that were added, headings kept", () => {
    const text = 'Name\tPrice\nBalm\t290\n"Two\nlines"\t10\nCap\tcheap\nMug\t5';
    const list = readPastedProducts(text);
    const added = new Set(list.products.filter((row) => !row.problem).map((row) => row.line));
    expect(list.without(added)).toBe("Name\tPrice\nCap\tcheap");
    expect(list.without(new Set([2]))).toBe('Name\tPrice\n"Two\nlines"\t10\nCap\tcheap\nMug\t5');
  });
});
