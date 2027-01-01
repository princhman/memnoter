import { alignTable, fullWidthTable, selectedTable } from "../lib/table-alignment";
import { outline, headingId, outlineBlocks, UNTITLED_SECTION } from "../lib/outline.ts";
import { headingMathLabel } from "../lib/heading-label";
import type { Node } from "@tiptap/pm/model";
import type { EditorState, ExecCommand, NativeTodoCapture, OutlineBlock } from "./protocol";
import { sectionOffset, sectionToTop } from "./scroll.ts";
import { suppressesTextInput } from "../lib/editor-input.ts";
import type { Editor } from "@tiptap/core";
import { NodeSelection, Selection } from "@tiptap/pm/state";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { beginDrawing, commitDrawing, discardEmptyDrawing } from "./drawings";
import { getFocusedSectionPath, getFocusedSectionRange, sectionFocusKey } from "../lib/section-focus.ts";
import { currentSection } from "../lib/sections.ts";
import { sectionNumberingSwitch } from "../lib/heading-numbering.ts";
import { headingFoldKey, getFoldedRanges } from "../lib/heading-fold.ts";

// TOC deliberately skips empty headings. Native focus still needs an opaque,
// resolvable ID for every section, including empty ancestors. Position IDs are
// refreshed with state/outline on each transaction and never persisted.
function sectionId(node: Parameters<typeof headingId>[0], pos: number): string {
  const id = headingId(node);
  return typeof id === "string" && id ? id : `native-section:${pos}`;
}

function allHeadings(editor: Editor) {
  const folded = headingFoldKey.getState(editor.state)?.folded ?? [];
  return outline(editor.state.doc).map(heading => {
    const id = heading.id ?? `native-section:${heading.pos}`;
    return { id, level: heading.level, text: heading.title, pos: heading.pos, folded: folded.includes(id) };
  });
}

// Use document positions from the same state as the visibility plugins.
export function editorOutlines(editor: Editor) {
  const all = allHeadings(editor);
  const focus = getFocusedSectionRange(editor.state);
  const folded = getFoldedRanges(editor.state);
  return { allHeadings: all, headings: all.filter(item =>
    (!focus || (item.pos >= focus.from && item.pos < focus.to)) &&
    !folded.some(range => item.pos >= range.from && item.pos < range.to)) };
}

export function editorOutline(editor: Editor) {
  return editorOutlines(editor).headings;
}

const blocksByDocument = new WeakMap<Node, Map<number, OutlineBlock[]>>();

export function outlineBlockGroups(doc: Node) {
  const cached = blocksByDocument.get(doc);
  if (cached) return cached;
  const groups = new Map<number, OutlineBlock[]>();
  for (const { pos, title, headingPos } of outlineBlocks(doc)) {
    if (headingPos === null) continue;
    let text = "";
    title.forEach(child => { text += child.type.name === "inlineMath" ? headingMathLabel(child.textContent) : child.textContent; });
    const group = groups.get(headingPos) ?? [];
    group.push({ pos, text: text.trim() || "Untitled block" });
    groups.set(headingPos, group);
  }
  blocksByDocument.set(doc, groups);
  return groups;
}

export function revealOutlineTarget(editor: Editor, pos: number, focusing = false) {
  for (const range of getFoldedRanges(editor.state)) {
    if ((pos >= range.from && pos < range.to) || (focusing && range.heading === pos)) {
      editor.commands.toggleFold(range.heading);
    }
  }
  const focus = getFocusedSectionRange(editor.state);
  if (!focusing && focus && (pos < focus.from || pos >= focus.to)) editor.commands.showDocument();
}

export function readTodoCapture(editor: Editor, moduleId: string, moduleName: string): NativeTodoCapture {
  const { doc, selection } = editor.state;
  const { $head, from, to } = selection;
  const pos = $head.depth > 0 ? $head.before(1) : $head.pos;
  const heading = outline(doc).slice().reverse().find(item => item.pos <= pos);
  const title = selection.empty ? "" : doc.textBetween(from, to, " ").replace(/\s+/g, " ").trim();
  return {
    module_id: moduleId,
    title,
    source: heading?.id ? {
      type: "heading", module_id: moduleId, heading_id: heading.id, label: `${moduleName} / ${heading.title}`,
    } : undefined,
  };
}

