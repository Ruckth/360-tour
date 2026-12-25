import { UserButton, useClerk } from "@clerk/tanstack-react-start";
import { LogOut } from "lucide-react";
import { useEffect, type ComponentProps } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useStaffAccess } from "@/components/admin/staff-access";
import { unsent as files, useUnsentCount } from "../unsent";

type Props = ComponentProps<typeof UserButton>;

/**
 * The account button of the admin's sidebar. While photos or files are not saved yet, signing out asks
 * first and then empties them; otherwise it is Clerk's own button, unchanged.
 */
export function AccountButton(props: Props) {
  const owner = useStaffAccess().email;
  const unsent = useUnsentCount();
  useEffect(() => { if (owner) files.claim(owner); }, [owner]);
  return unsent ? <Guarded {...props} unsent={unsent} /> : <UserButton {...props} />;
}

function Guarded({ unsent, appearance, ...props }: Props & { unsent: number }) {
  const confirm = useConfirm();
  const clerk = useClerk();
  async function leave() {
    const agreed = await confirm({
      title: unsent === 1 ? "1 photo or file is not saved yet" : `${unsent} photos or files are not saved yet`,
      description: "Signing out throws them away.", confirmLabel: "Sign out", destructive: true,
    });
    if (!agreed) return;
    files.empty();
    await clerk.signOut({ redirectUrl: "/admin" });
  }
  // Clerk's own "Sign out" would not ask, so it is hidden while something waits.
  const elements = { ...appearance?.elements as Record<string, unknown>, userButtonPopoverActionButton__signOut: { display: "none" }, userButtonPopoverActionButton__signOutAll: { display: "none" } };
  return (
    <UserButton {...props} appearance={{ ...appearance, elements }}>
      <UserButton.MenuItems>
        <UserButton.Action label="Sign out" labelIcon={<LogOut aria-hidden className="size-4" />} onClick={() => void leave()} />
      </UserButton.MenuItems>
    </UserButton>
  );
}
