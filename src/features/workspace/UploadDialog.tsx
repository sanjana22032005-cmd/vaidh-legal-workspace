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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, describeError, hasCode, type UploadSourceResponse } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { FileDropzone } from "./FileDropzone";
import { fileProblem, uploadErrorText } from "./uploadErrors";

function folderProblem(folder: string): string | null {
  if (folder.startsWith("/")) return "A folder cannot start with a slash.";
  if (folder.split("/").includes("..")) return 'A folder cannot contain "..".';
  return null;
}

/** S1 · POST /cases/{case_id}/sources. Uploads a new source file (version 1). */
export function UploadDialog({
  caseId,
  open,
  onOpenChange,
  folders,
  defaultFolder,
  onUploaded,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folders: string[];
  defaultFolder: string;
  onUploaded: (result: UploadSourceResponse) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [folder, setFolder] = useState(defaultFolder);
  const [sourceKey, setSourceKey] = useState("");
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();

  const upload = useMutation(async (chosen: File) => {
    const metadata = {
      folder_path: folder.trim().replace(/\/+$/, ""),
      display_name: displayName.trim(),
      ...(sourceKey.trim() ? { source_key: sourceKey.trim() } : {}),
    };
    // Retrying the same file and details reuses the key; changing anything starts a new action.
    const idempotencyKey = keyFor(
      JSON.stringify([metadata, chosen.name, chosen.size, chosen.lastModified]),
    );
    onUploaded(await api.sources.upload(caseId, { file: chosen, metadata }, { idempotencyKey }));
  });
  const { reset } = upload;

  useEffect(() => {
    if (open) {
      setFile(null);
      setDisplayName("");
      setFolder(defaultFolder);
      setSourceKey("");
      setTouched(false);
      reset();
    }
  }, [open, defaultFolder, reset]);

  const fileError = file ? fileProblem(file) : touched ? "Choose a file to upload." : null;
  const nameMissing = touched && displayName.trim() === "";
  const folderError = folderProblem(folder.trim());
  const nameTaken = hasCode(upload.error, "name_conflict");
  const fileRejected = hasCode(
    upload.error,
    "payload_too_large",
    "unsupported_media_type",
    "corrupt_file",
    "unsafe_archive",
  );
  const otherError = upload.error && !nameTaken && !fileRejected ? upload.error : null;

  function chooseFile(next: File | null) {
    setFile(next);
    reset();
    if (next && displayName.trim() === "") {
      setDisplayName(next.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "));
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!file || fileProblem(file) || displayName.trim() === "" || folderError) return;
    void upload.mutate(file);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (upload.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Upload a source file</DialogTitle>
          <DialogDescription>
            Source files are kept exactly as uploaded. To change one later, upload a new version of
            it.
          </DialogDescription>
        </DialogHeader>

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
            onChange={chooseFile}
            error={fileRejected ? uploadErrorText(upload.error) : fileError}
            disabled={upload.pending}
          />

          <div className="space-y-2">
            <Label htmlFor="upload-name">Name</Label>
            <Input
              id="upload-name"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                reset();
              }}
              aria-invalid={nameMissing || nameTaken}
              aria-describedby="upload-name-help"
              placeholder="Acquisition agreement"
            />
            <p
              id="upload-name-help"
              className={
                nameMissing || nameTaken
                  ? "text-xs text-destructive"
                  : "text-xs text-muted-foreground"
              }
            >
              {nameTaken
                ? "This name is already used in this folder, or the source key is already used in this case."
                : nameMissing
                  ? "Enter a name for the file."
                  : "How the file is listed in the workspace."}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="upload-folder">Folder</Label>
            <Input
              id="upload-folder"
              value={folder}
              onChange={(e) => {
                setFolder(e.target.value);
                reset();
              }}
              aria-invalid={folderError !== null}
              aria-describedby="upload-folder-help"
              placeholder="Sources"
            />
            <p
              id="upload-folder-help"
              className={folderError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
            >
              {folderError ?? "Leave empty for the top level. Use a slash for a subfolder."}
            </p>
            {folders.length > 0 ? (
              <div className="flex flex-wrap gap-1.5" aria-label="Existing folders">
                {folders.map((path) => (
                  <Button
                    key={path}
                    type="button"
                    variant={folder.trim() === path ? "secondary" : "outline"}
                    size="xs"
                    onClick={() => {
                      setFolder(path);
                      reset();
                    }}
                  >
                    {path}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="upload-key">
              Source key <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="upload-key"
              value={sourceKey}
              onChange={(e) => {
                setSourceKey(e.target.value);
                reset();
              }}
              aria-describedby="upload-key-help"
              placeholder="SRC-AGREEMENT"
              className="font-mono"
            />
            <p id="upload-key-help" className="text-xs text-muted-foreground">
              A short label for referring to this file. It must be unique within the case.
            </p>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={upload.pending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={upload.pending}>
              {upload.pending ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden /> Uploading…
                </>
              ) : (
                "Upload file"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
