import { FileText, UploadCloud, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ACCEPTED_EXTENSIONS } from "./uploadErrors";

/** Choose one PDF or DOCX file, by browsing or by dropping it. */
export function FileDropzone({
  file,
  onChange,
  error,
  disabled = false,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  error: string | null;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div>
      <input
        ref={input}
        id="upload-file"
        type="file"
        accept={ACCEPTED_EXTENSIONS.join(",")}
        className="sr-only"
        disabled={disabled}
        aria-describedby="upload-file-help"
        aria-invalid={error !== null}
        onChange={(event) => {
          onChange(event.target.files?.[0] ?? null);
          event.target.value = "";
        }}
      />
      {file ? (
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-md border bg-background px-3.5 py-3">
          <FileText className="size-5 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{file.name}</p>
            <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Remove file"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            <X aria-hidden />
          </Button>
        </div>
      ) : (
        <label
          htmlFor="upload-file"
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!disabled) onChange(event.dataTransfer.files[0] ?? null);
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center rounded-md border border-dashed px-4 py-7 text-center transition-colors focus-within:outline-2 focus-within:outline-ring",
            dragging ? "border-primary bg-accent" : "bg-background hover:bg-accent/50",
            error ? "border-destructive/60" : "",
          )}
        >
          <UploadCloud className="size-6 text-muted-foreground" aria-hidden />
          <span className="mt-2 text-sm font-medium">Choose a file or drop it here</span>
        </label>
      )}
      <p
        id="upload-file-help"
        className={cn("mt-2 text-xs", error ? "text-destructive" : "text-muted-foreground")}
      >
        {error ?? "PDF or DOCX, up to 20 MB."}
      </p>
    </div>
  );
}
