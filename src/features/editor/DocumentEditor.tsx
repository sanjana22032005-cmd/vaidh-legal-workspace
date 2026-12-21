import type { Editor } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Bold, Italic, List, ListOrdered, Redo2, Undo2 } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, type ReactNode } from "react";
import type { Block } from "@/lib/api";
import {
  LIST_BULLET,
  LIST_NUMBERED,
  NODE_HEADING,
  NODE_LIST_ITEM,
  NODE_PARAGRAPH,
  blocksToDoc,
  docToBlocks,
  type DocNode,
} from "@/lib/sync/blocks";
import { cn } from "@/lib/utils";
import {
  commentMarksKey,
  editorExtensions,
  presenceMarksKey,
  type CommentMarksState,
  type PresenceMarksState,
} from "./extensions";

export interface DocumentEditorHandle {
  /** Replaces the content (other people's changes), keeping the cursor in its block. */
  setBlocks(blocks: Block[]): void;
  /** Scrolls a block into view and marks it briefly. */
  showBlock(blockId: string): void;
  /** Inserts text at the current cursor position, preserving TipTap undo/redo and live sync. */
  insertAtCursor(text: string): boolean;
}

/** The paragraph the reader last clicked in, with the passage they selected inside it, if any. */
export interface BlockAnchor {
  blockId: string;
  /** The paragraph's text as shown. */
  text: string;
  /** Offsets into `text`; equal when nothing is selected. */
  start: number;
  end: number;
}

function blockElement(node: Node | null, root: HTMLElement): HTMLElement | null {
  const element = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  const block = element?.closest<HTMLElement>("[data-block-id]") ?? null;
  return block && root.contains(block) ? block : null;
}

function offsetIn(block: HTMLElement, container: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(container, offset);
  return range.toString().length;
}

/** Reads the browser selection, so it works the same in a read-only draft. */
function readAnchor(root: HTMLElement): BlockAnchor | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const block = blockElement(range.startContainer, root);
  const blockId = block?.dataset["blockId"];
  if (!block || !blockId) return null;
  const text = block.textContent ?? "";
  const start = offsetIn(block, range.startContainer, range.startOffset);
  // A selection that runs into another paragraph counts as the first paragraph only.
  const sameBlock = blockElement(range.endContainer, root) === block;
  const end = sameBlock ? offsetIn(block, range.endContainer, range.endOffset) : start;
  return { blockId, text, start, end: Math.max(start, end) };
}

function ToolButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      // Keep the cursor in the draft when a tool is clicked.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4",
        active && "bg-accent text-accent-foreground hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      paragraph: e.isActive(NODE_PARAGRAPH),
      h1: e.isActive(NODE_HEADING, { level: 1 }),
      h2: e.isActive(NODE_HEADING, { level: 2 }),
      h3: e.isActive(NODE_HEADING, { level: 3 }),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      bullet: e.isActive(NODE_LIST_ITEM, { kind: LIST_BULLET }),
      numbered: e.isActive(NODE_LIST_ITEM, { kind: LIST_NUMBERED }),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const list = (kind: string, active: boolean) => () =>
    active
      ? editor.chain().focus().setNode(NODE_PARAGRAPH).run()
      : editor.chain().focus().setNode(NODE_LIST_ITEM, { kind, depth: 0 }).run();
  const divider = <span className="mx-1 h-5 w-px bg-border" aria-hidden />;

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 px-2.5 py-1.5"
    >
      <ToolButton label="Body text" active={state.paragraph} onClick={() => editor.chain().focus().setNode(NODE_PARAGRAPH).run()}>
        Text
      </ToolButton>
      {([1, 2, 3] as const).map((level) => (
        <ToolButton
          key={level}
          label={`H${level}: heading ${level}`}
          active={[state.h1, state.h2, state.h3][level - 1] ?? false}
          onClick={() => editor.chain().focus().setNode(NODE_HEADING, { level }).run()}
        >
          H{level}
        </ToolButton>
      ))}
      {divider}
      <ToolButton label="Bold" active={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold aria-hidden />
      </ToolButton>
      <ToolButton label="Italic" active={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic aria-hidden />
      </ToolButton>
      {divider}
      <ToolButton label="Bulleted list" active={state.bullet} onClick={list(LIST_BULLET, state.bullet)}>
        <List aria-hidden />
      </ToolButton>
      <ToolButton label="Numbered list" active={state.numbered} onClick={list(LIST_NUMBERED, state.numbered)}>
        <ListOrdered aria-hidden />
      </ToolButton>
      {divider}
      <ToolButton label="Undo" disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()}>
        <Undo2 aria-hidden />
      </ToolButton>
      <ToolButton label="Redo" disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()}>
        <Redo2 aria-hidden />
      </ToolButton>
    </div>
  );
}

