import { parseMoneyInput } from "@/lib/money-input";
import { MAX_MONEY } from "convex/shared/money";
import { BARCODE_MAX_LENGTH, normalizeBarcode, sameBarcode } from "convex/shared/commerce/barcode";

/** One line of a pasted product list. `problem` leaves it out until it is fixed in the text. */
export type PastedProduct = { line: number; name: string; price: number; priceText: string; category: string; barcode: string; problem?: string };
/** `without` is the same text with those lines taken out, its headings kept. */
export type PastedList = { products: PastedProduct[]; without: (lines: ReadonlySet<number>) => string };

type Column = "name" | "price" | "category" | "barcode";
const COLUMNS: readonly Column[] = ["name", "price", "category", "barcode"];
/** Headings people give these columns, in English and Thai. */
const HEADINGS: Record<Column, RegExp> = {
  name: /^(name|product|item|product name|item name|ชื่อ|ชื่อสินค้า|สินค้า|รายการ)$/i,
  price: /^(price|selling price|price \(thb\)|ราคา|ราคาขาย)$/i,
  category: /^(category|group|type|หมวด|หมวดหมู่|ประเภท)$/i,
  barcode: /^(barcode|ean|upc|บาร์โค้ด|รหัสบาร์โค้ด)$/i,
};

/** Cells of the text: a spreadsheet copies tabs between cells and quotes a cell that holds a tab, a line break or a quote. */
function readCells(text: string) {
  const separator = text.includes("\t") ? "\t" : text.includes(";") ? ";" : ",";
  const rows: { line: number; cells: string[]; source: string }[] = [];
  let cells: string[] = [], cell = "", quoted = false, line = 1, started = 1, from = 0;
  const endCell = () => { cells.push(cell.trim()); cell = ""; };
  const endRow = (end: number) => {
    endCell();
    if (cells.some(Boolean)) rows.push({ line: started, cells, source: text.slice(from, end) });
    cells = [];
    started = line;
    from = end + 1;
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\n") line += 1;
    if (quoted) {
      if (char !== '"') cell += char === "\n" ? " " : char;
      else if (text[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
    } else if (char === '"' && !cell.trim()) quoted = true;
    else if (char === separator) endCell();
    else if (char === "\n") endRow(index);
    else if (char !== "\r") cell += char;
  }
  endRow(text.length);
  return { separator, rows };
}

/** "฿1,290.00", "1290 บาท" or "1,290" as satang. */
const readPrice = (text: string) => parseMoneyInput(text.normalize("NFKC").replace(/^(?:฿|THB)\s*/i, "").replace(/\s*(?:฿|THB|บาท|\.-)$/i, ""));

/**
 * Reads a list copied from a spreadsheet: name, price, category, barcode, in that order or as its headings say.
 * Nothing is dropped silently: a line that can't be added comes back with what is wrong.
 */
export function readPastedProducts(text: string): PastedList {
  const { separator, rows } = readCells(text);
  if (!rows.length) return { products: [], without: () => text };
  const headings = rows[0].cells.map((cell) => COLUMNS.find((column) => HEADINGS[column].test(cell)));
  const named = headings.includes("name");
  const at = (column: Column) => named ? headings.indexOf(column) : COLUMNS.indexOf(column);
  const read: PastedProduct[] = (named ? rows.slice(1) : rows).map(({ line, cells }) => {
    const cell = (column: Column) => cells[at(column)] ?? "";
    const [name, priceText, category, barcode] = [cell("name"), cell("price"), cell("category"), normalizeBarcode(cell("barcode"))];
    const price = readPrice(priceText);
    // "Oil,1,290": commas between the cells can't tell this price from 1 and 290.
    const split = separator === "," && /^(?:฿|THB)?\s*\d{1,3}$/i.test(priceText) && /^\d{3}(?:\.\d+)?$/.test(cells[at("price") + 1] ?? "");
    const problem = !name ? "No name"
      : name.length > 150 ? "Name is over 150 characters"
      : !priceText ? "No price"
      : split ? `Is the price ${priceText},${cells[at("price") + 1]}? Write it without the comma`
      : !Number.isFinite(price) || price > MAX_MONEY ? `“${priceText}” is not a price`
      : category.length > 60 ? "Category is over 60 characters"
      : /^\d+(?:[.,]\d+)?E\+\d+$/i.test(barcode) ? "The spreadsheet shortened this barcode. Format that column as text"
      : barcode.length > BARCODE_MAX_LENGTH ? `Barcode is over ${BARCODE_MAX_LENGTH} characters` : undefined;
    return { line, name, price, priceText, category, barcode, ...(problem ? { problem } : {}) };
  });
  // The same name or barcode twice: the first stays.
  const products = read.map((row, index) => {
    if (row.problem) return row;
    const before = read.slice(0, index).filter((other) => !other.problem);
    const same = (other: PastedProduct) => other.name.toLowerCase() === row.name.toLowerCase();
    const problem = before.some(same) ? "Twice in this list"
      : row.barcode && before.some((other) => sameBarcode(row.barcode, other.barcode)) ? "Barcode is twice in this list" : undefined;
    return problem ? { ...row, problem } : row;
  });
  return { products, without: (lines) => rows.filter((row) => !lines.has(row.line)).map((row) => row.source).join("\n") };
}
