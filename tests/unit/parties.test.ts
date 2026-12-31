// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { PartyCount, PartyList } from "@/components/admin/PartyList";
import examples from "libphonenumber-js/examples.mobile.json";
import { getCountryCallingCode, type CountryCode } from "libphonenumber-js/min";
import { normalizeGuestPhone } from "convex/shared/phone";
import { cameTogether, oddPhone, partiesOf, type PartyEntry } from "@/lib/admin/parties";
import { act } from "../support/checkout-act";

/* Three villas for one wedding, or two massages side by side, read as one party. It is only a mark on the calendar. */

const stay = (id: string, phone: string | undefined, from: string, to: string, order = 0): PartyEntry => ({ id, phone, from, to, order });
const PHONE = "0812345678";

it("joins overlapping bookings under one phone, however the number was typed, and numbers them in order", () => {
  const parties = partiesOf([
    stay("c", "+66 81 234 5678", "2027-02-03", "2027-02-06"),
    stay("a", PHONE, "2027-02-01", "2027-02-04", 1),
    stay("b", "081-234-5678", "2027-02-01", "2027-02-04", 2),
  ]);
  expect(["a", "b", "c"].map((id) => [parties.get(id)?.index, parties.get(id)?.size])).toEqual([[1, 3], [2, 3], [3, 3]]);
  expect(parties.get("c")?.ids).toEqual(["a", "b", "c"]);
});

it("leaves apart a return visit, the day someone leaves, and another number", () => {
  const parties = partiesOf([
    stay("a", PHONE, "2027-02-01", "2027-02-04"),
    stay("next", PHONE, "2027-02-04", "2027-02-06"),
    stay("later", PHONE, "2027-03-01", "2027-03-02"),
    stay("other", "0898765432", "2027-02-01", "2027-02-04"),
  ]);
  expect(parties.size).toBe(0);
});

it("reads every number it doesn't call odd as the full phone rules do, and leaves the rest to them", () => {
  const forms = Object.entries(examples).flatMap(([country, national]) => {
    const code = getCountryCallingCode(country as CountryCode);
    return [`+${code}${national}`, `+${code} ${national.slice(0, 3)}-${national.slice(3)}`, `+${code} (0)${national}`, `+${code}0${national}`, `00${code}${national}`, `${code}${national}`];
  }).concat("081 234 5678", "0812345678", "02 123 4567", "+66 81 234 5678 ext 9", "+6681234567890123", "call me", "+99 12 345 678");
  for (const phone of forms) {
    const written = normalizeGuestPhone(phone) ?? phone;
    const joined = partiesOf([stay("a", phone, "2027-02-01", "2027-02-02"), stay("b", written, "2027-02-01", "2027-02-02")], oddPhone(phone) || oddPhone(written) ? normalizeGuestPhone : undefined);
    if (written.replace(/\D/g, "").length >= 8) expect(joined.size, phone).toBe(2);
  }
  expect(["+66812345678", "081-234-5678", "+447400123456", "+12015550123", undefined, "-"].map(oddPhone)).toEqual(Array(6).fill(false));
});

it("joins nothing on a hidden, short or placeholder number", () => {
  for (const phone of [undefined, "", "-", "1234", "0000000000", "+66 99 999 9999"]) {
    expect(partiesOf([stay("a", phone, "2027-02-01", "2027-02-02"), stay("b", phone, "2027-02-01", "2027-02-02")]).size, phone).toBe(0);
  }
});

it("gives two parties on one calendar two colours", () => {
  const parties = partiesOf(["a", "b"].map((id) => stay(id, PHONE, "2027-02-01", "2027-02-02"))
    .concat(["c", "d"].map((id) => stay(id, "0898765432", "2027-02-01", "2027-02-02"))));
  expect(parties.get("a")?.color).not.toBe(parties.get("c")?.color);
});

describe("people who came together", () => {
  const DAY = ["2027-02-01", "2027-02-02"] as const, OTHER = "0898765432";
  const visit = (id: string, start: number, mark?: string, phone?: string): PartyEntry => ({ ...stay(id, phone, ...DAY, start), mark });
  const withWhom = (entries: PartyEntry[]) => Object.fromEntries(entries.map(({ id }) => [id, cameTogether(id, entries, partiesOf(entries)).join("")]));

  it("are those with one mark and one start, whatever their numbers; moved apart they are not", () => {
    const pair = [visit("a", 10, "m", PHONE), visit("b", 10, "m", OTHER)];
    expect(withWhom(pair)).toEqual({ a: "b", b: "a" });
    expect(partiesOf(pair).get("b")).toMatchObject({ index: 2, size: 2, samePhone: false });
    const apart = [pair[0], { ...pair[1], order: 12 }];
    expect(withWhom(apart)).toEqual({ a: "", b: "" });
    expect(partiesOf(apart).size).toBe(0);
    expect(withWhom([visit("a", 10, "m"), visit("b", 10, "n")])).toEqual({ a: "", b: "" });
  });
  it("without a mark are those with one phone number and one start, as before", () => {
    expect(withWhom([visit("a", 10, undefined, PHONE), visit("b", 10, undefined, PHONE), visit("later", 12, undefined, PHONE), visit("x", 10, undefined, OTHER)]))
      .toEqual({ a: "b", b: "a", later: "", x: "" });
  });
  it("stay two pairs under one number, also with somebody who has no mark", () => {
    const two = [visit("a", 10, "m", PHONE), visit("b", 10, "m"), visit("c", 10, "n", PHONE), visit("d", 10, "n")];
    expect(withWhom(two)).toEqual({ a: "b", b: "a", c: "d", d: "c" });
    // One family of four under one number, each still knows whom they came with.
    expect(partiesOf(two).get("d")).toMatchObject({ size: 4, samePhone: true });
    expect(withWhom([...two, visit("e", 10, undefined, PHONE)])).toEqual({ a: "be", b: "ae", c: "d", d: "c", e: "ab" });
  });
});

it("writes the place in the party, and lists each booking with what it still owes", async () => {
  const party = partiesOf([stay("a", PHONE, "2027-02-01", "2027-02-02", 1), stay("b", PHONE, "2027-02-01", "2027-02-02", 2)]).get("a")!;
  const onOpen = vi.fn(), node = document.body.appendChild(document.createElement("div")), root = createRoot(node);
  const members = [{ id: "a", name: "Dana", detail: "Villa One", owes: "Paid" }, { id: "b", name: "Nok", detail: "Villa Two", owes: "฿1,200 due" }];
  await act(async () => root.render(createElement("div", null, createElement(PartyCount, { party }), createElement(PartyList, { party, members, current: "a", onOpen }))));
  expect(node.querySelector("[data-party]")?.textContent).toBe("1 of 2");
  const section = node.querySelector('section[aria-label="Same phone number"]')!;
  expect([...section.querySelectorAll("li")].map((row) => row.textContent)).toEqual(["1 of 2 · DanaVilla OnePaid", "2 of 2 · NokVilla Two฿1,200 due"]);
  const [mine, theirs] = [...section.querySelectorAll("button")];
  expect(mine.disabled).toBe(true);
  await act(async () => theirs.click());
  expect(onOpen).toHaveBeenCalledWith("b");
  await act(async () => root.unmount());
  node.remove();
});
