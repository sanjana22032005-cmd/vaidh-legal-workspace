import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/workspace")({
  head: () => pageHead("Workspace", "Folders, source files and drafts for this case."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={2}
      title="Workspace"
      summary="The case's folders, source files and drafts, with upload and search."
      items={[
        "Folder tree and file list",
        "Upload a source file or a newer version",
        "Older versions clearly labelled",
        "Search across the case",
        "Start a draft from a source file or blank",
      ]}
    />
  );
}
