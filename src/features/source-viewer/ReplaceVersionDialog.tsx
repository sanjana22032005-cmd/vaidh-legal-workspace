import { AlertCircle, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FileDropzone } from "@/features/workspace/FileDropzone";
import { fileProblem, uploadErrorText } from "@/features/workspace/uploadErrors";
import {
  api,
  describeError,
  hasCode,
  type ReplaceSourceResponse,
  type SourceFile,
} from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";

/** S2 · upload a replacement. The earlier version is kept and becomes "Older version". */
export function ReplaceVersionDialog({
  caseId,
  latest,
  open,
  onOpenChange,
  onReplaced,
  onOpenLatest,
}: {
  caseId: string;
  latest: SourceFile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReplaced: (result: ReplaceSourceResponse) => void;
  /** Called when someone else uploaded a newer version first; the ID is the one the server named. */
  onOpenLatest: (latestFileId: string | null) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();

  const replace = useMutation(async (chosen: File) => {
    const metadata = { replaces_file_id: latest.id };
    const idempotencyKey = keyFor(
      JSON.stringify([metadata, chosen.name, chosen.size, chosen.lastModified]),
    );
    onReplaced(
      await api.sources.replace(
        caseId,
        latest.source_group_id,
        { file: chosen, metadata },
        { idempotencyKey },
      ),
    );
  });
  const { reset } = replace;

  useEffect(() => {
    if (open) {
      setFile(null);
      setTouched(false);
      reset();
    }
  }, [open, reset]);

  const stale = hasCode(replace.error, "stale_replace_target");
  const fileRejected = hasCode(
    replace.error,
    "payload_too_large",
    "unsupported_media_type",
    "corrupt_file",
    "unsafe_archive",
  );
  const otherError = replace.error && !stale && !fileRejected ? replace.error : null;
  const fileError = file ? fileProblem(file) : touched ? "Choose the new version to upload." : null;
  const nextNo = latest.revision_no + 1;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!file || fileProblem(file)) return;
    void replace.mutate(file);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (replace.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Upload version {nextNo}</DialogTitle>
          <DialogDescription>
            This becomes the current version of “{latest.display_name}”. Version{" "}
            {latest.revision_no} is kept, stays readable and is labelled “Older version”.
          </DialogDescription>
        </DialogHeader>

        {stale && hasCode(replace.error, "stale_replace_target") ? (
          <div className="space-y-4">
            <div
              role="alert"
              className="flex gap-2.5 rounded-md border border-warning/25 bg-warning-soft px-3.5 py-3 text-sm text-warning"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                Someone uploaded a newer version while this was open, so version{" "}
                {latest.revision_no} is no longer the current one. Nothing was uploaded.
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button
                onClick={() => {
                  const id = hasCode(replace.error, "stale_replace_target")
                    ? replace.error.details["latest_file_id"]
                    : null;
                  onOpenLatest(typeof id === "string" ? id : null);
                }}
              >
                Open the current version
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={onSubmit} noValidate className="space-y-5">
            {otherError ? (
              <div
                role="alert"
                className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div>
                  <p>{uploadErrorText(otherError)}</p>
                  {describeError(otherError).requestId ? (
                    <p className="mt-1 font-mono text-xs opacity-80">
                      Request ID {describeError(otherError).requestId}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            <FileDropzone
              file={file}
              onChange={(next) => {
                setFile(next);
                reset();
              }}
              error={fileRejected ? uploadErrorText(replace.error) : fileError}
              disabled={replace.pending}
            />

            <p className="text-xs leading-relaxed text-muted-foreground">
              After the upload you will see which passages of version {latest.revision_no} still
              match and which need another review.
            </p>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={replace.pending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={replace.pending}>
                {replace.pending ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden /> Uploading…
                  </>
                ) : (
                  `Upload version ${nextNo}`
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
