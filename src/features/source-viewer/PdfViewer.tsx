import type { PDFDocumentProxy } from "pdfjs-dist";
import { Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ErrorState } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, isApiError } from "@/lib/api";
import { loadPdfjs } from "@/lib/pdf/pdfjs";

type Loaded =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; pdf: PDFDocumentProxy; pageWidth: number; pageHeight: number };

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2];

function PdfPage({
  pdf,
  pageNumber,
  scale,
  width,
  height,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  width: number;
  height: number;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  // Pages are drawn only once they come near the screen, so long files open quickly.
  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const target = canvas.current;
    if (!visible || !target) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    void (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const ratio = window.devicePixelRatio || 1;
      target.width = Math.floor(viewport.width * ratio);
      target.height = Math.floor(viewport.height * ratio);
      target.style.width = `${viewport.width}px`;
      target.style.height = `${viewport.height}px`;
      const context = target.getContext("2d");
      if (!context) return;
      task = page.render({
        canvas: target,
        canvasContext: context,
        viewport,
        ...(ratio !== 1 ? { transform: [ratio, 0, 0, ratio, 0, 0] } : {}),
      });
      await task.promise;
    })().catch(() => {
      // A cancelled draw (zoom changed, page left) is expected.
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, scale, visible]);

  return (
    <div
      ref={holder}
      className="mx-auto bg-paper shadow-sheet"
      style={{ width, minHeight: height }}
    >
      <canvas ref={canvas} role="img" aria-label={`Page ${pageNumber} of ${pdf.numPages}`} />
    </div>
  );
}

/**
 * PDF preview. The bytes come from GET …/content (S4) with the session cookie and are
 * handed to PDF.js; no link to the file is ever created.
 */
export function PdfViewer({ caseId, fileId }: { caseId: string; fileId: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const frame = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let task: { destroy: () => Promise<void> } | null = null;
    setLoaded({ status: "loading" });
    void (async () => {
      const [pdfjs, content] = await Promise.all([
        loadPdfjs(),
        api.sources.content(caseId, fileId, "inline", { signal: controller.signal }),
      ]);
      const data = new Uint8Array(await content.blob.arrayBuffer());
      const loading = pdfjs.getDocument({ data });
      task = loading;
      const pdf = await loading.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (controller.signal.aborted) return;
      setLoaded({ status: "ready", pdf, pageWidth: first.width, pageHeight: first.height });
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) setLoaded({ status: "error", error });
    });
    return () => {
      controller.abort();
      void task?.destroy();
    };
  }, [caseId, fileId, attempt]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setFrameWidth(element.clientWidth));
    observer.observe(element);
    setFrameWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  const fitScale =
    loaded.status === "ready" && frameWidth > 0
      ? Math.min(Math.max((frameWidth - 48) / loaded.pageWidth, 0.3), 1.5)
      : 1;
  const scale = zoom === "fit" ? fitScale : zoom;
  const step = (direction: 1 | -1) => {
    const next =
      direction === 1
        ? ZOOM_STEPS.find((z) => z > scale + 0.01)
        : [...ZOOM_STEPS].reverse().find((z) => z < scale - 0.01);
    if (next !== undefined) setZoom(next);
  };

  return (
    <div className="overflow-hidden rounded-lg border bg-muted">
      <div className="flex items-center justify-between gap-3 border-b bg-card px-3 py-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {loaded.status === "ready"
            ? `${loaded.pdf.numPages} ${loaded.pdf.numPages === 1 ? "page" : "pages"}`
            : loaded.status === "loading"
              ? "Opening…"
              : ""}
        </p>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom out"
            disabled={loaded.status !== "ready" || scale <= (ZOOM_STEPS[0] ?? 0.5)}
            onClick={() => step(-1)}
          >
            <Minus aria-hidden />
          </Button>
          <span className="w-12 text-center text-xs tabular-nums">{Math.round(scale * 100)}%</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom in"
            disabled={loaded.status !== "ready" || scale >= (ZOOM_STEPS.at(-1) ?? 2)}
            onClick={() => step(1)}
          >
            <Plus aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={loaded.status !== "ready" || zoom === "fit"}
            onClick={() => setZoom("fit")}
          >
            Fit width
          </Button>
        </div>
      </div>

      <div ref={frame} className="max-h-[75vh] min-h-96 overflow-auto p-6">
        {loaded.status === "loading" ? (
          <div role="status" aria-label="Opening the PDF" className="mx-auto max-w-2xl">
            <Skeleton className="aspect-[1/1.414] w-full" />
          </div>
        ) : null}
        {loaded.status === "error" ? (
          <ErrorState
            error={loaded.error}
            title={
              isApiError(loaded.error)
                ? "The preview could not be loaded"
                : "This PDF could not be displayed"
            }
            onRetry={() => setAttempt((n) => n + 1)}
          />
        ) : null}
        {loaded.status === "ready" ? (
          <div className="space-y-6">
            {Array.from({ length: loaded.pdf.numPages }, (_, i) => (
              <PdfPage
                key={i}
                pdf={loaded.pdf}
                pageNumber={i + 1}
                scale={scale}
                width={loaded.pageWidth * scale}
                height={loaded.pageHeight * scale}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
