import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useCallback, useMemo, useRef, useState } from "react";
import { withAccess, type Person } from "./people";

type GrantId = Person["grantId"];
type Villas = Person["registrationPropertyIds"];
export type ListChange = { access: CustomerPermission[] | null; villas?: Villas; confirmTill?: boolean };
type Line = { tail: Promise<void>; revision: number; waiting: number; failed: boolean };

/** A change that never went out because the one before it failed. */
class Skipped extends Error {}

/**
 * Saves switches as they are tapped. Each shows at once; changes to one person go out one after the other,
 * each on the revision the last one returned, so quick taps never refuse each other. When one fails, those
 * behind it are dropped and the screen goes back to what is saved.
 */
export function usePersonLists(people: readonly Person[] | undefined) {
  const setPerson = useMutation(api.visits.access.setPerson);
  const [drafts, setDrafts] = useState<ReadonlyMap<GrantId, ListChange>>(() => new Map());
  const lines = useRef(new Map<GrantId, Line>());

  const shown = useMemo(() => people?.map((person) => {
    const draft = drafts.get(person.grantId);
    return draft ? withAccess(person, draft.access, draft.villas) : person;
  }), [people, drafts]);

  /** True once saved; false when an earlier change failed first. Throws the server's refusal. */
  const save = useCallback(async (person: Pick<Person, "grantId" | "revision">, change: ListChange): Promise<boolean> => {
    const id = person.grantId;
    const line = lines.current.get(id) ?? { tail: Promise.resolve(), revision: 0, waiting: 0, failed: false };
    lines.current.set(id, line);
    if (line.waiting === 0) {
      line.failed = false;
      line.revision = Math.max(line.revision, person.revision);
    }
    line.waiting += 1;
    setDrafts((now) => new Map(now).set(id, { ...change, villas: change.villas ?? now.get(id)?.villas }));
    const task = line.tail.then(async () => {
      if (line.failed) throw new Skipped();
      const saved = await setPerson({
        grantId: id, expectedRevision: line.revision, access: change.access,
        ...(change.villas ? { registrationPropertyIds: change.villas } : {}), ...(change.confirmTill ? { confirmTill: true } : {}),
      });
      line.revision = saved.revision;
    });
    line.tail = task.catch(() => { line.failed = true; });
    try {
      await task;
      return true;
    } catch (error) {
      if (error instanceof Skipped) return false;
      throw error;
    } finally {
      line.waiting -= 1;
      if (line.waiting === 0) setDrafts((now) => {
        const next = new Map(now);
        next.delete(id);
        return next;
      });
    }
  }, [setPerson]);

  return { people: shown, save };
}
