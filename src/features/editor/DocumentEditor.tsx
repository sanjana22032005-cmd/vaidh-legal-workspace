import type { Editor } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Bold, Italic, List, ListOrdered, Redo2, Undo2 } from "lucide-react";
import { forwardRef, useImperativeHandle, useMemo, useRef, type ReactNode } from "react";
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
import { editorExtensions } from "./extensions";

export interface DocumentEditorHandle {
  /** Replaces the content (other people's changes), keeping the cursor in its block. */
  setBlocks(blocks: Block[]): void;
  /** Scrolls a block into view and marks it briefly. */
  showBlock(blockId: string): void;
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
      className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 border-b bg-card/95 px-3 py-1.5 backdrop-blur-sm"
    >
      <ToolButton label="Body text" active={state.paragraph} onClick={() => editor.chain().focus().setNode(NODE_PARAGRAPH).run()}>
        Text
      </ToolButton>
      {([1, 2, 3] as const).map((level) => (
        <ToolButton
          key={level}
          label={`Heading ${level}`}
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
  { initialBlocks: Block[]; editable: boolean; onChange: (blocks: Block[]) => void }
>(function DocumentEditor({ initialBlocks, editable, onChange }, ref) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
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
          class: "vaidh-doc min-h-[60vh] px-6 py-10 sm:px-14 sm:py-14",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": "Draft text",
        },
      },
      onUpdate: ({ editor: e }) => onChangeRef.current(docToBlocks(e.getJSON() as DocNode)),
    },
    [extensions],
  );

  if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);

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
    }),
    [editor],
  );

  return (
    <div className="overflow-clip rounded-lg border bg-paper shadow-sheet">
      {editor && editable ? <Toolbar editor={editor} /> : null}
      <EditorContent editor={editor} />
    </div>
  );
});
