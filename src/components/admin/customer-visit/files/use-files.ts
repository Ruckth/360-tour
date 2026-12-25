import { useAuth } from "@clerk/tanstack-react-start";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { type CustomerPermission } from "convex/shared/customerPermissions";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { activityByKey, PRESET_ACTIVITIES } from "convex/shared/visitActivities";
import { staffDate, staffTime } from "@/shared/format/dates";

export type CustomerFile = FunctionReturnType<typeof api.visits.files.list>["page"][number];

export const ANGLES = [
  { id: "front", label: "Front" }, { id: "back", label: "Back" }, { id: "left", label: "Left side" }, { id: "right", label: "Right side" }, { id: "close", label: "Close up" },
] as const;
export type Angle = (typeof ANGLES)[number]["id"];
export const angleLabel = (angle: string | null) => ANGLES.find(item => item.id === angle)?.label;

export const areaName = (area: string) => PRESET_ACTIVITIES.some(item => item.key === area)
  ? activityByKey(PRESET_ACTIVITIES, area).name : area.charAt(0).toUpperCase() + area.slice(1);

export const KIND_LABELS: Record<CustomerFile["kind"], string> = { photo: "Photo", scan: "Body scan", lab: "Blood test", document: "Paper", signature: "Signature" };
/** What a file is called on screen. A typed name can say something private, so it stays out of labels and titles. */
export const fileTitle = (file: CustomerFile) => file.kind === "photo" && file.angle ? `${angleLabel(file.angle)} photo` : KIND_LABELS[file.kind];

const SWITCHES = CUSTOMER_PERMISSION_GROUPS.flatMap(group => group.permissions);
/** "Who can open it", in the words of the permission lists. */
export const whoOpens = (needs: readonly string[]) => `People with ${needs.map(need => `“${SWITCHES.find(item => item.key === need)?.label ?? need}”`).join(" and ")}${needs.includes("healthSee") ? ", while the customer agrees to health records" : ""}`;

export const fileDay = (at: number) => staffDate(at);
export const fileTime = staffTime;

/**
 * Opening a customer's photos and health papers is written down before the list may answer with them.
 * `ready` once that is done.
 */
export function useOpenedFiles(customerId: Id<"customers">, permissions: readonly CustomerPermission[], attempt = 0) {
  const openPhotos = useMutation(api.visits.files.open);
  const openHealth = useMutation(api.visits.health.open);
  const [opened, setOpened] = useState<{ key: string; failed: boolean }>();
  const photos = permissions.includes("photoSee");
  // Switched off, the server refuses the opening and lists no health paper: don't ask.
  const healthOn = useStaffAccess().customerSwitches?.health === true;
  const health = healthOn && permissions.includes("healthSee");
  const key = `${customerId}:${photos}:${health}:${attempt}`;
  useEffect(() => {
    let current = true;
    Promise.all([
      photos ? openPhotos({ customerId }) : null,
      // Refused (the switch just changed): health papers are then simply not listed.
      health ? openHealth({ customerId }).catch(() => null) : null,
    ]).then(() => { if (current) setOpened({ key, failed: false }); }, () => { if (current) setOpened({ key, failed: true }); });
    return () => { current = false; };
  }, [key, customerId, photos, health, openPhotos, openHealth]);
  return { ready: opened?.key === key && !opened.failed, failed: opened?.key === key && opened.failed };
}

/**
 * The picture or paper itself, fetched with this person's token and shown from the browser's memory. There
 * is no address that works without the token. Fetched when `active`, forgotten when it leaves the screen.
 */
export function useFileUrl(fileId: Id<"customerFiles"> | null, size: "thumb" | "full", active = true) {
  const { getToken } = useAuth();
  const token = useRef(getToken);
  useEffect(() => { token.current = getToken; }, [getToken]);
  const [state, setState] = useState<{ key: string; url?: string; failed?: boolean }>();
  const key = `${fileId}:${size}`;
  useEffect(() => {
    if (!fileId || !active) return;
    const controller = new AbortController();
    let url: string | undefined;
    void (async () => {
      try {
        const signed = await token.current({ template: "convex" });
        const response = await fetch(`/api/customer-file/${fileId}?size=${size}`, {
          headers: signed ? { authorization: `Bearer ${signed}` } : {}, signal: controller.signal, cache: "no-store",
        });
        if (!response.ok) throw new Error("unavailable");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setState({ key, url });
      } catch {
        if (!controller.signal.aborted) setState({ key, failed: true });
      }
    })();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      setState(undefined);
    };
  }, [fileId, size, active, key]);
  return state?.key === key ? { url: state.url, failed: !!state.failed } : { url: undefined, failed: false };
}

/** True once the element has come near the screen, so a long list only fetches what is looked at. */
export function useSeen<T extends Element>() {
  const [node, setNode] = useState<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!node || seen) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setSeen(true); }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, seen]);
  return { ref: setNode, seen };
}
