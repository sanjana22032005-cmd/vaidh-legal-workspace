import { createFileRoute } from "@tanstack/react-router";
import { NotificationsScreen } from "@/features/notifications/NotificationsScreen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/notifications")({
  validateSearch: (search): { filter?: "unread" } => (search["filter"] === "unread" ? { filter: "unread" } : {}),
  head: () => pageHead("Notifications", "What happened on your cases that concerns you."),
  component: Page,
});

function Page() {
  const { filter } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <NotificationsScreen
      filter={filter ?? "all"}
      onFilterChange={(next) => void navigate({ to: ".", search: next === "unread" ? { filter: "unread" } : {}, replace: true })}
    />
  );
}
