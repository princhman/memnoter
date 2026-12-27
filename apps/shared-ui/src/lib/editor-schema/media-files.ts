import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { isAudioFile } from "../card-audio.ts";
import { IMAGE_TYPES } from "./images";

type Transfer = "drop" | "paste";
type Insert = (editor: Editor, files: File[], position: number, transfer: Transfer) => void;

export const MediaFiles = Extension.create<{ insert: Insert }>({
  name: "noteMediaFiles",
  addProseMirrorPlugins() {
    const insert = (event: ClipboardEvent | DragEvent, data: DataTransfer | null, position: number, transfer: Transfer) => {
      if (!this.editor.isEditable || !data?.files.length) return false;
      const files = Array.from(data.files).filter(file => IMAGE_TYPES.includes(file.type) || isAudioFile(file));
      if (!files.length) return false;
      event.preventDefault();
      event.stopPropagation();
      this.options.insert(this.editor, files, position, transfer);
      return true;
    };
    return [new Plugin({
      key: new PluginKey("noteMediaFiles"),
      props: {
        handlePaste: (view, event) => insert(event, event.clipboardData, view.state.selection.from, "paste"),
        handleDrop(view, event, _slice, moved) {
          if (moved || event.dataTransfer?.types.includes("application/x-prosemirror-slice")) return false;
          const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          return position !== undefined && insert(event, event.dataTransfer, position, "drop");
        },
      },
    })];
  },
});