export function editorState(editor: Editor, reduced = false): EditorState {
  const marks = ["bold", "italic", "underline", "strike", "code", "link", "highlight"].filter(mark => editor.isActive(mark));
  const focusedPos = sectionFocusKey.getState(editor.state);
  const focusedHeading = focusedPos == null ? null : editor.state.doc.nodeAt(focusedPos);
  const inTable = editor.isActive("table");
  const caretHeading = editor.state.selection.$from.parent;
  const { heading } = currentSection(editor.state);
  const sectionNode = heading ? editor.state.doc.nodeAt(heading.pos) : null;
  return {
    focusableSection: heading && sectionNode ? {
      pos: heading.pos, id: sectionId(sectionNode, heading.pos),
      title: sectionNode.textContent.trim() || UNTITLED_SECTION, level: heading.level,
    } : null,
    focusedSectionPath: getFocusedSectionPath(editor).map(crumb => ({
      id: sectionId(editor.state.doc.nodeAt(crumb.pos)!, crumb.pos),
      level: crumb.level, title: crumb.title,
    })),
    focusedSectionId: focusedHeading ? sectionId(focusedHeading, focusedPos!) : null,
    headingId: caretHeading.type.name === "heading" ? sectionId(caretHeading, editor.state.selection.$from.before()) : null,
    highlightColor: editor.isActive("highlight") ? editor.getAttributes("highlight").color : null,
    linkHref: marks.includes("link") ? editor.getAttributes("link").href ?? null : null,
    marks, blockType: editor.state.selection.$from.parent.type.name,
    headingLevel: editor.isActive("heading") ? Number(editor.getAttributes("heading").level) : null,
    bulletList: editor.isActive("bulletList"), orderedList: editor.isActive("orderedList"),
    blockquote: editor.isActive("blockquote"),
    inTable,
    tableAlignment: inTable ? editor.getAttributes("table").alignment ?? "left" : "left",
    canAlignTable: inTable && editor.isEditable && !fullWidthTable(selectedTable(editor)),
    canMergeCells: editor.can().mergeCells(), canSplitCell: editor.can().splitCell(),
    canAddRowBefore: editor.isEditable && editor.can().addRowBefore(),
    canAddRowAfter: editor.isEditable && editor.can().addRowAfter(),
    canAddColumnBefore: editor.isEditable && editor.can().addColumnBefore(),
    canAddColumnAfter: editor.isEditable && editor.can().addColumnAfter(),
    canDeleteRow: editor.isEditable && editor.can().deleteRow(),
    canDeleteColumn: editor.isEditable && editor.can().deleteColumn(),
    canDeleteTable: editor.isEditable && editor.can().deleteTable(),
    canToggleHeaderRow: editor.isEditable && editor.can().toggleHeaderRow(),
    canIndent: editor.can().sinkListItem("listItem"),
    canOutdent: editor.can().liftListItem("listItem"),
    canMakeCard: !reduced && editor.can().makeCloze(), inCloze: !reduced && editor.can().removeCloze(),
    canJoinClozes: !reduced && editor.can().joinClozes(),
    canMakeClozeNote: !reduced && editor.can().makeClozeNote(),
    canInsertListCard: editor.isEditable && !reduced && editor.can().insertGroupCard("list"),
    canInsertBlockCard: editor.isEditable && !reduced && editor.can().insertGroupCard("block"),
    canMakeListCard: editor.isEditable && !reduced && editor.can().makeGroupCard("list"),
    canMakeBlockCard: editor.isEditable && !reduced && editor.can().makeGroupCard("block"),
    inListCard: editor.isEditable && !reduced && editor.can().removeGroupCard("list"),
    inBlockCard: editor.isEditable && !reduced && editor.can().removeGroupCard("block"),
    folded: !reduced && editor.can().unfoldCurrentSection(),
    canFold: !reduced && editor.can().foldCurrentSection(),
    canUndo: editor.can().undo(), canRedo: editor.can().redo(),
    hasSelection: !editor.state.selection.empty, hasFocus: editor.isFocused, editable: editor.isEditable,
    suppressKeyboard: suppressesTextInput(editor.state.selection),
  };
}

