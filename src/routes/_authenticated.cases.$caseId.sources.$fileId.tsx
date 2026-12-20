import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { SourceViewerScreen } from "@/features/source-viewer/SourceViewerScreen";
import { pageHead } from "@/lib/head";
import type { SourceView } from "@/lib/nav";

export const Route = createFileRoute("/_authenticated/cases/$caseId/sources/$fileId")({
  validateSearch: (search): { view?: SourceView; block?: number } => {
    const view = search["view"];
    const block = Number(search["block"]);
    return {
      ...(view === "preview" || view === "text" || view === "changes" ? { view } : {}),
      ...(search["block"] !== undefined && Number.isInteger(block) && block >= 0 ? { block } : {}),
    };
  },
  head: () => pageHead("Source file", "A source file in this case."),
  component: Page,
});

function Page() {
  const { fileId } = Route.useParams();
  const { view, block } = Route.useSearch();
  const navigate = Route.useNavigate();

  const onViewChange = useCallback(
    (next: SourceView) => void navigate({ to: ".", search: { view: next }, replace: true }),
    [navigate],
  );
  const onOpenFile = useCallback(
    (nextFileId: string, nextView?: SourceView) =>
      void navigate({
        to: "/cases/$caseId/sources/$fileId",
        params: (prev) => ({ ...prev, fileId: nextFileId }),
        search: nextView ? { view: nextView } : {},
      }),
    [navigate],
  );

  return (
    <SourceViewerScreen
      fileId={fileId}
      view={view}
      block={block}
      onViewChange={onViewChange}
      onOpenFile={onOpenFile}
    />
  );
}
