/** The invented items of the Stock fixtures. Prices and costs in baht. */
export type StockItem = {
  key: string; category: "Spa" | "Linen" | "Minibar" | "Retail"; product: string; label: string; sku: string;
  unit: string; price: number; cost: number;
  /** Opening units at Koh Samui; absent: never stocked there. */
  open?: number;
  /** Opening stock entered without a cost. */
  noCost?: true;
  /** Opening units at Phuket. */
  phuket?: number;
  /** Counted by lot: opening lots instead of `open`. `expires` is a calendar day. */
  lots?: { code: string; units: number; expires: string }[];
  pack?: { label: string; size: number };
  reorder?: number;
  /** Invented, for the few items the scanning specs use. */
  barcode?: string;
};

const spa = (key: string, product: string, label: string, sku: string, unit: string, price: number, cost: number, rest: Partial<StockItem>): StockItem =>
  ({ key, category: "Spa", product, label, sku, unit, price, cost, ...rest });
const linen = (key: string, product: string, label: string, sku: string, price: number, cost: number, rest: Partial<StockItem>): StockItem =>
  ({ key, category: "Linen", product, label, sku, unit: "piece", price, cost, ...rest });
const minibar = (key: string, product: string, label: string, sku: string, unit: string, price: number, cost: number, rest: Partial<StockItem>): StockItem =>
  ({ key, category: "Minibar", product, label, sku, unit, price, cost, ...rest });
const retail = (key: string, product: string, label: string, sku: string, price: number, cost: number, rest: Partial<StockItem>): StockItem =>
  ({ key, category: "Retail", product, label, sku, unit: "piece", price, cost, ...rest });

