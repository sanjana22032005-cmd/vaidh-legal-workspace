import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, describeError, hasCode, type ExtractEvidenceResponse, type WorkspaceSource } from "@/lib/api";
import { fileTypeLabel } from "@/lib/format";
import { useMutation } from "@/lib/hooks/useMutation";
import { QualifierBadge } from "./badges";
import { fieldLabel, formatValue } from "./model";

/**
 * E2 · POST /cases/{case_id}/evidence/extract. Runs the backend's rule-based extractors on
 * one file version and shows exactly what it returned. Running it again on the same file
 * creates nothing new: the response then reports the findings as already present.
 */
export function ExtractionDialog({
  caseId,
  open,
  onOpenChange,
  sources,
  onExtracted,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The latest version of each file in the case (W1). */
  sources: WorkspaceSource[];
  onExtracted: (result: ExtractEvidenceResponse) => void;
}) {
  const [fileId, setFileId] = useState("");
  const [result, setResult] = useState<ExtractEvidenceResponse | null>(null);

  const extract = useMutation(async (sourceFileId: string) => {
    const response = await api.evidence.extract(caseId, sourceFileId);
    setResult(response);
    onExtracted(response);
  });
  const { reset } = extract;

  useEffect(() => {
    if (!open) return;
    setFileId(sources[0]?.id ?? "");
    setResult(null);
    reset();
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const error = extract.error
    ? hasCode(extract.error, "not_found")
      ? "This file is no longer in the case. Close this and reload the page."
      : describeError(extract.error).message
    : null;

  return (
    <Dialog open={open} onOpenChange={(next) => (extract.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-2xl">Extract evidence</DialogTitle>
          <DialogDescription>
            Reads the effective date, the liability cap and the notice period from one file, by fixed rules. Each
            finding keeps the passage it came from. Nothing is guessed: a notice period that is absent or not agreed
            is recorded as unknown.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <div role="alert" className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{error}</p>
          </div>
        ) : null}

        {result ? (
          <div role="status" className="space-y-3">
            <div className="flex gap-2.5 rounded-md border border-success/25 bg-success-soft px-3.5 py-3 text-sm text-success">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                {result.created.length === 0
                  ? "Nothing new was found."
                  : `${result.created.length} new ${result.created.length === 1 ? "finding" : "findings"} added.`}{" "}
                {result.already_present > 0
                  ? `${result.already_present} ${result.already_present === 1 ? "finding was" : "findings were"} already recorded for this file and ${result.already_present === 1 ? "was" : "were"} not added again.`
                  : ""}
              </p>
            </div>
            {result.created.length > 0 ? (
              <ul className="divide-y rounded-md border">
                {result.created.map((entry) => (
                  <li key={entry.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-xs text-muted-foreground">{fieldLabel(entry.field_key)}</p>
                      <p className="font-serif text-base">{formatValue(entry.value)}</p>
                      {entry.source?.quote ? <p className="mt-0.5 truncate text-xs text-muted-foreground">“{entry.source.quote}”</p> : null}
                    </div>
                    <QualifierBadge qualifier={entry.qualifier} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : sources.length === 0 ? (
          <p className="rounded-md border bg-secondary/50 px-3.5 py-3 text-sm text-muted-foreground">
            This case has no source files yet. Upload one in the workspace first.
          </p>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="extract-file">Source file</Label>
            <Select value={fileId} onValueChange={setFileId}>
              <SelectTrigger id="extract-file" className="w-full bg-paper">
                <SelectValue placeholder="Choose a file" />
              </SelectTrigger>
              <SelectContent>
                {sources.map((source) => (
                  <SelectItem key={source.id} value={source.id}>
                    {source.display_name} · {fileTypeLabel(source.media_type)} · version {source.revision_no}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs leading-relaxed text-muted-foreground">The latest version of each file is listed.</p>
          </div>
        )}

        <DialogFooter>
          {result ? (
            <>
              <Button type="button" variant="outline" onClick={() => setResult(null)}>
                Extract from another file
              </Button>
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={extract.pending}>
                Cancel
              </Button>
              <Button type="button" disabled={extract.pending || fileId === ""} onClick={() => void extract.mutate(fileId)}>
                {extract.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                Run extraction
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
