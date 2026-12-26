import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { StockProductsView } from "@/components/stock/StockProductsView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { sampleItem, type SampleItem } from "../sample/resort";
import type { SceneMaker } from "./scene";
import { stockAccess, stockPage } from "./stock";

/** Stock › Products as a stock lead sees it: the shop's list, before the new scrub is on it. */
type Detail = NonNullable<FunctionReturnType<typeof api.commerce.stock.getProduct>>;
const CATEGORIES = ["General", "Body care", "Home", "Clothing"].map((name, sort) => ({ _id: `gcategory-${sort}` as Id<"productCategories">, _creationTime: 0, name, sort }));

export const addProduct: SceneMaker = () => {
  const product = (id: string, name: string, category: string, ...variants: [label: string, sku: string | undefined, baht: number][]): Detail => {
    const productId = `gproduct-${id}` as Id<"products">, prices = variants.map(([, , baht]) => baht * 100);
    return {
      product: {
        _id: productId, _creationTime: 0, name, categoryId: CATEGORIES.find((item) => item.name === category)!._id, status: "active", vatProfile: "standard",
        options: [], minPrice: Math.min(...prices), maxPrice: Math.max(...prices), variantCount: variants.length, sort: 0, revision: 1,
      },
      variants: variants.map(([label, sku, baht], index) => ({
        _id: `gvariant-${id}-${index}` as Id<"productVariants">, _creationTime: 0, productId, optionValueIds: [], label, sku, price: baht * 100, status: "active", revision: 1,
      })),
      hasMoreVariants: false,
    };
  };
  /** One of the shop's items as a size of its product, priced in baht. */
  const sized = (item: SampleItem, as?: string): [string, string, number] => {
    const { label, sku, price } = sampleItem(item);
    return [as ?? label, sku, price / 100];
  };
  let products = [
    product("oil", "Lemongrass massage oil", "Body care", ["100 ml", "OIL-LG-100", 390], sized("oil")),
    product("aloe", "Aloe gel 200 ml", "Body care", sized("aloe", "Standard")),
    product("toner", "Rose water toner 100 ml", "Body care", sized("toner", "Standard")),
    product("candle", "Sandalwood candle", "Home", sized("candle", "Standard")),
    product("robe", "Spa robe", "Clothing", sized("robe"), ["White / L", "ROBE-WL", sampleItem("robe").price / 100]),
  ];

  const client = createFakeConvex([
    stockAccess({ lead: true, canManageProducts: true, canReadCost: true, canStartCount: true, canCount: true }),
    answer(api.commerce.stock.listProducts)(({ status, search = "" }) => products
      .filter((item) => item.product.status === (status ?? "active") && [item.product.name, ...item.variants.map(({ sku }) => sku)].some((text) => text?.toLowerCase().includes(search.toLowerCase())))
      .map((item) => ({ ...item.product, categoryName: CATEGORIES.find(({ _id }) => _id === item.product.categoryId)?.name }))),
    answer(api.commerce.stock.getProduct)(({ productId }) => products.find((item) => item.product._id === productId) ?? null),
    answer(api.commerce.stock.listCategories)(() => CATEGORIES),
  ], [
    write(api.commerce.stock.saveProduct)(({ name, categoryId, variants }) => {
      const category = CATEGORIES.find(({ _id }) => _id === categoryId)?.name ?? "General";
      const added = product(`new-${products.length}`, name, category, ...variants.map(({ label, sku, price }): [string, string | undefined, number] => [label, sku, price / 100]));
      products = [...products, added];
      return added.product._id;
    }),
  ]);

  return { client, role: "manager", start: "/admin/stock/products", pages: { "/admin/stock/products": stockPage(<StockProductsView />) } };
};