export const STOCK_ITEMS: StockItem[] = [
  spa("lemongrass", "Lemongrass massage oil", "250 ml", "SPA-OIL-LEM", "bottle", 690, 240, { open: 26, phuket: 14, reorder: 10 }),
  spa("coconutOil", "Coconut massage oil", "250 ml", "SPA-OIL-COC", "bottle", 650, 220, { open: 19, phuket: 12 }),
  spa("jasmine", "Jasmine body lotion", "200 ml", "SPA-LOT-JAS", "bottle", 590, 210, { lots: [{ code: "JL-2608", units: 14, expires: "2027-08-31" }, { code: "JL-2610", units: 10, expires: "2027-10-31" }] }),
  spa("aloe", "Aloe vera gel", "120 ml", "SPA-GEL-ALO", "tube", 420, 130, { lots: [{ code: "AG-1125", units: 5, expires: "2026-10-31" }, { code: "AG-0626", units: 18, expires: "2027-06-30" }] }),
  spa("serum", "Vitamin C serum", "30 ml", "SPA-SER-VTC", "bottle", 1290, 480, { lots: [{ code: "VC-0426", units: 3, expires: "2026-10-15" }, { code: "VC-0926", units: 9, expires: "2027-03-15" }] }),
  spa("compress", "Thai herbal compress", "200 g", "SPA-HRB-CMP", "piece", 180, 65, { lots: [{ code: "HC-3107", units: 8, expires: "2026-11-05" }, { code: "HC-2809", units: 30, expires: "2027-01-28" }] }),
  spa("scrub", "Tamarind body scrub", "300 g", "SPA-SCR-TAM", "jar", 750, 260, { lots: [{ code: "TS-0826", units: 11, expires: "2027-08-15" }] }),
  spa("footSoak", "Sea salt foot soak", "500 g", "SPA-SLT-FOO", "bag", 390, 120, { open: 9 }),
  spa("faceMask", "Rice milk face mask", "Single", "SPA-MSK-RIC", "sachet", 160, 48, { open: 64, reorder: 30 }),
  spa("shampoo", "Tea tree shampoo", "1 L", "SPA-SHA-TEA", "bottle", 480, 175, { open: 21, reorder: 8 }),
  spa("eucalyptus", "Eucalyptus steam essence", "100 ml", "SPA-ESS-EUC", "bottle", 350, 125, { open: 13 }),
  spa("slippers", "Disposable spa slippers", "One size", "SPA-SLP-ONE", "pair", 45, 14, { open: 180, phuket: 120, reorder: 60, pack: { label: "Box", size: 60 } }),

  linen("bathTowel", "Bath towel", "White", "LIN-TWB-WHI", 420, 185, { open: 72, phuket: 40, reorder: 40 }),
  linen("handTowel", "Hand towel", "White", "LIN-TWH-WHI", 190, 78, { open: 88, phuket: 48, reorder: 40 }),
  linen("poolTowel", "Pool towel", "Blue stripe", "LIN-TWP-BLU", 490, 215, { open: 54, phuket: 36 }),
  linen("robeM", "Spa robe", "White / M", "LIN-ROB-WHM", 1290, 560, { open: 16, phuket: 10 }),
  linen("robeL", "Spa robe", "White / L", "LIN-ROB-WHL", 1290, 560, { open: 12, phuket: 8 }),
  linen("pillowcase", "Pillowcase", "King", "LIN-PLC-KNG", 260, 95, { open: 96, phuket: 60 }),
  linen("flatSheet", "Flat sheet", "King", "LIN-SHF-KNG", 890, 390, { open: 44, phuket: 30 }),
  linen("fittedSheet", "Fitted sheet", "King", "LIN-SHT-KNG", 950, 420, { open: 41, phuket: 28 }),
  linen("duvet", "Duvet cover", "King", "LIN-DUV-KNG", 1590, 720, { open: 22 }),
  linen("bathMat", "Bath mat", "Sand", "LIN-MAT-SND", 320, 140, { open: 35, noCost: true }),

  minibar("water", "Still water", "500 ml", "BAR-WAT-STL", "bottle", 40, 9, { open: 168, phuket: 96, reorder: 72, pack: { label: "Case", size: 24 } }),
  minibar("sparkling", "Sparkling water", "330 ml", "BAR-WAT-SPK", "bottle", 90, 28, { open: 60, reorder: 24, pack: { label: "Case", size: 24 } }),
  minibar("coconutWater", "Coconut water", "330 ml", "BAR-COC-330", "carton", 95, 32, { open: 4 }),
  minibar("lager", "Local lager", "330 ml", "BAR-LAG-330", "can", 140, 46, { open: 6, phuket: 48 }),
  minibar("tonic", "Tonic water", "325 ml", "BAR-TON-325", "can", 70, 19, { open: 40 }),
  minibar("mango", "Dried mango", "80 g", "BAR-MNG-080", "bag", 120, 45, { open: 14 }),
  minibar("cashew", "Cashew nuts", "50 g", "BAR-CSH-050", "bag", 110, 38, { open: 5 }),
  minibar("chocolate", "Dark chocolate bar", "40 g", "BAR-CHO-040", "bar", 130, 52, { open: 27 }),
  minibar("coffee", "Drip coffee", "Single", "BAR-COF-DRP", "sachet", 60, 18, { open: 55, reorder: 30 }),
  minibar("greenTea", "Jasmine green tea", "Single", "BAR-TEA-GRN", "bag", 40, 8, { open: 120 }),

  retail("sunscreen", "Reef-safe sunscreen SPF 50", "100 ml", "RET-SUN-050", 590, 230, { open: 3 }),
  retail("afterSun", "After-sun balm", "150 ml", "RET-SUN-AFT", 450, 160, { open: 17 }),
  retail("hat", "Straw sun hat", "One size", "RET-HAT-STR", 690, 250, { open: 8, phuket: 6 }),
  retail("tote", "Beach tote bag", "Natural", "RET-BAG-TOT", 790, 280, { open: 18, phuket: 9 }),
  retail("sarong", "Linen sarong", "Indigo", "RET-SAR-IND", 890, 310, { open: 7, phuket: 60 }),
  retail("teeS", "Resort T-shirt", "S", "RET-TEE-00S", 590, 190, { open: 14 }),
  retail("teeM", "Resort T-shirt", "M", "RET-TEE-00M", 590, 190, { open: 21 }),
  retail("teeL", "Resort T-shirt", "L", "RET-TEE-00L", 590, 190, { open: 16 }),
  retail("candle", "Lemongrass soy candle", "180 g", "RET-CND-LEM", 520, 170, { open: 23 }),
  retail("diffuser", "Reed diffuser", "100 ml", "RET-DIF-100", 890, 330, { open: 12, noCost: true }),
  retail("snorkel", "Snorkel set", "Adult", "RET-SNK-ADT", 1190, 520, { open: 6 }),
  retail("postcards", "Sunset postcard set", "Pack of 6", "RET-PST-006", 150, 40, {}),
];
const BARCODES: Record<string, string> = {
  lemongrass: "8850000000017", bathTowel: "8850000000024", handTowel: "8850000000031", water: "8850000000048",
  tonic: "8850000000055", coconutWater: "8850000000062", sunscreen: "8850000000079",
};
for (const item of STOCK_ITEMS) item.barcode = BARCODES[item.key];

