/**
 * Stands in for the backend's upload pipeline (architecture §5): type check by
 * extension and magic bytes, then text blocks. Mock only.
 */
import { loadPdfjs } from "@/lib/pdf/pdfjs";
import { DOCX, PDF, type MockBlock } from "../fixtures";

const decoder = new TextDecoder();

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads one entry of a zip by name, or null when it is not a zip or has no such entry. */
export async function readZipEntry(bytes: Uint8Array, name: string): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let n = 0; n < count && at + 46 <= bytes.length; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) return null;
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const entryName = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (entryName === name) {
      const start =
        localOffset +
        30 +
        view.getUint16(localOffset + 26, true) +
        view.getUint16(localOffset + 28, true);
      const data = bytes.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method === 8) return inflateRaw(data);
      return null;
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

const xmlUnescape = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

function docxBlocks(xml: string): MockBlock[] {
  const out: MockBlock[] = [];
  let heading: string | null = null;
  for (const match of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const paragraph = match[0];
    const text = xmlUnescape(
      [...paragraph.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((t) => t[1] ?? "").join(""),
    ).trim();
    if (!text) continue;
    const isHeading = /<w:pStyle w:val="(Heading|Title)/.test(paragraph);
    if (isHeading && !/w:val="Title/.test(paragraph)) heading = text;
    out.push({
      ordinal: out.length,
      page: null,
      heading_path: isHeading && heading !== text ? null : heading,
      text,
      ...(isHeading ? { heading: true } : {}),
    });
  }
  return out;
}

async function pdfBlocks(bytes: Uint8Array): Promise<{ blocks: MockBlock[]; pages: number }> {
  const pdfjs = await loadPdfjs();
  const loading = pdfjs.getDocument({ data: bytes.slice() });
  const pdf = await loading.promise;
  const blocks: MockBlock[] = [];
  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const content = await (await pdf.getPage(pageNo)).getTextContent();
    let paragraph = "";
    let lastY: number | null = null;
    let lineHeight = 12;
    const flush = () => {
      const text = paragraph.replace(/\s+/g, " ").trim();
      if (text) blocks.push({ ordinal: blocks.length, page: pageNo, heading_path: null, text });
      paragraph = "";
    };
    for (const item of content.items) {
      if (!("str" in item)) continue;
      const y = Number(item.transform[5]);
      if (lastY !== null && Math.abs(lastY - y) > lineHeight * 1.6) flush();
      if (item.height > 0) lineHeight = item.height;
      paragraph += (paragraph && lastY !== y ? " " : "") + item.str;
      lastY = y;
    }
    flush();
  }
  const pages = pdf.numPages;
  await loading.destroy();
  return { blocks, pages };
}

export type ParseResult =
  | { ok: true; media_type: string; blocks: MockBlock[]; pages: number | null }
  | {
      ok: false;
      status: 413 | 415 | 422;
      code: "payload_too_large" | "unsupported_media_type" | "corrupt_file";
    };

export async function parseUpload(file: File): Promise<ParseResult> {
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, status: 413, code: "payload_too_large" };
  const unsupported = { ok: false, status: 415, code: "unsupported_media_type" } as const;
  const corrupt = { ok: false, status: 422, code: "corrupt_file" } as const;
  const extension = file.name.toLowerCase().split(".").pop();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const magic = decoder.decode(bytes.subarray(0, 4));

  if (extension === "pdf") {
    if (magic !== "%PDF") return unsupported;
    try {
      const parsed = await pdfBlocks(bytes);
      return { ok: true, media_type: PDF, ...parsed };
    } catch {
      return corrupt;
    }
  }
  if (extension === "docx") {
    if (!magic.startsWith("PK")) return unsupported;
    try {
      const xml = await readZipEntry(bytes, "word/document.xml");
      if (!xml) return unsupported;
      const blocks = docxBlocks(decoder.decode(xml));
      return { ok: true, media_type: DOCX, blocks, pages: null };
    } catch {
      return corrupt;
    }
  }
  return unsupported;
}
