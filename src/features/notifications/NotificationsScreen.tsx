import { ArrowRight, BellOff, CheckCheck, Inbox } from "lucide-react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { PageHeader } from "@/components/layout/PageHeader";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import type { AppNotification } from "@/lib/notifications";
import { cn } from "@/lib/utils";
import { KIND_LABEL, destinationFor, filterNotifications, type NotificationFilter } from "./model";
import { useNotifications } from "./useNotifications";

function Row({ item, onRead }: { item: AppNotification; onRead: (id: string) => void }) {
  const link = destinationFor(item.target);
  return (
    <li
      className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-5 py-4", !item.read && "bg-accent/30")}
      aria-label={`${item.read ? "Read" : "Unread"}: ${item.title}`}
    >
      <span
        aria-hidden
        className={cn("mt-2 size-2 rounded-full", item.read ? "border border-border" : "bg-brass")}
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className={cn("min-w-0 text-sm", item.read ? "text-foreground" : "font-semibold text-foreground")}>{item.title}</p>
          <StatusBadge>{KIND_LABEL[item.kind]}</StatusBadge>
          {!item.read ? <StatusBadge tone="warning">Unread</StatusBadge> : null}
        </div>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{item.body}</p>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {item.case_name ? `${item.case_name} · ` : ""}
          <time dateTime={item.created_at}>{formatDateTime(item.created_at)}</time>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {link ? (
            <Button asChild size="sm" variant="outline">
              <AppLink dest={link.dest} onClick={() => (item.read ? undefined : onRead(item.id))}>
                {link.label} <ArrowRight aria-hidden />
              </AppLink>
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">Nothing to open for this one.</span>
          )}
          {!item.read ? (
            <Button size="sm" variant="ghost" onClick={() => onRead(item.id)}>
              Mark as read
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function NotificationsScreen({
  filter,
  onFilterChange,
}: {
  filter: NotificationFilter;
  onFilterChange: (filter: NotificationFilter) => void;
}) {
  const { available, status, items, unread, error, reload, markRead, markAllRead } = useNotifications();
  const shown = filterNotifications(items, filter);

  async function read(id: string) {
    if (!(await markRead(id))) toast.error("That could not be marked as read. The list was refreshed.");
  }
  async function readAll() {
    if (await markAllRead()) toast.success("All notifications marked as read.");
    else toast.error("Those could not be marked as read. The list was refreshed.");
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-10">
      <PageHeader
        eyebrow="Your account"
        title="Notifications"
        description="What happened on your cases that concerns you."
        actions={
          available && unread > 0 ? (
            <Button variant="outline" onClick={() => void readAll()}>
              <CheckCheck aria-hidden /> Mark all as read
            </Button>
          ) : undefined
        }
      />

      {!available ? (
        <div className="mt-8 rounded-lg border border-dashed bg-paper/60">
          <EmptyState icon={<BellOff className="size-5" aria-hidden />} title="Notifications are not available yet">
            The server has no notification service yet, so there is nothing to show here. This page will
            fill in once it exists.
          </EmptyState>
        </div>
      ) : (
        <>
          <p className="mt-6 rounded-md border border-dashed bg-paper/60 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
            Sample notifications. Nothing is delivered by email or pushed live: the list is read when
            the page opens, and read marks last until you reload.
          </p>
          <div className="mt-5 flex items-center justify-between gap-3">
            <div role="group" aria-label="Show" className="inline-flex rounded-md border bg-paper p-0.5">
              {(["all", "unread"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => onFilterChange(value)}
                  className={cn(
                    "rounded px-3 py-1.5 text-sm transition-colors",
                    filter === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {value === "all" ? `All (${items.length})` : `Unread (${unread})`}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 overflow-hidden rounded-lg border bg-paper shadow-sheet">
            {status === "loading" && items.length === 0 ? (
              <ListSkeleton rows={4} />
            ) : status === "error" ? (
              <ErrorState error={error} onRetry={reload} title="Notifications could not be loaded" />
            ) : shown.length === 0 ? (
              <EmptyState icon={<Inbox className="size-5" aria-hidden />} title={filter === "unread" && items.length > 0 ? "Nothing unread" : "No notifications"}>
                {filter === "unread" && items.length > 0
                  ? "You have read everything."
                  : "When something on your cases needs your attention, it will be listed here."}
              </EmptyState>
            ) : (
              <ul className="divide-y" aria-label="Notifications">
                {shown.map((item) => (
                  <Row key={item.id} item={item} onRead={(id) => void read(id)} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
