import type { ReactNode } from "react";
import { AdminApprovalsProvider } from "@/components/admin/AdminApprovals";
import { AdminRail, AdminTabBar } from "@/components/admin/AdminNav";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { EMAIL } from "../scenes/people";

/** The way there: the app's own sidebar, rail and phone menu around the pages the guide passes through. */
export function Way({ children }: { children: ReactNode }) {
  return (
    <AdminApprovalsProvider>
      <SidebarProvider className="min-h-dvh bg-background [--admin-tab-bar:3.8125rem] md:[--admin-tab-bar:0px]">
        <AdminSidebar userEmail={EMAIL} />
        <AdminRail />
        <SidebarInset className="min-h-0 min-w-0">
          {children}
          <AdminTabBar />
        </SidebarInset>
      </SidebarProvider>
    </AdminApprovalsProvider>
  );
}
