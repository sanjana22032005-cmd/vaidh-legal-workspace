import { FilePlus2, FolderOpen, Search, Upload, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api, type SearchScope } from "@/lib/api";
import { buildFolderTree, folderPaths, isInFolder } from "@/lib/folders";
import { useAsync } from "@/lib/hooks/useAsync";
import { CreateDraftDialog } from "./CreateDraftDialog";
import { DraftList, SourceList } from "./FileList";
import { FolderTree } from "./FolderTree";
import { SearchResults } from "./SearchResults";
import { UploadDialog } from "./UploadDialog";

const MIN_QUERY = 2;

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title}>
      <h2 className="eyebrow flex items-baseline gap-2">
        {title} <span className="font-normal tabular-nums">{count}</span>
      </h2>
      <div className="mt-2.5 overflow-hidden rounded-lg border bg-card shadow-sheet">
        {children}
      </div>
    </section>
  );
}

/**
 * Case workspace: folders, source files and drafts (W1), case search (W2) and upload (S1).
 * Folder, query and scope are owned by the URL and arrive as props.
 */
export function WorkspaceScreen({
  folder,
  q,
  scope,
  onFolderChange,
  onSearchChange,
  onOpenDraft,
}: {
  folder: string | undefined;
  q: string;
  scope: SearchScope;
  onFolderChange: (folder: string | undefined) => void;
  onSearchChange: (q: string, scope: SearchScope) => void;
  /** Called with the new draft's ID once it has been created. */
  onOpenDraft: (docId: string) => void;
}) {
  const { detail } = useCase();
  const caseId = detail.id;
  const canUpload = useCan("case.upload");
  const canEdit = useCan("doc.edit");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [draftOpen, setDraftOpen] = useState(false);

  // The whole case is loaded once so the folder tree stays complete while a folder is open.
  const workspace = useAsync((signal) => api.workspace.get(caseId, {}, { signal }), [caseId]);

  // The box updates as you type; the search itself runs shortly after you stop.
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);
  useEffect(() => {
    if (draft.trim() === q) return;
    const timer = setTimeout(() => onSearchChange(draft.trim(), scope), 300);
    return () => clearTimeout(timer);
  }, [draft, q, scope, onSearchChange]);

  const searching = q.length >= MIN_QUERY;
  const sources = workspace.data?.sources ?? [];
  const documents = workspace.data?.documents ?? [];
  const tree = useMemo(
    () => buildFolderTree([...sources, ...documents].map((item) => item.folder_path)),
    [sources, documents],
  );
  const shownSources = sources.filter((s) => isInFolder(s.folder_path, folder));
  const shownDocuments = documents.filter((d) => isInFolder(d.folder_path, folder));
  const caseIsEmpty = sources.length + documents.length === 0;

  const uploadButton =
    canUpload || canEdit ? (
      <div className="flex flex-wrap gap-2">
        {canEdit ? (
          <Button variant="outline" onClick={() => setDraftOpen(true)}>
            <FilePlus2 aria-hidden /> New draft
          </Button>
        ) : null}
        {canUpload ? (
          <Button onClick={() => setUploadOpen(true)}>
            <Upload aria-hidden /> Upload file
          </Button>
        ) : null}
      </div>
    ) : null;

  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-8">
      <div className="grid gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <aside>
          <p className="eyebrow mb-2.5">Folders</p>
          {workspace.status === "success" ? (
            <FolderTree
              nodes={tree}
              total={sources.length + documents.length}
              selected={searching ? undefined : folder}
              onSelect={(path) => {
                if (searching) {
                  setDraft("");
                  onSearchChange("", scope);
                }
                onFolderChange(path);
              }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {workspace.status === "loading" ? "Loading…" : "Unavailable"}
            </p>
          )}
        </aside>

        <div className="min-w-0 space-y-6">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Search this case"
                aria-label="Search this case"
                className="h-10 bg-paper pr-9 pl-9 [&::-webkit-search-cancel-button]:hidden"
              />
              {draft ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setDraft("");
                    onSearchChange("", scope);
                  }}
                  className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
            {uploadButton}
          </div>

          {searching ? (
            <section aria-label="Search">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="eyebrow">Results for “{q}”</h2>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={scope}
                  onValueChange={(value) => {
                    if (value === "all" || value === "sources" || value === "documents") {
                      onSearchChange(q, value);
                    }
                  }}
                  aria-label="Search in"
                >
                  <ToggleGroupItem value="all" className="px-3.5">
                    Everything
                  </ToggleGroupItem>
                  <ToggleGroupItem value="sources" className="px-3.5">
                    Source files
                  </ToggleGroupItem>
                  <ToggleGroupItem value="documents" className="px-3.5">
                    Drafts
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              <div className="mt-2.5 overflow-hidden rounded-lg border bg-card shadow-sheet">
                <SearchResults
                  caseId={caseId}
                  q={q}
                  scope={scope}
                  onClear={() => {
                    setDraft("");
                    onSearchChange("", scope);
                  }}
                />
              </div>
            </section>
          ) : (
            <>
              {workspace.status === "loading" ? (
                <div className="overflow-hidden rounded-lg border bg-card shadow-sheet">
                  <ListSkeleton rows={4} />
                </div>
              ) : null}

              {workspace.status === "error" ? (
                <div className="rounded-lg border bg-card shadow-sheet">
                  <ErrorState
                    error={workspace.error}
                    onRetry={workspace.refetch}
                    title="The workspace could not be loaded"
                  />
                </div>
              ) : null}

              {workspace.status === "success" && caseIsEmpty ? (
                <div className="rounded-lg border bg-card shadow-sheet">
                  <EmptyState
                    icon={<FolderOpen className="size-5" aria-hidden />}
                    title="No files in this case yet"
                    action={uploadButton}
                  >
                    {canUpload
                      ? "Upload the agreements and supporting papers for this case as PDF or DOCX."
                      : "Files appear here once a partner or editor uploads them."}
                  </EmptyState>
                </div>
              ) : null}

              {workspace.status === "success" && !caseIsEmpty ? (
                shownSources.length + shownDocuments.length === 0 ? (
                  <div className="rounded-lg border bg-card shadow-sheet">
                    <EmptyState
                      icon={<FolderOpen className="size-5" aria-hidden />}
                      title="This folder is empty"
                      action={
                        <Button variant="outline" onClick={() => onFolderChange(undefined)}>
                          Show all files
                        </Button>
                      }
                    />
                  </div>
                ) : (
                  <>
                    {shownSources.length > 0 ? (
                      <Section title="Source files" count={shownSources.length}>
                        <SourceList caseId={caseId} sources={shownSources} />
                      </Section>
                    ) : null}
                    {shownDocuments.length > 0 ? (
                      <Section title="Drafts" count={shownDocuments.length}>
                        <DraftList caseId={caseId} documents={shownDocuments} />
                      </Section>
                    ) : null}
                  </>
                )
              ) : null}
            </>
          )}
        </div>
      </div>

      {canUpload ? (
        <UploadDialog
          caseId={caseId}
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          folders={folderPaths(tree)}
          defaultFolder={folder ?? ""}
          onUploaded={({ source_file, parse }) => {
            setUploadOpen(false);
            toast.success(`${source_file.display_name} was uploaded`, {
              description:
                parse.pages !== null
                  ? `${parse.pages} ${parse.pages === 1 ? "page" : "pages"} read.`
                  : `${parse.blocks} ${parse.blocks === 1 ? "passage" : "passages"} read.`,
            });
            workspace.refetch();
          }}
        />
      ) : null}
      {canEdit ? (
        <CreateDraftDialog
          caseId={caseId}
          open={draftOpen}
          onOpenChange={setDraftOpen}
          sources={sources}
          defaultFolder={folder ?? "Drafts"}
          onCreated={({ document }) => {
            setDraftOpen(false);
            toast.success(`${document.title} was created`);
            onOpenDraft(document.id);
          }}
        />
      ) : null}
    </div>
  );
}
