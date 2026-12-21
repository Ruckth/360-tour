// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";

const state = vi.hoisted(() => ({
  tags: undefined as unknown,
  tagsError: false,
  lens: undefined as unknown,
  customerTags: undefined as unknown,
  archivedTags: [] as unknown[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  // useQueryStatus reads through useQueries, which reports a failed read as an Error.
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
    if (getFunctionName(query) === "pos/customerTags:listTags") return [key, state.tagsError ? new Error("offline") : (args as { archived?: boolean }).archived ? state.archivedTags : state.tags];
    if (getFunctionName(query) === "pos/customers:customerLens") return [key, state.lens];
    if (getFunctionName(query) === "pos/customerTags:customerTags") return [key, state.customerTags];
    return [key, undefined];
  })),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => null));
    return state.mutations.get(name);
  },
}));

import { colorFor, TAG_CAP_MESSAGE, TagPicker } from "@/components/admin/customers/TagPicker";
import { TagList } from "@/components/ui/tag-chip";
import { CustomerTagRow } from "@/components/admin/customers/CustomerTags";
import { ManageTags } from "@/components/admin/customers/ManageTags";

const customerId = "cust_1" as Id<"customers">;
const tag = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ _id: id, name, color: "rose", customers: 1, archived: false, mergingInto: null, ...extra });

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(state, { tags: [tag("t1", "Honeymoon"), tag("t2", "Sea view", { color: "blue" }), tag("t3", "Vegan", { color: "green" }), tag("t4", "Corp", { mergingInto: "Corporate" })], tagsError: false, lens: undefined, customerTags: undefined, archivedTags: [], mutations: new Map() });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mutation = (name: string) => {
  if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => null));
  return state.mutations.get(name)!;
};
const render = (props: Partial<Parameters<typeof TagPicker>[0]> = {}) => act(async () => root.render(createElement(TagPicker, { customerId, current: new Set(["t1"]), full: false, canCreate: false, ...props })));
const trigger = () => document.querySelector<HTMLButtonElement>("button[data-tag-add]")!;
const open = () => act(async () => { trigger().click(); });
const box = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const optionNames = () => options().map((option) => option.textContent);
const selectedOption = () => options().find((option) => option.getAttribute("aria-selected") === "true");
const press = (key: string) => act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), value);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});
const alertText = () => [...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent).join(" ");

describe("TagPicker", () => {
  it("is a combobox over the shared list: no tag already on the customer, none being merged away, focus in the box", async () => {
    await render();
    await open();
    expect(document.activeElement).toBe(box());
    expect(box().getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(box().getAttribute("aria-controls")!);
    expect(list?.getAttribute("role")).toBe("listbox");
    expect(optionNames()).toEqual(["Sea view", "Vegan"]);
    expect(box().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(document.body.textContent).toContain("Pick from the shared list.");
  });

  it("moves with the arrow keys (wrapping), filters as staff type, and adds the active tag on Enter", async () => {
    await render();
    await open();
    await press("ArrowDown");
    expect(selectedOption()?.textContent).toBe("Vegan");
    await press("ArrowDown");
    expect(selectedOption()?.textContent).toBe("Sea view");
    await press("ArrowUp");
    expect(selectedOption()?.textContent).toBe("Vegan");
    await press("End");
    expect(box().getAttribute("aria-activedescendant")).toBe(selectedOption()?.id);
    await type("SEA");
    expect(optionNames()).toEqual(["Sea view"]);
    await press("Enter");
    expect(mutation("pos/customerTags:addTag")).toHaveBeenCalledWith({ customerId, tagId: "t2" });
    // It stays open for the next tag, the box cleared, and says what happened.
    expect(box().value).toBe("");
    expect(document.activeElement).toBe(box());
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Added tag Sea view.");
  });

  it("offers Create only to staff who manage tags, with a tidy name and a colour, and never for a name that exists", async () => {
    await render();
    await open();
    await type("Late check-out");
    expect(optionNames()).toEqual([]);
    expect(document.body.textContent).toContain("No tag matches. Owners and managers add new tags.");
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render({ canCreate: true });
    await open();
    await type("  Late   check-out ");
    expect(optionNames()).toEqual(["Create “Late check-out”"]);
    await press("Enter");
    expect(mutation("pos/customerTags:createTag")).toHaveBeenCalledWith({ name: "Late check-out", color: colorFor("Late check-out"), customerId });
    await type("sea VIEW");
    expect(optionNames()).toEqual(["Sea view"]);
    await type("honeymoon");
    expect(optionNames()).toEqual([]);
    expect(document.body.textContent).toContain("That tag is already on this customer.");
    await type("x".repeat(33));
    expect(document.body.textContent).toContain("Keep tag names to 32 characters.");
  });

  it("never offers Create for an archived tag's name, and says where to restore it", async () => {
    state.archivedTags = [tag("t8", "Old promo", { archived: true })];
    await render({ canCreate: true });
    await open();
    await type("old PROMO");
    expect(optionNames()).toEqual([]);
    expect(document.body.textContent).toContain("“Old promo” is archived. Restore it in Manage tags.");
  });

  it("ignores Enter while an input method is composing", async () => {
    await render();
    await open();
    await act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true })); });
    expect(mutation("pos/customerTags:addTag")).not.toHaveBeenCalled();
    await press("Enter");
    expect(mutation("pos/customerTags:addTag")).toHaveBeenCalledWith({ customerId, tagId: "t2" });
  });

  it("explains the 20-tag cap instead of offering tags", async () => {
    await render({ full: true });
    await open();
    expect(document.body.textContent).toContain(TAG_CAP_MESSAGE);
    expect(document.querySelector('input[role="combobox"]')).toBeNull();
  });

  it("shows the server's refusal and keeps the box, and says when the list can't load", async () => {
    mutation("pos/customerTags:addTag").mockRejectedValueOnce(Object.assign(new Error("refused"), { data: { code: "tag_cap_customer", message: "A customer can have up to 20 tags. Remove one first." } }));
    await render();
    await open();
    await act(async () => { options()[0].click(); });
    expect(alertText()).toContain("A customer can have up to 20 tags. Remove one first.");
    expect(document.activeElement).toBe(box());
    await type("v");
    expect(alertText()).toBe("");
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    state.tagsError = true;
    await render();
    await open();
    expect(alertText()).toContain("Couldn't load tags.");
  });
});

