import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { DEFAULT_CASHIER_RULES, STAFF_INVITATION_TTL_MS } from "convex/shared/staffTypes";
import { HowTo } from "@/components/admin/how-to/HowTo";
import { TeamSettings } from "@/components/admin/TeamSettings";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { COLLEAGUE, daysAgo, EMAIL, sampleBranch, sampleOtherBranch } from "../sample/resort";
import type { SceneMaker } from "./scene";

/** Settings › Team as the owner sees it: two people at the desk and one invitation with a misspelled address. */
type Person = FunctionReturnType<typeof api.auth.staffAccess.listPeople>[number];
type Role = NonNullable<Person["role"]>;

const person = (email: string, role: Role, claimed: boolean): Person => {
  const made = daysAgo(claimed ? 90 : 2);
  return {
    email, role, branchIds: role === "owner" ? [] : [sampleBranch().id], registrationPropertyIds: undefined, separateMarketingAccount: false, marketingGrant: null,
    staffGrant: { id: `gstaffgrant-${email}` as Id<"staffGrants">, revision: 0, role, claimed, expired: false, expiresAt: claimed ? null : made + STAFF_INVITATION_TTL_MS, updatedAt: made },
  };
};

function Team() {
  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-5 px-4 py-4 sm:px-6 sm:py-6">
      {/* As on the real page. In the frame this is nothing: no guide inside a guide. */}
      <div className="flex justify-end empty:hidden"><HowTo page="/admin/settings?tab=team" /></div>
      <TeamSettings />
    </div>
  );
}

export const settingsTeam: SceneMaker = () => {
  let people = [person(EMAIL, "owner", true), person(COLLEAGUE.mali, "cashier", true), person("narni@example.com", "cashier", false)];
  const branches = [sampleBranch(), sampleOtherBranch()].map(({ id, name, key, slug, state }) => ({
    _id: id, _creationTime: 0, name, key, slug, state,
  }) as FunctionReturnType<typeof api.branches.branches.list>[number]);
  const client = createFakeConvex([
    answer(api.auth.staffAccess.listPeople)(() => people),
    answer(api.branches.branches.list)(() => branches),
    answer(api.catalog.properties.adminList)(() => []),
    answer(api.settings.cashierRules.getCashierRules)(() => ({ ...DEFAULT_CASHIER_RULES, revision: 0 })),
  ], [
    write(api.auth.staffAccess.setGrant)(({ email, role, branchIds }) => {
      const others = people.filter((each) => each.email !== email);
      people = role ? [...others, { ...person(email, role, false), branchIds, staffGrant: { ...person(email, role, false).staffGrant!, expiresAt: Date.now() + STAFF_INVITATION_TTL_MS } }] : others;
      return role ? person(email, role, false).staffGrant!.id : null;
    }),
  ]);
  return { client, role: "owner", start: "/admin/settings?tab=team", pages: { "/admin/settings": <Team /> } };
};
