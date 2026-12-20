import type { RevisionKind, RevisionSummary } from "@/lib/api";

const KIND_LABEL: Record<RevisionKind, string> = {
  import: "First version",
  checkpoint: "Saved",
  restore: "Restored",
  merge: "Merged",
  ai_accept: "AI change accepted",
};

export const KIND_OPTIONS: { value: RevisionKind; label: string }[] = [
  { value: "import", label: "First versions" },
  { value: "checkpoint", label: "Saved versions" },
  { value: "restore", label: "Restores" },
  { value: "merge", label: "Merges" },
  { value: "ai_accept", label: "Accepted AI changes" },
];

/** A kind the app does not know yet is shown as sent. */
export const kindLabel = (kind: string): string => KIND_LABEL[kind as RevisionKind] ?? kind;

export const versionName = (revision: Pick<RevisionSummary, "revision_no">): string => `Version ${revision.revision_no}`;

/** How a version came about, in terms of the versions it was built on. */
export function lineage(revision: RevisionSummary, name: (revisionId: string) => string): string {
  if (revision.kind === "merge" && revision.parent_revision_id && revision.merge_parent_revision_id) {
    return `Merges ${name(revision.merge_parent_revision_id)} into ${name(revision.parent_revision_id)}`;
  }
  if (revision.restored_from_revision_id) {
    return `Brings back the text of ${name(revision.restored_from_revision_id)}`;
  }
  if (revision.parent_revision_id) return `Follows ${name(revision.parent_revision_id)}`;
  return "The draft's starting point";
}

export const shortHash = (hash: string): string => (hash.length > 12 ? `${hash.slice(0, 12)}…` : hash);
