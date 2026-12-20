import { createFileRoute } from "@tanstack/react-router";
import { CasesDashboard, type CaseStatusFilter } from "@/features/cases/CasesDashboard";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/dashboard")({
  validateSearch: (search): { status?: "open" | "closed" } => {
    const status = search["status"];
    return status === "open" || status === "closed" ? { status } : {};
  },
  head: () => pageHead("Cases", "The cases you are a member of."),
  component: DashboardPage,
});

function DashboardPage() {
  const { status } = Route.useSearch();
  const navigate = Route.useNavigate();
  const onStatusChange = (next: CaseStatusFilter) =>
    void navigate({ to: ".", search: next === "all" ? {} : { status: next }, replace: true });
  return <CasesDashboard status={status ?? "all"} onStatusChange={onStatusChange} />;
}
