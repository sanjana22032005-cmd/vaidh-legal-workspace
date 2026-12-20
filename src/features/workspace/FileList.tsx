import { ChevronRight, FileText, PenLine } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import { AppLink } from "@/components/nav/AppLink";
import type { Document, WorkspaceSource } from "@/lib/api";
import { fileTypeLabel, formatBytes, formatDate } from "@/lib/format";

// Phone: icon, name and arrow on the first line, markers and details beneath the name.
// Wider screens: one line, with the arrow last.
const ROW =
  "group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-5 py-4 transition-colors hover:bg-accent/50 md:flex";
const NAME = "min-w-0 md:flex-1";
const MARKERS = "col-start-2 flex flex-wrap items-center gap-1.5 md:shrink-0";
const META = "col-start-2 min-w-0 text-xs text-muted-foreground md:w-44 md:shrink-0";
const ARROW =
  "size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 md:order-last";

/** Source files: the latest version of each, as W1 returns them. */
export function SourceList({ caseId, sources }: { caseId: string; sources: WorkspaceSource[] }) {
  return (
    <ul className="divide-y">
      {sources.map((source) => (
        <li key={source.id}>
          <AppLink dest={{ to: "source", caseId, fileId: source.id }} className={ROW}>
            <FileText className="size-5 text-muted-foreground" aria-hidden />
            <span className={NAME}>
              <span className="block truncate font-medium text-foreground group-hover:text-primary">
                {source.display_name}
              </span>
              <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                {source.original_filename}
              </span>
            </span>
            <ChevronRight aria-hidden className={ARROW} />
            <span className={MARKERS}>
              <StatusBadge>{fileTypeLabel(source.media_type)}</StatusBadge>
              <StatusBadge tone={source.revision_count > 1 ? "info" : "neutral"}>
                Version {source.revision_no}
                {source.revision_count > 1 ? ` of ${source.revision_count}` : ""}
              </StatusBadge>
            </span>
            <span className={META}>
              <span className="block truncate">{source.uploaded_by.display_name}</span>
              <span className="block truncate">
                {formatDate(source.created_at)} · {formatBytes(source.size_bytes)}
              </span>
            </span>
          </AppLink>
        </li>
      ))}
    </ul>
  );
}

/** Drafts: editable documents. Opening one leads to the editor. */
export function DraftList({ caseId, documents }: { caseId: string; documents: Document[] }) {
  return (
    <ul className="divide-y">
      {documents.map((document) => (
        <li key={document.id}>
          <AppLink dest={{ to: "document", caseId, docId: document.id }} className={ROW}>
            <PenLine className="size-5 text-muted-foreground" aria-hidden />
            <span className={NAME}>
              <span className="block truncate font-serif text-lg font-medium text-foreground group-hover:text-primary">
                {document.title}
              </span>
            </span>
            <ChevronRight aria-hidden className={ARROW} />
            <span className={MARKERS}>
              <StatusBadge tone="primary">Draft</StatusBadge>
            </span>
            <span className={META}>
              <span className="block truncate">{document.created_by.display_name}</span>
              <span className="block truncate">{formatDate(document.created_at)}</span>
            </span>
          </AppLink>
        </li>
      ))}
    </ul>
  );
}
