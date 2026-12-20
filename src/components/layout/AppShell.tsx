import { Bell, ChevronRight, ChevronsUpDown, FolderClosed, LayoutList, LogOut, Settings } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/data/badges";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { BrandMark, Wordmark } from "@/components/layout/Brand";
import { AppLink, useCurrentPath } from "@/components/nav/AppLink";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { useMe, useSession } from "@/features/auth/session";
import { NotificationBell } from "@/features/notifications/NotificationBell";
import { useNotifications } from "@/features/notifications/useNotifications";
import { API_MODE } from "@/lib/api";
import { firmRoleLabel } from "@/lib/format";
import { breadcrumbsFor, pathFor } from "@/lib/nav";

function AppSidebar({ onSignOut }: { onSignOut: () => void }) {
  const me = useMe();
  const path = useCurrentPath();
  const { unread } = useNotifications();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="border-b">
        <div className="flex items-center gap-2.5 px-1 py-1.5">
          <BrandMark className="size-8" />
          <div className="min-w-0 group-data-[collapsible=icon]:hidden">
            <Wordmark className="block leading-none" />
            <span className="mt-1 block truncate text-xs text-muted-foreground">
              {me.firm.name}
            </span>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={path === pathFor({ to: "dashboard" })}
                  tooltip="All cases"
                >
                  <AppLink dest={{ to: "dashboard" }}>
                    <LayoutList aria-hidden />
                    <span>All cases</span>
                  </AppLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={path === pathFor({ to: "notifications" })}
                  tooltip="Notifications"
                >
                  <AppLink dest={{ to: "notifications" }}>
                    <Bell aria-hidden />
                    <span>Notifications</span>
                  </AppLink>
                </SidebarMenuButton>
                {unread > 0 ? <SidebarMenuBadge aria-label={`${unread} unread`}>{unread}</SidebarMenuBadge> : null}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={path === pathFor({ to: "settings" })} tooltip="Settings">
                  <AppLink dest={{ to: "settings" }}>
                    <Settings aria-hidden />
                    <span>Settings</span>
                  </AppLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>My cases</SidebarGroupLabel>
          <SidebarGroupContent>
            {me.case_memberships.length === 0 ? (
              <p className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground group-data-[collapsible=icon]:hidden">
                You are not a member of any case yet.
              </p>
            ) : (
              <SidebarMenu>
                {me.case_memberships.map((membership) => (
                  <SidebarMenuItem key={membership.id}>
                    <SidebarMenuButton
                      asChild
                      size="lg"
                      isActive={path.startsWith(`/cases/${membership.case_id}/`)}
                      tooltip={membership.case_name}
                    >
                      <AppLink dest={{ to: "case", caseId: membership.case_id, tab: "workspace" }}>
                        <FolderClosed aria-hidden />
                        <span className="grid min-w-0 leading-tight">
                          <span className="truncate">{membership.case_name}</span>
                          <span className="truncate font-mono text-[0.6875rem] text-muted-foreground">
                            {membership.external_ref}
                          </span>
                        </span>
                      </AppLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t">
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" aria-label="Account menu">
                  <UserAvatar name={me.user.display_name} />
                  <span className="grid min-w-0 flex-1 text-left leading-tight">
                    <span className="truncate text-sm font-medium">{me.user.display_name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {firmRoleLabel(me.firm.firm_role)}
                    </span>
                  </span>
                  <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" aria-hidden />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-60">
                <DropdownMenuLabel className="font-normal">
                  <span className="block text-sm font-medium">{me.user.display_name}</span>
                  {me.user.email ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {me.user.email}
                    </span>
                  ) : null}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <AppLink dest={{ to: "settings" }}>
                    <Settings aria-hidden /> Settings
                  </AppLink>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onSignOut}>
                  <LogOut aria-hidden /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** Firm level, then the case, then the section: where the reader is. */
function Breadcrumbs() {
  const me = useMe();
  const path = useCurrentPath();
  const trail = breadcrumbsFor(path, me.case_memberships);
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-1 text-sm">
        {trail.map((crumb, index) => {
          const last = index === trail.length - 1;
          return (
            <li
              key={`${index}-${crumb.label}`}
              className={last ? "flex min-w-0 items-center gap-1" : "hidden min-w-0 items-center gap-1 sm:flex"}
            >
              {index > 0 ? <ChevronRight className="hidden size-3.5 shrink-0 text-muted-foreground sm:block" aria-hidden /> : null}
              {crumb.dest && !last ? (
                <AppLink dest={crumb.dest} className="truncate text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                  {crumb.label}
                </AppLink>
              ) : (
                <span aria-current={last ? "page" : undefined} className="truncate font-medium text-foreground">
                  {crumb.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The authenticated frame: sidebar (firm, cases, current user) and a slim top bar. */
export function AppShell({ children }: { children: ReactNode }) {
  const { logout } = useSession();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    try {
      await logout();
      toast.success("You have been signed out.");
    } catch {
      // The local session is cleared either way; the guard returns to the sign-in screen.
    } finally {
      setSigningOut(false);
      setConfirmOpen(false);
    }
  }

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full">
        <AppSidebar onSignOut={() => setConfirmOpen(true)} />
        <SidebarInset className="min-w-0 bg-background">
          <div className="flex h-12 shrink-0 items-center gap-3 border-b bg-background/90 px-3">
            <SidebarTrigger aria-label="Toggle sidebar" />
            <Breadcrumbs />
            <NotificationBell />
            {API_MODE === "mock" ? (
              <span className="shrink-0 rounded-full border border-dashed px-2.5 py-0.5 text-xs text-muted-foreground">
                Sample data
              </span>
            ) : null}
          </div>
          <div className="flex-1">{children}</div>
        </SidebarInset>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Sign out of Vaidh?"
        description="You will need your email and password to sign in again."
        confirmLabel="Sign out"
        pending={signingOut}
        onConfirm={() => void signOut()}
      />
    </SidebarProvider>
  );
}
