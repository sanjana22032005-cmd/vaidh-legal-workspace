import { Bell, ChevronRight, ChevronsUpDown, FolderClosed, LayoutList, LogOut, Settings } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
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
  useSidebar,
} from "@/components/ui/sidebar";
import { useMe, useSession } from "@/features/auth/session";
import { NotificationBell } from "@/features/notifications/NotificationBell";
import { useNotifications } from "@/features/notifications/useNotifications";
import { API_MODE } from "@/lib/api";
import { firmRoleLabel } from "@/lib/format";
import { breadcrumbsFor, pathFor } from "@/lib/nav";
import { cn } from "@/lib/utils";

function AppSidebar({ onSignOut }: { onSignOut: () => void }) {
  const me = useMe();
  const path = useCurrentPath();
  const { unread } = useNotifications();
  const { isMobile, setOpenMobile } = useSidebar();

  // On a phone the sidebar is a drawer over the page: close it once a link has been followed.
  useEffect(() => {
    if (isMobile) setOpenMobile(false);
  }, [path, isMobile, setOpenMobile]);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-12 justify-center border-b border-sidebar-border py-0">
        <AppLink
          dest={{ to: "dashboard" }}
          className="flex items-center gap-2.5 rounded-md px-1 outline-sidebar-ring group-data-[collapsible=icon]:px-0"
        >
          <BrandMark tone="inverse" className="size-7" />
          <div className="min-w-0 group-data-[collapsible=icon]:hidden">
            <Wordmark className="block text-lg leading-none text-sidebar-accent-foreground" />
            <span className="mt-0.5 block truncate text-[0.6875rem] leading-tight text-sidebar-muted">{me.firm.name}</span>
          </div>
          <span className="sr-only">All cases</span>
        </AppLink>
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
                {unread > 0 ? (
                  <SidebarMenuBadge aria-label={`${unread} unread`} className="bg-brass text-paper peer-hover/menu-button:text-paper peer-data-[active=true]/menu-button:text-paper">
                    {unread}
                  </SidebarMenuBadge>
                ) : null}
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
              <p className="px-2 py-1.5 text-xs leading-relaxed text-sidebar-muted group-data-[collapsible=icon]:hidden">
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
                          <span className="truncate font-mono text-[0.6875rem] text-sidebar-muted">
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

      <SidebarFooter className="border-t border-sidebar-border">
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg">
                  <UserAvatar name={me.user.display_name} className="bg-sidebar-primary text-sidebar-primary-foreground" />
                  <span className="grid min-w-0 flex-1 text-left leading-tight">
                    <span className="truncate text-sm font-medium">{me.user.display_name}</span>
                    <span className="truncate text-xs text-sidebar-muted">
                      {firmRoleLabel(me.firm.firm_role)}
                    </span>
                  </span>
                  <span className="sr-only">Account menu</span>
                  <ChevronsUpDown className="ml-auto size-4 text-sidebar-muted" aria-hidden />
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
                  <span className="mt-1 block truncate text-xs text-muted-foreground">
                    {firmRoleLabel(me.firm.firm_role)} · {me.firm.name}
                  </span>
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
          // Narrow screens keep the page and its parent; the full trail needs a wide window.
          const fromEnd = trail.length - 1 - index;
          const visibility = last ? "flex" : fromEnd === 1 ? "hidden sm:flex" : "hidden lg:flex";
          return (
            <li key={`${index}-${crumb.label}`} className={cn(visibility, "items-center gap-1", last ? "min-w-0" : "max-w-48 shrink-0")}>
              {index > 0 ? (
                <ChevronRight
                  className={cn("size-3.5 shrink-0 text-muted-foreground", last ? "hidden sm:block" : fromEnd === 1 ? "hidden lg:block" : "")}
                  aria-hidden
                />
              ) : null}
              {crumb.dest && !last ? (
                <AppLink dest={crumb.dest} className="truncate rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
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
          <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b bg-paper px-3 sm:gap-3 sm:px-4">
            <SidebarTrigger aria-label="Toggle sidebar" className="size-8 text-muted-foreground hover:text-foreground" />
            <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
            <Breadcrumbs />
            {API_MODE === "mock" ? (
              <span
                title="The app is running on sample data. Nothing is sent to a server."
                className="hidden shrink-0 rounded-[5px] border border-dashed border-input px-2 py-0.5 text-xs text-muted-foreground sm:inline"
              >
                Sample data
              </span>
            ) : null}
            <NotificationBell />
          </header>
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
