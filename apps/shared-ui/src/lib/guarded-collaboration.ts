import Collaboration, { type CollaborationOptions } from "@tiptap/extension-collaboration";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey, type PluginView } from "@tiptap/pm/state";
import { ProsemirrorBinding, ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import type { Transaction } from "yjs";
import { hasUnknownContent } from "./schema-compatibility";
import { orderedBlocks, SECTION_ORDER_ROOT, writeOrderedBlocks } from "./section-order";

// Only prepared React editors opt in. Unmounted/abandoned renders do not
// retain a document or run a second binding for the same editor.
const afterMount = new WeakMap<Editor, (() => void) | null>();
export function deferInitialBinding(editor: Editor) {
  afterMount.set(editor, null);
}
export function startInitialBinding(editor: Editor) {
  const start = afterMount.get(editor);
  afterMount.delete(editor);
  if (!editor.isDestroyed) start?.();
}

const compatibilityKey = new PluginKey("schemaCompatibility");
export function isSchemaReadOnly(editor: Editor) {
  return compatibilityKey.getState(editor.state) === true;
}

// All note editors, including hidden backfill editors, use this binding.
export const GuardedCollaboration = Collaboration.extend<CollaborationOptions & { projectSections?: boolean }>({
  addProseMirrorPlugins() {
    const fragment = this.options.fragment ?? this.options.document!.getXmlFragment(this.options.field);
    const doc = fragment.doc!;
    const editor = this.editor;
    let blocked = hasUnknownContent(fragment, editor.schema);
    let syncView: PluginView | undefined;
    const projectsSections = this.options.projectSections !== false && Object.is(doc.share.get("default"), fragment);
    if (projectsSections) {
      this.options.ySyncOptions = {
        ...this.options.ySyncOptions,
        rootProjection: { read: () => orderedBlocks(fragment), write: writeOrderedBlocks },
      };
    }
    const plugins: Plugin[] = this.parent?.() ?? [];
    const sync = plugins.find(plugin => plugin.spec.key === ySyncPluginKey)!;
    const originalView = sync.spec.view!;
    // Neither first render nor subsequent PM transactions may enter the binding
    // after quarantine. editable:false alone does NOT stop y-tiptap write-back.
    sync.spec.view = view => {
      const start = () => {
        if (!blocked) syncView = originalView(view);
        else this.options.onFirstRender?.();
      };
      if (afterMount.has(editor)) afterMount.set(editor, () => {
        const previous = view.state;
        start();
        // EditorContent normally updates the view after ySync has rendered.
        // Preserve that write-back for appended repairs, e.g. missing TOC ids.
        if (!blocked) syncView?.update?.(view, previous);
      });
      else start();
      return {
        update: (current, previous) => { if (!blocked) syncView?.update?.(current, previous); },
        destroy: () => {
          if (afterMount.has(editor)) afterMount.set(editor, null);
          syncView?.destroy?.();
          syncView = undefined;
        },
      };
    };
    const check = (transaction: Transaction) => {
      if (blocked || transaction.changed.size === 0 || !hasUnknownContent(fragment, editor.schema)) return;
      blocked = true;
      // beforeObserverCalls runs before XmlFragment.observeDeep, for every
      // source of updates (disk/cache, sync, native applyRemote, pending saves).
      syncView?.destroy?.();
      syncView = undefined;
      yUndoPluginKey.getState(editor.state)?.undoManager.clear();
      editor.setEditable(false, false);
      editor.view.dispatch(editor.state.tr.setMeta(compatibilityKey, true));
    };
    const renderOrder = (transaction: Transaction) => {
      const order = doc.share.get(SECTION_ORDER_ROOT);
      // A transaction that also changed the fragment already rendered through
      // y-tiptap's deep observer. Map-only moves and their undo render here.
      if (blocked || !order || !transaction.changed.has(order) || [...transaction.changedParentTypes.keys()].some(type => Object.is(type, fragment))) return;
      const binding: unknown = ySyncPluginKey.getState(editor.state)?.binding;
      if (binding instanceof ProsemirrorBinding) binding._typeChanged([], transaction);
    };
    return [new Plugin({
      key: compatibilityKey,
      state: { init: () => blocked, apply: () => blocked },
      props: { editable: () => !blocked },
      filterTransaction: transaction => !blocked || !transaction.docChanged,
      view: () => {
        if (blocked) editor.setEditable(false, false);
        doc.on("beforeObserverCalls", check);
        if (projectsSections) doc.on("afterTransaction", renderOrder);
        return { destroy: () => {
          doc.off("beforeObserverCalls", check);
          if (projectsSections) doc.off("afterTransaction", renderOrder);
        } };
      },
    }), ...plugins];
  },
});
