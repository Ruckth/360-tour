import { GUIDE_LIST } from "./list";
import type { Guide, Target } from "./types";

const NAME = "Coconut body scrub 200 g";
const box = (name: string): Target => ({ role: "textbox", name });
const newProduct: Target = { role: "button", name: "New product" };

export const stockAddProduct: Guide = {
  id: "stock.add_product",
  title: GUIDE_LIST["stock.add_product"].title,
  topics: ["add a product", "new product", "create product", "add item to sell"],
  words: "create new item SKU price catalogue เพิ่มสินค้า สินค้าใหม่ ตั้งราคา รหัสสินค้า",
  who: { en: "An owner or manager who has the Stock lead role", th: "เจ้าของหรือผู้จัดการที่มีสิทธิ์ Stock lead" },
  scene: "stock-add-product",
  screens: ["computer", "phone"],
  page: { href: GUIDE_LIST["stock.add_product"].page, there: newProduct },
  steps: [
    {
      id: "new",
      do: { en: "Press {1}.", th: "กด {1}" },
      moves: [{ act: "tap", on: newProduct }],
      expect: { on: box("Product name") },
    },
    {
      id: "name",
      do: { en: "Type the name in {1}.", th: "พิมพ์ชื่อสินค้าในช่อง {1}" },
      why: { en: "Add the size, so nobody picks the wrong one.", th: "ใส่ขนาดด้วย จะได้ไม่หยิบผิดชิ้น" },
      moves: [{ act: "type", on: box("Product name"), text: NAME }],
      expect: { on: box("Product name"), value: NAME },
    },
    {
      id: "price",
      do: { en: "Type your product code in {1} and the selling price in {2}.", th: "พิมพ์รหัสสินค้าในช่อง {1} และราคาขายในช่อง {2}" },
      why: { en: "No code yet? Leave it empty. The price is needed.", th: "ยังไม่มีรหัสก็เว้นไว้ได้ แต่ต้องใส่ราคา" },
      moves: [{ act: "type", on: box("SKU (optional)"), text: "SCRUB-C200" }, { act: "type", on: box("Price (THB)"), text: "490" }],
      expect: { on: box("Price (THB)"), value: "490" },
    },
    {
      id: "save",
      do: { en: "Press {1}.", th: "กด {1}" },
      why: { en: "It starts with none in stock. The number goes up when you receive a delivery.", th: "สินค้าใหม่ยังไม่มีของในสต็อก จำนวนจะเพิ่มเมื่อรับของเข้า" },
      moves: [{ act: "tap", on: { role: "button", name: "Create product", within: { role: "dialog", name: "New product" } } }],
      expect: { on: { role: "text", name: `Saved ${NAME}` } },
    },
    {
      id: "find",
      do: { en: "To see it in the list, type part of its name in {1}.", th: "อยากเห็นในรายการ พิมพ์บางส่วนของชื่อในช่อง {1}" },
      why: { en: "Press its name there to change it later.", th: "ถ้าต้องแก้ไขภายหลัง กดที่ชื่อสินค้าได้เลย" },
      moves: [{ act: "type", on: { role: "searchbox", name: "Search products by name or SKU" }, text: "scrub" }],
      expect: { on: { role: "button", name: NAME } },
    },
  ],
};