/** `scenario=stocktake`: 100 items in stock at Koh Samui, none counted by lot. */
export const STOCKTAKE_ITEMS: StockItem[] = [
  ["Bath towel", "Linen", 420, ["White", "Sand", "Grey", "Blue", "Olive"]],
  ["Hand towel", "Linen", 190, ["White", "Sand", "Grey", "Blue", "Olive"]],
  ["Pool towel", "Linen", 490, ["Blue stripe", "Green stripe", "Coral stripe", "White", "Yellow stripe"]],
  ["Spa robe", "Linen", 1290, ["White / S", "White / M", "White / L", "White / XL", "Grey / M"]],
  ["Pillowcase", "Linen", 260, ["King", "Queen", "Single", "Body", "Square"]],
  ["Flat sheet", "Linen", 890, ["King", "Queen", "Twin", "Single", "Cot"]],
  ["Massage oil", "Spa", 690, ["Lemongrass", "Coconut", "Jasmine", "Lavender", "Unscented"]],
  ["Body lotion", "Spa", 590, ["Jasmine", "Rice milk", "Aloe", "Coconut", "Mango"]],
  ["Body scrub", "Spa", 750, ["Tamarind", "Sea salt", "Coffee", "Coconut", "Turmeric"]],
  ["Shampoo 1 L", "Spa", 480, ["Tea tree", "Lemongrass", "Coconut", "Neutral", "Mint"]],
  ["Shower gel 1 L", "Spa", 460, ["Tea tree", "Lemongrass", "Coconut", "Neutral", "Mint"]],
  ["Steam essence", "Spa", 350, ["Eucalyptus", "Lemongrass", "Peppermint", "Lavender", "Ginger"]],
  ["Drinking water", "Minibar", 40, ["Still 500 ml", "Still 1.5 L", "Sparkling 330 ml", "Sparkling 750 ml", "Alkaline 500 ml"]],
  ["Fruit juice", "Minibar", 95, ["Coconut", "Mango", "Orange", "Guava", "Pineapple"]],
  ["Snack bag", "Minibar", 110, ["Cashews", "Dried mango", "Banana chips", "Coconut chips", "Rice crackers"]],
  ["Chocolate bar", "Minibar", 130, ["Dark", "Milk", "Sea salt", "Coconut", "Coffee"]],
  ["Tea bags", "Minibar", 40, ["Jasmine", "Oolong", "Lemongrass", "Butterfly pea", "English breakfast"]],
  ["Resort T-shirt", "Retail", 590, ["XS", "S", "M", "L", "XL"]],
  ["Linen sarong", "Retail", 890, ["Indigo", "Sand", "Coral", "Olive", "White"]],
  ["Soy candle", "Retail", 520, ["Lemongrass", "Jasmine", "Sandalwood", "Sea salt", "Mango"]],
].flatMap(([product, category, price, labels], row) => (labels as string[]).map((label, column): StockItem => ({
  key: `take${row * 5 + column}`, product: product as string, category: category as StockItem["category"], label, unit: "piece",
  sku: `${(category as string).slice(0, 3).toUpperCase()}-${String(row + 1).padStart(2, "0")}-${column + 1}`,
  price: price as number, cost: Math.round((price as number) * 0.4), open: 6 + ((row * 7 + column * 11) % 40),
  barcode: `88500001${String(row * 5 + column).padStart(5, "0")}`,
})));
