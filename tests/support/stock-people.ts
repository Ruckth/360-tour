/**
 * The people of the Stock fixtures. Everyone but the owner is a manager, so everyone has Today; each holds the one
 * stock role they are named after at both branches. `none` has no stock role.
 */
export const STOCK_PEOPLE = {
  owner: "narin@example.com", lead: "ploy@example.com", receiver: "nok@example.com", requester: "fern@example.com",
  approver: "anan@example.com", buyer: "kwan@example.com", none: "beam@example.com",
} as const;
export type StockPerson = keyof typeof STOCK_PEOPLE;
/**
 * `day`: one day at the resort, everything the Stock pages can show waiting to be done.
 * `stocktake`: 100 items in stock and no count open. `empty`: people and branches, no products.
 * `lot-recount`: `day`, with the lot-tracked Jasmine body lotion flagged "Needs recount".
 */
export type StockScenario = "day" | "stocktake" | "empty" | "lot-recount";
