import type { Editor } from "@tiptap/core";
import { Plugin, type PluginKey } from "@tiptap/pm/state";
import { action, matchesShortcut } from "@/lib/shortcuts";
import { isLinkEditorOpen } from "@/lib/link-editor";
import { IS_APPLE } from "@/lib/platform";
import { noteInsertShortcuts, type InsertCommandOptions } from "./insert-menu";
import { alignTable } from "@/lib/table-alignment";
import { tableActions, tableAlignments } from "./table-bubble-actions";

export function noteInsertCommands(editor: Editor, options: InsertCommandOptions) {
  return noteInsertShortcuts.map(item => ({
    ...action(item.notesShortcut),
    icon: item.icon,
    keywords: item.keywords,
    run: () => {
      if (editor.isDestroyed || !editor.isEditable || item.when?.(editor, options) === false) return false;
      const { head, empty } = editor.state.selection;
      if (!empty) editor.commands.setTextSelection(head);
      item.run(editor, { from: head, to: head }, options);
      return true;
    },
  }));
}

export function noteShortcutPlugin(editor: Editor, options: InsertCommandOptions, suggestionKey: PluginKey) {
  const commands = [
    ...noteInsertCommands(editor, options),
    ...(options.sections === false ? [] : [{ ...action("section.parent"), run: () => editor.commands.insertSection("parent") },
    { ...action("section.headingAbove"), run: () => editor.can().insertHeadingAbove() &&
      editor.chain().setTextSelection(editor.state.selection.head).insertHeadingAbove().run() }]),
    ...(options.flashcards === false ? [] : [...(["list", "block"] as const).flatMap(kind => [
      { ...action(`card.insert.${kind}`), run: () => editor.commands.insertGroupCard(kind) },
      { ...action(`card.make.${kind}`), run: () => editor.commands.makeGroupCard(kind) },
      { ...action(`card.remove.${kind}`), run: () => editor.commands.removeGroupCard(kind) },
    ]),
    { ...action("card.joinClozes"), run: () => editor.commands.joinClozes() },
    { ...action("card.makeNote"), run: () => editor.commands.makeClozeNote() }]),
    ...[...tableActions.map(([, command]) => command), "toggleHeaderRow" as const].map(command => ({
      ...action(`table.${command}`),
      run: () => editor.isActive("table") && editor.can()[command]() && editor.commands[command](),
    })),
    ...tableAlignments.map(([value]) => ({
      ...action(`table.align.${value}`),
      run: () => editor.isActive("table") && alignTable(editor, value),
    })),
  ];
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (!editor.isEditable || !view.hasFocus() || event.defaultPrevented ||
            event.isComposing || view.composing || event.keyCode === 229) return false;
        const mod = IS_APPLE ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey && !event.getModifierState("AltGraph");
        if (event.target !== view.dom || !mod) return false;
        const command = commands.find(({ keys }) => {
          // Option and Shift may translate the digit into a different character.
          const digit = keys.match(/-(\d)$/)?.[1];
          if (digit && event.code === `Digit${digit}`) return event.altKey && event.shiftKey;
          return matchesShortcut(event, keys);
        });
        if (!command || suggestionKey.getState(view.state)?.active || isLinkEditorOpen(view.state)) return false;
        // A portalled dialog can be visible before its input receives focus.
        if (Array.from(view.dom.ownerDocument.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-editor-context-menu]',
        )).some(element => element.getClientRects().length > 0)) return false;
        // Holding a key must not repeatedly insert blocks or delete table rows.
        return event.repeat || command.run();
      },
    },
  });
}
