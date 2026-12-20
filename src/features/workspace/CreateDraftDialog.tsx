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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, describeError, hasCode, type CreateDocumentRequest, type CreateDocumentResponse, type SourceFile } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";

const BLANK = "blank";

/** D1 · POST /cases/{case_id}/documents. A blank draft, or one started from a source file. */
export function CreateDraftDialog({
  caseId,
  open,
  onOpenChange,
  sources,
  defaultFolder,
  onCreated,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sources: SourceFile[];
  defaultFolder: string;
  onCreated: (result: CreateDocumentResponse) => void;
}) {
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState(defaultFolder);
  const [from, setFrom] = useState(BLANK);
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();

  const create = useMutation(async (body: CreateDocumentRequest) => {
    onCreated(await api.documents.create(caseId, body, { idempotencyKey: keyFor(JSON.stringify(body)) }));
  });
  const { reset } = create;

  useEffect(() => {
    if (open) {
      setTitle("");
      setFolder(defaultFolder);
      setFrom(BLANK);
      setTouched(false);
      reset();
    }
  }, [open, defaultFolder, reset]);

  const titleMissing = touched && title.trim() === "";
  const titleTaken = hasCode(create.error, "name_conflict");
  const unreadable = hasCode(create.error, "corrupt_file");
  const folderError = folder.trim().startsWith("/") ? "A folder cannot start with a slash." : null;
  const otherError = create.error && !titleTaken && !unreadable ? create.error : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (title.trim() === "" || folderError) return;
    const folder_path = folder.trim().replace(/\/+$/, "");
    void create.mutate(
      from === BLANK
        ? { mode: "blank", title: title.trim(), folder_path }
        : { mode: "import", source_file_id: from, title: title.trim(), folder_path },
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (create.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">New draft</DialogTitle>
          <DialogDescription>
            A draft is a document the team can edit. Starting from a source file copies its text; the file itself is
            not changed.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {otherError ? (
            <div
              role="alert"
              className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{describeError(otherError).message}</p>
            </div>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="draft-from">Start from</Label>
            <Select
              value={from}
              onValueChange={(next) => {
                setFrom(next);
                reset();
                const source = sources.find((s) => s.id === next);
                if (source && title.trim() === "") setTitle(`${source.display_name} (working draft)`);
              }}
            >
              <SelectTrigger id="draft-from" className="w-full bg-paper" aria-invalid={unreadable}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={BLANK}>A blank page</SelectItem>
                {sources.map((source) => (
                  <SelectItem key={source.id} value={source.id}>
                    {source.display_name} · version {source.revision_no}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {unreadable ? (
              <p className="text-xs text-destructive">The text of this file cannot be turned into a draft.</p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="draft-title">Title</Label>
            <Input
              id="draft-title"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                reset();
              }}
              aria-invalid={titleMissing || titleTaken}
              aria-describedby="draft-title-help"
              placeholder="Acquisition agreement (working draft)"
            />
            {titleMissing || titleTaken ? (
              <p id="draft-title-help" className="text-xs text-destructive">
                {titleTaken ? "A draft with this title already exists." : "Enter a title for the draft."}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="draft-folder">Folder</Label>
            <Input
              id="draft-folder"
              value={folder}
              onChange={(e) => {
                setFolder(e.target.value);
                reset();
              }}
              aria-invalid={folderError !== null}
              aria-describedby="draft-folder-help"
              placeholder="Drafts"
            />
            <p id="draft-folder-help" className={folderError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {folderError ?? "Leave empty for the top level. Use a slash for a subfolder."}
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.pending}>
              {create.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Create draft
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
