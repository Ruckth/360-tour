import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { Field, PillChoice, initialArgs, stringArg, useReportRequest } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/** Invite a new person to the desk: their sign-in email, manager or cashier, and their branches. Nothing is sent. */
export function InviteTeammateForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [email, setEmail] = useState(stringArg(start, "email"));
  const [role, setRole] = useState<"manager" | "cashier" | null>(start.role === "manager" || start.role === "cashier" ? start.role : null);
  const [chosen, setChosen] = useState<readonly string[] | null>(Array.isArray(start.branch_ids) ? start.branch_ids.map(String) : null);
  const ids = { email: useId(), role: useId() };
  const branches = useQuery(api.branches.branches.list, {})?.filter((branch) => branch.state !== "archived");
  // With one branch there is nothing to choose.
  const selected = chosen ?? (branches?.length === 1 ? [branches[0]._id as string] : []);

  useReportRequest(/^\S+@\S+\.\S+$/.test(email.trim()) && role && selected.length
    ? { email: email.trim(), role, branch_ids: selected }
    : null, onChange);

  return (
    <div className="grid gap-4">
      <Field id={ids.email} label={t("rows.teamEmail")} hint={t("forms.invite.emailHint")}>
        <Input id={ids.email} type="email" value={email} onChange={(event) => setEmail(event.target.value)} aria-describedby={`${ids.email}-hint`} autoComplete="off" className="h-11" />
      </Field>
      <PillChoice
        name={ids.role}
        legend={t("rows.teamRole")}
        value={role}
        onChange={setRole}
        options={[{ value: "manager", label: t("values.choice.roleManager") }, { value: "cashier", label: t("values.choice.roleCashier") }]}
      />
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-sm font-medium leading-none">{t("rows.teamBranches")}</legend>
        {branches?.map((branch) => (
          <label key={branch._id} className="flex min-h-11 min-w-0 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-5 accent-primary"
              checked={selected.includes(branch._id)}
              onChange={(event) => setChosen(event.target.checked ? [...selected, branch._id] : selected.filter((id) => id !== branch._id))}
            />
            <span className="min-w-0 break-words">{branch.name}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
