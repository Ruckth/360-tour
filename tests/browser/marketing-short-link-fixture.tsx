import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CouponQrDialog } from "@/components/admin/marketing/CouponQrDialog";
import { LinkEditor } from "@/components/admin/marketing/LinkEditor";
import type { CampaignRow, CouponDetail } from "@/components/admin/marketing/types";
import { Button } from "@/components/ui/button";
import { unsafeHref } from "@/platform/href";
import { layoutMode } from "./layout/fixture-mode";
import "@/app.css";

/*
 * Marketing's short-link field, which puts the site's address before the slug: a new link's editor,
 * and a coupon's QR card setup (Open the QR card). Query parameters:
 *   theme=dark   dark app theme
 * With ?layout the site's address is a long custom domain, so its prefix has to end in an ellipsis.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const origin = layoutMode ? "https://reservations.auraliscoveretreat-wellness-sanctuary.com" : "https://auraliscove.co";
const audit = { createdAt: 0, updatedAt: 0, updatedByEmail: "narin@auraliscove.co" };
const campaigns: CampaignRow[] = [
  { _id: "campaign1" as Id<"marketingCampaigns">, _creationTime: 0, name: "Songkran spa week", source: "instagram", medium: "social", status: "active", ...audit, linkCount: 0, couponCount: 1, opens: 0, countsCapped: false },
];
const coupon = {
  _id: "coupon1" as Id<"coupons">, _creationTime: 0, code: "SPA20", campaignId: campaigns[0]!._id, status: "active", currentVersion: 1, used: 0, discountGranted: 0, ...audit,
  rules: { scope: "services" }, versions: [], links: [], redemptions: [],
} as unknown as CouponDetail;
const actions = {
  checkSlug: async ({ slug }: { slug: string }) => ({ ok: true as const, slug }),
  saveLink: async () => "link1" as Id<"marketingLinks">,
  setLinkStatus: async () => null,
  saveCampaign: async () => campaigns[0]!._id,
};
const noop = () => {};

function Page() {
  const [qr, setQr] = useState(false);
  return (
    <main className="mx-auto grid max-w-xl gap-6 p-4">
      <LinkEditor
        links={[]} campaigns={campaigns} coupons={[]} properties={[]} origin={origin} today="2026-11-09"
        campaignsHref={unsafeHref("/admin/marketing/campaigns")} actions={actions}
        onDone={noop} onCancel={noop} onDuplicate={noop}
      />
      <Button type="button" variant="outline" className="justify-self-start" onClick={() => setQr(true)}>Open the QR card</Button>
      <CouponQrDialog
        open={qr} onClose={() => setQr(false)} coupon={coupon} campaigns={campaigns} properties={[]} origin={origin}
        brand="Auralis Cove" today="2026-11-09" actions={actions} canCreateCampaign
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <Page />
  </ConfirmProvider>,
);
