import { expect, it } from "vitest";
import { preconnectLinks } from "@/start-app/preconnect";

const key = (host: string, kind = "live") => `pk_${kind}_${btoa(`${host}$`)}`;
const hrefs = (convexUrl: string | undefined, clerkKey: string | undefined) => preconnectLinks({ convexUrl, clerkKey }).map((link) => link.href);

it("connects to the sign-in and database addresses the settings name", () => {
  expect(preconnectLinks({ convexUrl: "https://happy-animal-1.convex.example/", clerkKey: key("clerk.example.com") })).toEqual([
    { rel: "preconnect", href: "https://clerk.example.com", crossOrigin: "anonymous" },
    { rel: "preconnect", href: "https://happy-animal-1.convex.example", crossOrigin: "anonymous" },
  ]);
  expect(hrefs("http://127.0.0.1:3210", key("calm-owl-1.accounts.example", "test"))).toEqual(["https://calm-owl-1.accounts.example", "http://127.0.0.1:3210"]);
});

it("leaves out an address that is missing or not one", () => {
  expect(hrefs(undefined, undefined)).toEqual([]);
  expect(hrefs("", "")).toEqual([]);
  expect(hrefs("not an address", "pk_live_%%%")).toEqual([]);
  // Only a host: nothing in a key can become a path or another scheme.
  expect(hrefs(undefined, `pk_live_${btoa("evil.example/path$")}`)).toEqual([]);
  expect(hrefs(undefined, `sk_live_${btoa("clerk.example.com$")}`)).toEqual([]);
});