describe("TagList", () => {
  it("shows two tags and +N naming the rest", async () => {
    const tags = [{ _id: "a", name: "Honeymoon", color: "rose" }, { _id: "b", name: "Sea view", color: "blue" }, { _id: "c", name: "Vegan", color: "green" }, { _id: "d", name: "Allergy", color: "amber" }] as const;
    await act(async () => root.render(createElement(TagList, { tags, max: 2 })));
    const items = [...document.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual(["Honeymoon", "Sea view", "+2 more: Vegan, Allergy"]);
    expect(document.querySelector("li[title]")?.getAttribute("title")).toBe("Vegan, Allergy");
  });
});

describe("CustomerTagRow", () => {
  const toast = { show: vi.fn(), dismiss: vi.fn(), current: null, busy: false, error: "", run: vi.fn() };
  const renderRow = (editable = true) => act(async () => root.render(createElement(CustomerTagRow, { customerId, editable, toast: toast as never })));
  const lens = (flags: Record<string, boolean>) => ({ tagsView: false, tagsEdit: false, tagsManage: false, ...flags });

  it("shows nothing without tagsView, and tags without × or + Tag for viewers who can't edit", async () => {
    state.customerTags = { tags: [{ _id: "t1", name: "Honeymoon", color: "rose", archived: false }], full: false };
    await renderRow();
    expect(document.body.textContent).toBe("");
    state.lens = lens({ tagsView: true });
    await renderRow();
    expect(document.body.textContent).toContain("Honeymoon");
    expect(document.querySelector('button[aria-label="Remove tag Honeymoon"]')).toBeNull();
    expect(trigger()).toBeNull();
  });

  it("removes a tag with Undo, marks archived ones, and an archived customer's tags are read-only", async () => {
    toast.show.mockReset();
    state.lens = lens({ tagsView: true, tagsEdit: true });
    state.customerTags = { tags: [{ _id: "t1", name: "Honeymoon", color: "rose", archived: false }, { _id: "t9", name: "Old promo", color: "grey", archived: true }], full: false };
    await renderRow();
    expect(document.body.textContent).toContain("Old promo (archived)");
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag Honeymoon"]')!.click(); });
    expect(mutation("pos/customerTags:removeTag")).toHaveBeenCalledWith({ customerId, tagId: "t1" });
    expect(toast.show).toHaveBeenCalledWith("Removed tag Honeymoon.", expect.objectContaining({ label: "Undo" }));
    expect(document.activeElement).toBe(trigger());
    await act(async () => { await toast.show.mock.calls[0][1].run(); });
    expect(mutation("pos/customerTags:addTag")).toHaveBeenCalledWith({ customerId, tagId: "t1" });
    await renderRow(false);
    expect(document.querySelector('button[aria-label^="Remove tag"]')).toBeNull();
    expect(trigger()).toBeNull();
  });
});

describe("ManageTags", () => {
  const renderPage = () => act(async () => root.render(createElement(ManageTags)));
  const field = (label: string) => [...document.querySelectorAll<HTMLInputElement>("input")].find((input) => input.labels?.[0]?.textContent === label)!;

  it("is for those who shape the list: front desk (tags to see and edit, PR 6) gets the refusal, not a read-only list", async () => {
    state.lens = { tagsView: true, tagsEdit: true, tagsManage: false };
    state.archivedTags = [tag("t8", "Old promo", { archived: true, customers: 4 })];
    await renderPage();
    expect(document.body.textContent).toContain("Your role can't open customer tags.");
    expect(document.body.textContent).not.toContain("Honeymoon");
    expect(document.body.textContent).not.toContain("Old promo");
    expect(document.body.textContent).not.toContain("New tag");
  });

  it("lists tags with counts for staff who manage tags", async () => {
    state.lens = { tagsView: true, tagsEdit: true, tagsManage: true };
    state.archivedTags = [tag("t8", "Old promo", { archived: true, customers: 4 })];
    await renderPage();
    expect(document.body.textContent).toContain("Honeymoon1 customer");
    expect(document.body.textContent).toContain("Merging into Corporate…");
    expect(document.body.textContent).toContain("Old promo (archived)4 customers");
  });

  it("adds a tag with a colour and restores an archived one for staff who manage tags", async () => {
    state.lens = { tagsView: true, tagsEdit: true, tagsManage: true };
    state.archivedTags = [tag("t8", "Old promo", { archived: true })];
    await renderPage();
    expect(document.body.textContent).toContain("5 of 300 tags used");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field("Name"), "Anniversary");
      field("Name").dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { document.querySelector<HTMLInputElement>('input[type="radio"][value="violet"]')!.click(); });
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "Add tag")!.click(); });
    expect(mutation("pos/customerTags:createTag")).toHaveBeenCalledWith({ name: "Anniversary", color: "violet" });
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "Restore Old promo")!.click(); });
    expect(mutation("pos/customerTags:restoreTag")).toHaveBeenCalledWith({ tagId: "t8" });
    // A tag being merged away offers no actions until it finishes.
    expect(document.querySelector('button[aria-label="Actions for tag Corp"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Actions for tag Honeymoon"]')).not.toBeNull();
  });
});
