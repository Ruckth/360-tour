import { UserButton, useClerk } from "@clerk/tanstack-react-start";
import { LogOut } from "lucide-react";
import { useEffect, type ComponentProps } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useSignOutGate } from "@/components/admin/sign-out-payments";
import { releaseSession } from "@/lib/react/held-session";
import { useStaffAccess } from "@/components/admin/staff-access";
import { unsent as files, useUnsentCount } from "../unsent";

type Props = ComponentProps<typeof UserButton>;

/**
 * The account button of the admin's sidebar: Clerk's, with our own "Sign out". It lets go of the page first (a
 * sign-in that ends by itself keeps it, see held-session), and while photos or files are not saved yet it asks
 * and then empties them.
 */
export function AccountButton({ appearance, ...props }: Props) {
  const owner = useStaffAccess().email;
  const unsent = useUnsentCount();
  useEffect(() => { if (owner) files.claim(owner); }, [owner]);
  const confirm = useConfirm();
  const clerk = useClerk();
  const gate = useSignOutGate();
  async function leave() {
    const agreed = !unsent || await confirm({
      title: unsent === 1 ? "1 photo or file is not saved yet" : `${unsent} photos or files are not saved yet`,
      description: "Signing out throws them away.", confirmLabel: "Sign out", destructive: true,
    });
    if (!agreed) return;
    await gate.guard(() => {
      if (unsent) files.empty();
      releaseSession();
      void clerk.signOut({ redirectUrl: "/admin" });
    });
  }
  // Clerk's own "Sign out" would do neither, so it is hidden.
  const elements = { ...appearance?.elements as Record<string, unknown>, userButtonPopoverActionButton__signOut: { display: "none" }, userButtonPopoverActionButton__signOutAll: { display: "none" } };
  return (
    <>
    {gate.dialog}
    <UserButton {...props} appearance={{ ...appearance, elements }}>
      <UserButton.MenuItems>
        <UserButton.Action label="Sign out" labelIcon={<LogOut aria-hidden className="size-4" />} onClick={() => void leave()} />
      </UserButton.MenuItems>
    </UserButton>
    </>
  );
}