// Keep the protocol explicit: never dispatch an arbitrary name into editor.commands.
export function execEditor(editor: Editor, command: ExecCommand, args: Record<string, unknown> = {}): boolean {
  const commands = editor.commands;
  switch (command) {
    case "insertFoldableBlock": return commands.insertFoldableBlock();
    case "insertTable": return editor.isActive("table") ? false : commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true });
    case "addRowBefore": return commands.addRowBefore();
    case "addRowAfter": return commands.addRowAfter();
    case "addColumnBefore": return commands.addColumnBefore();
    case "addColumnAfter": return commands.addColumnAfter();
    case "deleteRow": return commands.deleteRow();
    case "deleteColumn": return commands.deleteColumn();
    case "toggleHeaderRow": return commands.toggleHeaderRow();
    case "alignTable":
      if (args.alignment !== "left" && args.alignment !== "center" && args.alignment !== "right") return false;
      return alignTable(editor, args.alignment, false);
    case "mergeCells": return commands.mergeCells();
    case "splitCell": return commands.splitCell();
    case "deleteTable": return commands.deleteTable();
    case "bold": return commands.toggleBold();
    case "italic": return commands.toggleItalic();
    case "underline": return commands.toggleUnderline();
    case "strike": return commands.toggleStrike();
    case "highlight": return commands.toggleHighlight(typeof args.color === "string" ? { color: args.color } : undefined);
    case "setHighlight":
      if (typeof args.color !== "string") throw new Error("setHighlight requires color");
      return commands.setHighlight({ color: args.color });
    case "removeHighlight": return commands.unsetHighlight();
    case "code": return commands.toggleCode();
    case "paragraph": return commands.setParagraph();
    case "heading":
      if (typeof args.level !== "number" || ![1, 2, 3, 4, 5, 6].includes(args.level)) throw new Error("heading requires level 1–6");
      return commands.setHeading({ level: args.level as 1 | 2 | 3 | 4 | 5 | 6 });
    case "bulletList": return commands.toggleBulletList();
    case "orderedList": return commands.toggleOrderedList();
    case "blockquote": return commands.toggleBlockquote();
    case "inlineMath": return typeof args.tex === "string" ? commands.insertInlineMath(args.tex) : commands.toggleInlineMath();
    case "mathBlock": return commands.toggleMathBlock();
    case "link": {
      if (args.href !== null && typeof args.href !== "string") throw new Error("link requires href");
      // Edit the whole link under the caret, then restore the original selection
      // so typing after the popover closes cannot replace the whole label.
      const { selection } = editor.state;
      const chain = editor.chain().extendMarkRange("link");
      if (args.href) chain.setLink({ href: args.href });
      else chain.unsetLink();
      return chain.command(({ tr }) => {
        tr.setSelection(selection.map(tr.doc, tr.mapping));
        return true;
      }).run();
    }
    case "undo": return commands.undo();
    case "redo": return commands.redo();
    case "insertListCard": return commands.insertGroupCard("list");
    case "insertBlockCard": return commands.insertGroupCard("block");
    case "makeListCard": return commands.makeGroupCard("list");
    case "makeBlockCard": return commands.makeGroupCard("block");
    case "removeListCard": return commands.removeGroupCard("list");
    case "removeBlockCard": return commands.removeGroupCard("block");
    case "makeCard": return commands.makeCloze();
    case "removeCard": return commands.removeCloze();
    case "joinClozes": return commands.joinClozes();
    case "makeClozeNote": return commands.makeClozeNote();
    case "codeBlock": return commands.toggleCodeBlock();
    case "insertSection":
      if (args.kind !== "parent" && args.kind !== "sibling" && args.kind !== "subsection") throw new Error("insertSection requires parent, sibling or subsection");
      return commands.insertSection(args.kind);
    // These are the list keymap's Tab / Shift-Tab commands. Do not fall
    // through to prose tab insertion when the selection is outside a list.
    case "indent": return commands.sinkListItem("listItem");
    case "outdent": return commands.liftListItem("listItem");
    case "foldCurrentSection": return commands.foldCurrentSection();
    case "unfoldCurrentSection": return commands.unfoldCurrentSection();
    case "focusCurrentSection": {
      const { heading } = currentSection(editor.state);
      if (!heading) return false;
      const result = commands.showSection(heading.pos);
      sectionToTop(editor, heading.pos);
      return result;
    }
    case "showDocument": {
      const pos = sectionFocusKey.getState(editor.state);
      const offset = pos == null ? 0 : sectionOffset(editor, pos);
      const result = commands.showDocument();
      if (pos != null) sectionToTop(editor, pos, offset);
      return result;
    }
    case "insertImage":
      if (typeof args.fileId !== "string" || !args.fileId) throw new Error("insertImage requires fileId");
      return commands.insertContent({ type: "image", attrs: { fileId: args.fileId, alt: typeof args.alt === "string" ? args.alt : null } });
    case "clearImageSelection": {
      const { selection } = editor.state;
      if (!(selection instanceof NodeSelection) || !["image", "inlineImage"].includes(selection.node.type.name)) return true;
      const caret = Selection.findFrom(selection.$to, 1, true) ?? Selection.findFrom(selection.$from, -1, true)
        ?? new GapCursor(selection.$to);
      // Leave the note's content, scroll position and keyboard focus untouched.
      editor.view.dispatch(editor.state.tr.setSelection(caret).setMeta("addToHistory", false));
      return true;
    }
    case "beginDrawing": return beginDrawing(editor, args.imageId);
    case "commitDrawing": return commitDrawing(editor, args);
    case "discardEmptyDrawing": return discardEmptyDrawing(editor, args.imageId);
    case "scrollToOutlineBlock": {
      const heading = allHeadings(editor).find(item => item.id === args.headingId);
      const block = heading && outlineBlockGroups(editor.state.doc).get(heading.pos)?.find(item =>
        item.pos === args.pos && item.text === args.text);
      if (!block) return false;
      revealOutlineTarget(editor, block.pos);
      commands.setTextSelection(block.pos + 2); // Start of the details summary.
      sectionToTop(editor, block.pos);
      return true;
    }
    case "toggleSectionNumbering": {
      const heading = allHeadings(editor).find(item => item.id === args.id);
      if (!heading) throw new Error("Unknown heading id");
      const numbering = sectionNumberingSwitch(editor.state, heading.pos);
      numbering?.run(editor.view);
      return !!numbering;
    }
    case "fold":
    case "unfold":
    case "focusSection":
    case "scrollToHeading": {
      const heading = allHeadings(editor).find(item => item.id === args.id);
      if (!heading) throw new Error("Unknown heading id");
      if (args.revealHidden === true && (command === "focusSection" || command === "scrollToHeading")) {
        // Contents browses the whole tree, including folded/focused-out nodes.
        // Reveal only the target's ancestors; leave unrelated folds untouched.
        revealOutlineTarget(editor, heading.pos, command === "focusSection");
      }
      if (command === "focusSection") {
        // Outline/breadcrumb actions can target a section outside the selection.
        // Move the caret with focus so WebKit never tries to reveal hidden text.
        const result = editor.chain().setTextSelection(heading.pos + 1).showSection(heading.pos).run();
        sectionToTop(editor, heading.pos);
        return result;
      }
      if (command === "scrollToHeading") {
        // Navigation within Contents preserves the current section focus.
        // Moving the caret also prevents a later inset update returning to it.
        commands.setTextSelection(heading.pos + 1);
        sectionToTop(editor, heading.pos);
        return true;
      }
      return heading.folded === (command === "fold") || commands.toggleFold(heading.pos);
    }
    case "find":
      if (typeof args.text !== "string") throw new Error("find requires text");
      return commands.setSearchTerm(args.text);
    default: {
      const unknown: never = command;
      throw new Error(`Unknown editor command: ${unknown}`);
    }
  }
}
