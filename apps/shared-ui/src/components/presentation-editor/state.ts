import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";

// Canvas changes stay in the engine. Chrome subscribes only to values it draws.
export function usePresentationValue<T>(editor: PptxEditorInstance, select: (snapshot: EditorSnapshot) => T) {
  const subscribe = useCallback((notify: () => void) => editor.subscribe(notify), [editor]);
  const read = useMemo(() => {
    let value = select(editor.snapshot());
    let key = JSON.stringify(value);
    return () => {
      const next = select(editor.snapshot());
      const nextKey = JSON.stringify(next);
      if (key !== nextKey) { key = nextKey; value = next; }
      return value;
    };
  }, [editor, select]);
  return useSyncExternalStore(subscribe, read);
}
