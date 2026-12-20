import { Bell } from "lucide-react";
import { AppLink } from "@/components/nav/AppLink";
import { useNotifications } from "./useNotifications";

/** Top-bar shortcut to the notifications page, with the number still unread. */
export function NotificationBell() {
  const { unread } = useNotifications();
  return (
    <AppLink
      dest={{ to: "notifications" }}
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
      className="relative inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Bell className="size-4" aria-hidden />
      {unread > 0 ? (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-brass px-1 text-[0.625rem] leading-4 font-semibold text-paper"
        >
          {unread}
        </span>
      ) : null}
    </AppLink>
  );
}
