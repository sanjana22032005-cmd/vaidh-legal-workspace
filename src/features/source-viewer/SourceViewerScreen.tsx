import { AlertTriangle, ArrowLeft, Download, Loader2, Upload } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/data/badges";
import { ErrorState, NotFoundScreen } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api, describeError, hasCode, type SourceFile } from "@/lib/api";
import { downloadBlob } from "@/lib/download";
import { fileTypeLabel, formatBytes, formatDateTime, isPdf } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import { useMutation } from "@/lib/hooks/useMutation";
import type { SourceView } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { BlockTextView } from "./BlockTextView";
import { PdfViewer } from "./PdfViewer";
import { ReferenceCheckPanel } from "./ReferenceCheckPanel";
import { ReplaceVersionDialog } from "./ReplaceVersionDialog";
import { resolveSource } from "./resolveSource";

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-1 text-sm break-words">{children}</dd>
    </div>
  );
}

/**
 * One source file: preview (S4 through PDF.js), parsed text (S5), versions (S3),
 * a new version (S2) and what changed against the previous one (S6).
 */
export function SourceViewerScreen({
  fileId,
  view,
  block,
  onViewChange,
  onOpenFile,
}: {
  fileId: string;
  view: SourceView | undefined;
  block: number | undefined;
  onViewChange: (view: SourceView) => void;
  onOpenFile: (fileId: string, view?: SourceView) => void;
}) {
  const { detail } = useCase();
  const caseId = detail.id;
  const canUpload = useCan("case.upload");
  const [replaceOpen, setReplaceOpen] = useState(false);

  const group = useAsync((signal) => resolveSource(caseId, fileId, signal), [caseId, fileId]);

  const download = useMutation(async (file: SourceFile) => {
    try {
      const content = await api.sources.content(caseId, file.id, "attachment");
      downloadBlob(content.blob, file.original_filename);
    } catch (error) {
      toast.error(
        hasCode(error, "source_unavailable")
          ? "This file is currently unavailable."
          : describeError(error).message,
      );
    }
  });

  const back = (
    <AppLink
      dest={{ to: "case", caseId, tab: "workspace" }}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden /> Back to workspace
    </AppLink>
  );

  if (group.status === "loading") {
    return (
      <div
        role="status"
        aria-label="Loading file"
        className="mx-auto w-full max-w-[88rem] space-y-4 px-4 py-6 sm:px-6 lg:py-8"
      >
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (group.status === "error") {
    // A file in another case, or one that does not exist: the same screen either way.
    if (hasCode(group.error, "not_found")) return <NotFoundScreen className="pt-16" />;
    return <ErrorState error={group.error} onRetry={group.refetch} className="pt-16" />;
  }

  const versions = group.data.versions;
  const file = versions.find((v) => v.id === fileId);
  const latest = versions.find((v) => v.is_latest) ?? versions[0];
  if (!file || !latest) return <NotFoundScreen className="pt-16" />;

  const pdf = isPdf(file.media_type);
  const tabs: { id: SourceView; label: string }[] = [
    ...(pdf ? [{ id: "preview" as const, label: "Preview" }] : []),
    { id: "text", label: "Text" },
    ...(file.replaces_file_id
      ? [{ id: "changes" as const, label: "Changes from previous version" }]
      : []),
  ];
  const active = tabs.some((t) => t.id === view) && view ? view : pdf ? "preview" : "text";

  return (
    <div className="mx-auto w-full max-w-[88rem] px-4 py-6 sm:px-6 lg:py-8">
      {back}

      <header className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h2 className="truncate page-title">{file.display_name}</h2>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {file.original_filename}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <StatusBadge>{fileTypeLabel(file.media_type)}</StatusBadge>
            <StatusBadge tone={file.is_latest ? "success" : "warning"}>
              Version {file.revision_no}
              {versions.length > 1 ? ` of ${versions.length}` : ""} · {file.label ?? "Current"}
            </StatusBadge>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {versions.length > 1 ? (
            <Select value={file.id} onValueChange={(id) => onOpenFile(id)}>
              <SelectTrigger className="h-9 w-56 bg-paper" aria-label="Version">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {versions.map((version) => (
                  <SelectItem key={version.id} value={version.id}>
                    Version {version.revision_no} · {version.label ?? "Current"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button
            variant="outline"
            onClick={() => void download.mutate(file)}
            disabled={download.pending}
          >
            {download.pending ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <Download aria-hidden />
            )}
            Download
          </Button>
          {canUpload && file.is_latest ? (
            <Button onClick={() => setReplaceOpen(true)}>
              <Upload aria-hidden /> Upload new version
            </Button>
          ) : null}
        </div>
      </header>

      {!file.is_latest ? (
        <div
          role="status"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/25 bg-warning-soft px-3.5 py-2.5 text-sm text-warning"
        >
          <p className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            You are reading an older version. Version {latest.revision_no} is the current one.
          </p>
          <AppLink
            dest={{ to: "source", caseId, fileId: latest.id }}
            className="font-medium underline underline-offset-4"
          >
            Open version {latest.revision_no}
          </AppLink>
        </div>
      ) : null}

      <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="min-w-0">
          <div role="tablist" aria-label="File views" className="mb-4 flex gap-1 border-b">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active === tab.id}
                onClick={() => onViewChange(tab.id)}
                className={cn(
                  "-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors",
                  active === tab.id
                    ? "border-primary font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div role="tabpanel">
            {active === "preview" ? <PdfViewer caseId={caseId} fileId={file.id} /> : null}
            {active === "text" ? (
              <>
                {!pdf ? (
                  <p className="mb-3 text-xs text-muted-foreground">
                    Word files are shown as text. Download the original to see its formatting.
                  </p>
                ) : null}
                <BlockTextView caseId={caseId} fileId={file.id} highlight={block} />
              </>
            ) : null}
            {active === "changes" && file.replaces_file_id ? (
              <ReferenceCheckPanel
                caseId={caseId}
                fileId={file.id}
                againstFileId={file.replaces_file_id}
              />
            ) : null}
          </div>
        </div>

        <aside aria-label="File details">
          <dl className="space-y-5 rounded-lg border bg-paper p-5">
            <Detail label="Folder">{file.folder_path || "Top level"}</Detail>
            {file.source_key ? (
              <Detail label="Source key">
                <span className="font-mono text-xs">{file.source_key}</span>
              </Detail>
            ) : null}
            <Detail label="Uploaded by">{file.uploaded_by.display_name}</Detail>
            <Detail label="Uploaded">{formatDateTime(file.created_at)}</Detail>
            <Detail label="Size">{formatBytes(file.size_bytes)}</Detail>
            <Detail label="SHA-256">
              <span className="font-mono text-[0.6875rem] break-all text-muted-foreground">
                {file.sha256}
              </span>
            </Detail>
          </dl>
        </aside>
      </div>

      {canUpload ? (
        <ReplaceVersionDialog
          caseId={caseId}
          latest={latest}
          open={replaceOpen}
          onOpenChange={setReplaceOpen}
          onReplaced={({ source_file, previous }) => {
            setReplaceOpen(false);
            toast.success(`Version ${source_file.revision_no} was uploaded`, {
              description: `Version ${previous.revision_no} is kept as an older version.`,
            });
            onOpenFile(source_file.id, "changes");
          }}
          onOpenLatest={(latestId) => {
            setReplaceOpen(false);
            if (latestId) onOpenFile(latestId);
            else group.refetch();
          }}
        />
      ) : null}
    </div>
  );
}
