/**
 * The editor's document: a flat list of blocks, one top-level node per canonical block
 * (paragraph, heading, list item), each carrying its `block_id`.
 */
import { Extension, Node, mergeAttributes, type Extensions } from "@tiptap/core";
import Bold from "@tiptap/extension-bold";
import Document from "@tiptap/extension-document";
import Heading from "@tiptap/extension-heading";
import Italic from "@tiptap/extension-italic";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { uuid } from "@/lib/ids";
import { LIST_BULLET, NODE_HEADING, NODE_LIST_ITEM, NODE_PARAGRAPH } from "@/lib/sync/blocks";

const BLOCK_NODES = [NODE_PARAGRAPH, NODE_HEADING, NODE_LIST_ITEM];
export const MAX_LIST_DEPTH = 4;

/**
 * Every block has a `block_id` that stays with it. A new block (Enter, paste) gets a new
 * ID; a copy of an existing block never keeps the original's ID.
 */
const BlockIdentity = Extension.create({
  name: "blockIdentity",

  addGlobalAttributes() {
    return [
      {
        types: BLOCK_NODES,
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute("data-block-id"),
            renderHTML: (attrs) => (attrs["blockId"] ? { "data-block-id": attrs["blockId"] as string } : {}),
          },
          lang: {
            default: null,
            parseHTML: (element) => element.getAttribute("lang"),
            renderHTML: (attrs) => (attrs["lang"] ? { lang: attrs["lang"] as string } : {}),
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("blockIdentity"),
        appendTransaction(transactions, _oldState, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const seen = new Set<string>();
          let tr: Transaction | null = null;
          state.doc.forEach((node, pos) => {
            const id = node.attrs["blockId"] as string | null;
            if (!id || seen.has(id)) {
              const fresh = uuid();
              tr = (tr ?? state.tr).setNodeAttribute(pos, "blockId", fresh);
              seen.add(fresh);
            } else {
              seen.add(id);
            }
          });
          return tr;
        },
      }),
    ];
  },
});

/** Which paragraphs carry open comments, and which one the selected comment belongs to. */
export interface CommentMarksState {
  counts: Record<string, number>;
  active: string | null;
}

export const commentMarksKey = new PluginKey<CommentMarksState>("commentMarks");

/** Marks paragraphs that have open comments. Decoration only: the document is not changed. */
const CommentMarks = Extension.create({
  name: "commentMarks",

  addProseMirrorPlugins() {
    return [
      new Plugin<CommentMarksState>({
        key: commentMarksKey,
        state: {
          init: () => ({ counts: {}, active: null }),
          apply: (tr, value) => (tr.getMeta(commentMarksKey) as CommentMarksState | undefined) ?? value,
        },
        props: {
          decorations(state) {
            const marks = commentMarksKey.getState(state);
            if (!marks) return null;
            const decorations: Decoration[] = [];
            state.doc.forEach((node, pos) => {
              const id = node.attrs["blockId"] as string | null;
              if (!id) return;
              const count = marks.counts[id] ?? 0;
              const active = marks.active === id;
              if (count === 0 && !active) return;
              decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  ...(count > 0
                    ? { "data-comments": String(count), title: count === 1 ? "1 open comment" : `${count} open comments` }
                    : {}),
                  ...(active ? { "data-comment-active": "true" } : {}),
                }),
              );
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

/** Block ID → names of the other people whose cursor is in that block. */
export type PresenceMarksState = Record<string, string[]>;

export const presenceMarksKey = new PluginKey<PresenceMarksState>("presenceMarks");

/**
 * Shows where other people are working: a marker on the block and their names beside it.
 * Decoration only: the document is not changed, and the name is drawn from an attribute,
 * so the block's text (used for comment anchors) stays exactly as written.
 */
const PresenceMarks = Extension.create({
  name: "presenceMarks",

  addProseMirrorPlugins() {
    return [
      new Plugin<PresenceMarksState>({
        key: presenceMarksKey,
        state: {
          init: () => ({}),
          apply: (tr, value) => (tr.getMeta(presenceMarksKey) as PresenceMarksState | undefined) ?? value,
        },
        props: {
          decorations(state) {
            const marks = presenceMarksKey.getState(state);
            if (!marks || Object.keys(marks).length === 0) return null;
            const decorations: Decoration[] = [];
            state.doc.forEach((node, pos) => {
              const id = node.attrs["blockId"] as string | null;
              const names = id ? marks[id] : undefined;
              if (!names || names.length === 0) return;
              const label = names.join(", ");
              decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-presence": "true" }));
              decorations.push(
                Decoration.widget(
                  pos + 1,
                  () => {
                    const flag = document.createElement("span");
                    flag.className = "presence-flag";
                    flag.contentEditable = "false";
                    flag.setAttribute("aria-hidden", "true");
                    flag.dataset["names"] = label;
                    return flag;
                  },
                  { side: -1, key: `presence:${id}:${label}`, ignoreSelection: true },
                ),
              );
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

/** A list item is a block of its own with a kind and a depth, as in the canonical model. */
const FlatListItem = Node.create({
  name: NODE_LIST_ITEM,
  group: "block",
  content: "inline*",
  defining: true,
  priority: 200,

  addAttributes() {
    return {
      kind: {
        default: LIST_BULLET,
        parseHTML: (element) => {
          const attr = element.getAttribute("data-list");
          if (attr === "ordered" || attr === "numbered") return "ordered";
          if (attr === "bullet") return LIST_BULLET;
          return element.parentElement?.tagName === "OL" ? "ordered" : LIST_BULLET;
        },
        renderHTML: (attrs) => ({
          "data-list": attrs["kind"] === "numbered" ? "ordered" : (attrs["kind"] as string),
        }),
      },
      depth: {
        default: 0,
        parseHTML: (element) => Number(element.getAttribute("data-depth") ?? 0) || 0,
        renderHTML: (attrs) => ({
          "data-depth": String(attrs["depth"]),
          style: `--depth: ${Number(attrs["depth"])}`,
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "p[data-list]" }, { tag: "li" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["p", mergeAttributes(HTMLAttributes), 0];
  },

  addKeyboardShortcuts() {
    const inItem = () => this.editor.state.selection.$from.parent.type.name === NODE_LIST_ITEM;
    const attrs = () => this.editor.state.selection.$from.parent.attrs as { kind: string; depth: number };
    const indent = (by: number) => () => {
      if (!inItem()) return false;
      const { depth } = attrs();
      const next = Math.min(MAX_LIST_DEPTH, Math.max(0, depth + by));
      return next === depth ? true : this.editor.commands.updateAttributes(NODE_LIST_ITEM, { depth: next });
    };
    return {
      Enter: () => {
        if (!inItem()) return false;
        const { $from, empty } = this.editor.state.selection;
        const { kind, depth } = attrs();
        // Enter on an empty item ends the list.
        if (empty && $from.parent.content.size === 0) return this.editor.commands.setNode(NODE_PARAGRAPH);
        return this.editor.chain().splitBlock().setNode(NODE_LIST_ITEM, { kind, depth }).run();
      },
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!inItem() || !empty || $from.parentOffset !== 0) return false;
        return this.editor.commands.setNode(NODE_PARAGRAPH);
      },
      Tab: indent(1),
      "Shift-Tab": indent(-1),
    };
  },
});

export function editorExtensions(placeholder: string): Extensions {
  return [
    Document.extend({ content: "block+" }),
    Paragraph,
    Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    FlatListItem,
    Text,
    Bold,
    Italic,
    UndoRedo,
    Placeholder.configure({ placeholder }),
    BlockIdentity,
    CommentMarks,
    PresenceMarks,
  ];
}
