import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { DocumentEditorScreen } from "@/features/editor/DocumentEditorScreen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/")({
  validateSearch: (search): { branch?: string } => {
    const branch = search["branch"];
    return typeof branch === "string" && branch !== "" ? { branch } : {};
  },
  head: () => pageHead("Draft", "A draft in this case."),
  component: Page,
});

function Page() {
  const { docId } = Route.useParams();
  const { branch } = Route.useSearch();
  const navigate = Route.useNavigate();
  const onBranchChange = useCallback(
    (next: string) => void navigate({ to: ".", search: { branch: next } }),
    [navigate],
  );
  return <DocumentEditorScreen docId={docId} branchId={branch} onBranchChange={onBranchChange} />;
}
