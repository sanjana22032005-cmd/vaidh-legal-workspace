import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { WorkspaceScreen } from "@/features/workspace/WorkspaceScreen";
import type { SearchScope } from "@/lib/api";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/workspace")({
  validateSearch: (search): { folder?: string; q?: string; scope?: "sources" | "documents" } => {
    const folder = search["folder"];
    const q = search["q"];
    const scope = search["scope"];
    return {
      ...(typeof folder === "string" && folder !== "" ? { folder } : {}),
      ...(typeof q === "string" && q !== "" ? { q } : {}),
      ...(scope === "sources" || scope === "documents" ? { scope } : {}),
    };
  },
  head: () => pageHead("Workspace", "Folders, source files and drafts for this case."),
  component: Page,
});

function Page() {
  const { folder, q, scope } = Route.useSearch();
  const navigate = Route.useNavigate();

  const onFolderChange = useCallback(
    (next: string | undefined) => void navigate({ to: ".", search: next ? { folder: next } : {} }),
    [navigate],
  );
  const onSearchChange = useCallback(
    (nextQ: string, nextScope: SearchScope) =>
      void navigate({
        to: ".",
        search: (prev) => ({
          ...(prev.folder ? { folder: prev.folder } : {}),
          ...(nextQ ? { q: nextQ } : {}),
          ...(nextQ && nextScope !== "all" ? { scope: nextScope } : {}),
        }),
        replace: true,
      }),
    [navigate],
  );

  const onOpenDraft = useCallback(
    (docId: string) =>
      void navigate({
        to: "/cases/$caseId/documents/$docId",
        params: (prev) => ({ ...prev, docId }),
        search: {},
      }),
    [navigate],
  );

  return (
    <WorkspaceScreen
      folder={folder}
      q={q ?? ""}
      scope={scope ?? "all"}
      onFolderChange={onFolderChange}
      onSearchChange={onSearchChange}
      onOpenDraft={onOpenDraft}
    />
  );
}
