import { describe, expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { isItsNight, isItsStay, listingOf, paidOnSite, type SiteStayOf } from "../../convex/shared/siteGuest";

const TODAY = "2030-01-05", NOW = Date.parse("2030-01-05T05:00:00Z"), source = "airbnb-link" as Id<"icalSources">;
const stay = (more: Partial<SiteStayOf> = {}): SiteStayOf => ({ site: "airbnb", sourceId: source, start: "2030-01-10", end: "2030-01-13", uid: "a", link: "https://site.example/A", ...more });
const listed = (start: string, end: string, more: { uid?: string; link?: string; ours?: { start: string; end: string }[] } = {}) => ({ start, end, uid: "a", link: "https://site.example/A", ...more });
const said = (of: SiteStayOf, ...calendar: ReturnType<typeof listed>[]) => listingOf(of, calendar, TODAY, NOW);

describe("what a site's calendar says of a guest's stay", () => {
  it("the same dates are the same stay, also under another id", () => {
    expect(said(stay(), listed("2030-01-10", "2030-01-13"))).toMatchObject({ is: "same" });
    expect(said(stay({ link: undefined }), listed("2030-01-10", "2030-01-13", { uid: "new", link: undefined }))).toMatchObject({ is: "same", uid: "new" });
  });
  it("other dates of the same reservation moved it, wherever they are", () => {
    expect(said(stay(), listed("2030-02-01", "2030-02-04"))).toEqual({ is: "moved", to: { start: "2030-02-01", end: "2030-02-04" } });
    expect(said(stay(), listed("2030-01-10", "2030-01-14"))).toEqual({ is: "moved", to: { start: "2030-01-10", end: "2030-01-14" } });
  });
  it("another reservation on its nights is somebody else, so the guest's own is gone", () => {
    expect(said(stay(), listed("2030-01-10", "2030-01-13", { uid: "b", link: "https://site.example/B" }))).toEqual({ is: "gone" });
    expect(said(stay())).toEqual({ is: "gone" });
  });
  it("a site that names no reservation may join its guests or cut them: while every night is there nothing changed", () => {
    const plain = stay({ link: undefined, uid: undefined }), range = (start: string, end: string) => listed(start, end, { uid: undefined, link: undefined });
    expect(said(plain, range("2030-01-08", "2030-01-20"))).toMatchObject({ is: "same" });
    expect(said(plain, range("2030-01-10", "2030-01-11"), range("2030-01-11", "2030-01-13"))).toMatchObject({ is: "same" });
    expect(said(plain, range("2030-01-10", "2030-01-12"))).toEqual({ is: "moved", to: { start: "2030-01-10", end: "2030-01-12" } });
    expect(said(plain, range("2030-01-20", "2030-01-22"))).toEqual({ is: "gone" });
  });
  it("nights the site only has from us say nothing about its own guest", () => {
    expect(said(stay({ link: undefined, uid: undefined }), listed("2030-01-10", "2030-01-13", { uid: undefined, link: undefined, ours: [{ start: "2030-01-10", end: "2030-01-13" }] }))).toEqual({ is: "gone" });
  });
  it("a stay that has begun keeps its first day when the site cuts off the days that passed, and one that ended is left alone", () => {
    expect(said(stay({ start: "2030-01-03" }), listed("2030-01-05", "2030-01-13"))).toMatchObject({ is: "same" });
    expect(said(stay({ start: "2030-01-03" }), listed("2030-01-05", "2030-01-15"))).toEqual({ is: "moved", to: { start: "2030-01-03", end: "2030-01-15" } });
    expect(said(stay({ start: "2030-01-01", end: "2030-01-04" }))).toMatchObject({ is: "same" });
  });
  it("once it was dropped only the same reservation brings it back", () => {
    const gone = stay({ ask: "gone" });
    expect(said(gone, listed("2030-01-10", "2030-01-13", { uid: "b", link: undefined }))).toEqual({ is: "gone" });
    expect(said(gone, listed("2030-01-10", "2030-01-13"))).toMatchObject({ is: "same" });
  });
});

describe("whose a night of the site is", () => {
  it("the booking's own on its dates there, before and after a move, and nobody's once staff kept the booking", () => {
    const night = (date: string, icalSourceId: string = source) => ({ date, icalSourceId });
    expect([night("2030-01-10"), night("2030-01-13"), night("2030-01-10", "other-link")].map((row) => isItsNight(stay(), row))).toEqual([true, false, false]);
    const moved = stay({ ask: "moved", to: { start: "2030-02-01", end: "2030-02-02" } });
    expect([night("2030-01-10"), night("2030-02-01")].map((row) => isItsNight(moved, row))).toEqual([true, true]);
    expect(isItsNight(stay({ kept: true }), night("2030-01-10"))).toBe(false);
    expect(isItsNight(undefined, night("2030-01-10"))).toBe(false);
  });
  it("only a stay of the same calendar that names no other reservation is its own", () => {
    const at = (more: object = {}) => ({ start: "2030-01-10", end: "2030-01-13", sourceId: source as string, ...more });
    expect(isItsStay(stay(), at())).toBe(true);
    expect(isItsStay(stay(), at({ link: "https://site.example/B" }))).toBe(false);
    expect(isItsStay(stay(), at({ sourceId: "other-link" }))).toBe(false);
    expect(isItsStay(stay({ ask: "gone" }), at())).toBe(false);
    expect(isItsStay(stay({ ask: "gone" }), at({ left: true }))).toBe(true);
  });
  it("the villa is paid there until staff keep a booking the site dropped", () => {
    expect(paidOnSite({ siteStay: stay() })).toBe("airbnb");
    expect(paidOnSite({ siteStay: stay({ kept: true }) })).toBeUndefined();
    expect(paidOnSite({})).toBeUndefined();
  });
});