/**
 * The draft as rich text (TipTap). It knows nothing about the server: it takes blocks,
 * reports blocks, and can have its content replaced from outside.
 */
export const DocumentEditor = forwardRef<
  DocumentEditorHandle,
  {
    initialBlocks: Block[];
    editable: boolean;
    onChange: (blocks: Block[]) => void;
    /** Paragraphs with open comments, and the paragraph of the selected comment. */
    commentMarks?: CommentMarksState;
    /** Blocks other people are working in, with their names. */
    presenceMarks?: PresenceMarksState;
    /** Called when the reader clicks in a paragraph or selects a passage. */
    onAnchorChange?: (anchor: BlockAnchor) => void;
    label?: string;
    /** Shown above the text and kept in view while the draft scrolls (save state, actions). */
    header?: ReactNode;
  }
>(function DocumentEditor({ initialBlocks, editable, onChange, commentMarks, presenceMarks, onAnchorChange, label = "Draft text", header }, ref) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onAnchorRef = useRef(onAnchorChange);
  onAnchorRef.current = onAnchorChange;
  // The first content only; later content arrives through setBlocks.
  const initial = useRef(initialBlocks);
  const extensions = useMemo(() => editorExtensions("Start writing the draft…"), []);

  const editor = useEditor(
    {
      extensions,
      content: blocksToDoc(initial.current),
      editable,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          class: "vaidh-doc min-h-[60vh] px-5 py-8 sm:px-12 sm:py-12",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": label,
        },
      },
      onUpdate: ({ editor: e }) => onChangeRef.current(docToBlocks(e.getJSON() as DocNode)),
    },
    [extensions],
  );

  if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);

  useEffect(() => {
    if (!editor || !commentMarks) return;
    editor.view.dispatch(editor.state.tr.setMeta(commentMarksKey, commentMarks));
  }, [editor, commentMarks]);

  useEffect(() => {
    if (!editor || !presenceMarks) return;
    editor.view.dispatch(editor.state.tr.setMeta(presenceMarksKey, presenceMarks));
  }, [editor, presenceMarks]);

  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom;
    // A selection elsewhere on the page (the comment box, a button) keeps the last paragraph.
    const onSelection = () => {
      const anchor = readAnchor(root);
      if (anchor) onAnchorRef.current?.(anchor);
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [editor]);

  useImperativeHandle(
    ref,
    () => ({
      setBlocks(blocks) {
        if (!editor) return;
        // Remember which block the cursor is in, and where.
        const { $from } = editor.state.selection;
        const blockId = $from.depth > 0 ? ($from.node(1).attrs["blockId"] as string | null) : null;
        const offset = $from.parentOffset;
        editor.commands.setContent(blocksToDoc(blocks), { emitUpdate: false });
        if (!blockId) return;
        editor.state.doc.forEach((node, pos) => {
          if (node.attrs["blockId"] === blockId) {
            editor.commands.setTextSelection(pos + 1 + Math.min(offset, node.content.size));
          }
        });
      },
      showBlock(blockId) {
        const element = editor?.view.dom.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
        if (!element) return;
        element.scrollIntoView({ behavior: "smooth", block: "center" });
        element.dataset["flash"] = "true";
        setTimeout(() => delete element.dataset["flash"], 1800);
      },
      insertAtCursor(text) {
        if (!editor || !editor.isEditable) return false;
        const clean = text.trim();
        if (!clean) return false;
        return editor.chain().focus().insertContent(clean).run();
      },
    }),
    [editor],
  );

  return (
    <div className="panel overflow-clip">
      {header || (editor && editable) ? (
        <div className="top-12 z-10 divide-y border-b bg-card sm:sticky">
          {header}
          {editor && editable ? <Toolbar editor={editor} /> : null}
        </div>
      ) : null}
      <EditorContent editor={editor} />
    </div>
  );
});
