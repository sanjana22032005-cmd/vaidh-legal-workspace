import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { HistoryScreen, type HistorySelection } from "@/features/versions/HistoryScreen";
import { pageHead } from "@/lib/head";

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/history")({
  validateSearch: (search): { branch?: string; rev?: string; compare?: string } => {
    const branch = text(search["branch"]);
    const rev = text(search["rev"]);
    const compare = text(search["compare"]);
    return { ...(branch ? { branch } : {}), ...(rev ? { rev } : {}), ...(compare ? { compare } : {}) };
  },
  head: () => pageHead("Version history", "Saved versions and branches of this draft."),
  component: Page,
});

function Page() {
  const { docId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const onChange = useCallback(
    (next: HistorySelection) =>
      void navigate({
        to: ".",
        search: {
          ...(next.branch ? { branch: next.branch } : {}),
          ...(next.rev ? { rev: next.rev } : {}),
          ...(next.compare ? { compare: next.compare } : {}),
        },
      }),
    [navigate],
  );
  return (
    <HistoryScreen
      docId={docId}
      selection={{ branch: search.branch, rev: search.rev, compare: search.compare }}
      onChange={onChange}
    />
  );
}
