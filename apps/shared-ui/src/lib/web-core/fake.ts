import type { Module } from "../types";
import type { FileType, GetContentResponse } from "../content";
import type { WebCore } from "./protocol";
import { openStore, readRecord, writeRecord } from "./storage";

type PreviewState = {
  modules: Module[];
  notes: Record<string, GetContentResponse>;
  bytes: Record<string, Uint8Array>;
  sidebar: unknown[];
  nextUpdate: number;
};

const emptyState = (): PreviewState => ({ modules: [], notes: {}, bytes: {}, sidebar: [], nextUpdate: 0 });

// Development substitute for the generated WASM package. Nothing here can
// write the real database or enable cloud sync. Persist the in-memory model
// after mutations so the web preview can exercise the app's reload path.
export function createFakeCore() {
  let state = emptyState();
  let database: IDBDatabase;
  let dirty = false;
  const staged = new Map<string, Uint8Array>();

  function execute(command: string, args: Record<string, unknown>) {
    const moduleId = args.moduleId as string;
    const module = () => {
      const result = state.modules.find(entry => entry.id === moduleId);
      if (!result) throw new Error("Module not found");
      return result;
    };
    const note = () => state.notes[module().id];
    switch (command) {
      case "modules": return state.modules;
      case "create_module": {
        const id = crypto.randomUUID();
        state.modules.push({ id, name: args.name as string, heading_numbering: false });
        state.notes[id] = { state: [], updates: [], files: [] };
        dirty = true;
        return id;
      }
      case "rename_module":
        module().name = args.name as string;
        dirty = true;
        return null;
      case "set_module_numbering":
        module().heading_numbering = args.enabled === true;
        dirty = true;
        return null;
      case "delete_module":
        for (const file of note().files) delete state.bytes[file.path];
        state.modules = state.modules.filter(entry => entry.id !== moduleId);
        delete state.notes[moduleId];
        dirty = true;
        return null;
      case "get_content": return note();
      case "add_update": {
        const content = note();
        const update = { id: ++state.nextUpdate, bytes: args.bytes as number[] };
        content.updates.push(update);
        dirty = true;
        return update;
      }
      case "save_compaction": {
        const content = note();
        content.state = args.newState as number[];
        content.updates = content.updates.filter(update => update.id > (args.updateId as number));
        dirty = true;
        return null;
      }
      case "sidebar_items": return state.sidebar;
      case "save_sidebar_items":
        state.sidebar = args.items as unknown[];
        dirty = true;
        return null;
      case "save_file": {
        const content = note();
        const id = crypto.randomUUID();
        const file: FileType = { id, path: `files/${id}`, file_type: args.mimeType as string };
        state.bytes[file.path] = Uint8Array.from(args.bytes as number[]);
        content.files.push(file);
        dirty = true;
        return file;
      }
      case "resolve_card_image":
      case "read_file": {
        const file = Object.values(state.notes).flatMap(content => content.files).find(file => file.id === args.fileId);
        if (!file) throw new Error("Image is unavailable");
        return command === "resolve_card_image" ? file.path : { bytes: Array.from(state.bytes[file.path]), file_type: file.file_type };
      }
      case "sync_status": return { generation: "preview", account: null, cursor: 0, pending: 0, offlinePreview: true };
      case "document_ownership_moves_enabled":
      case "question_bank_enabled": return false;
      case "index_note":
      case "publish_dirty_documents": return null;
      case "card_schedules":
      case "cleanup_files":
      case "due_cards":
      case "due_counts":
      case "file_folder_items":
      case "list_backups":
      case "list_documents":
      case "search_notes":
      case "sync_cards":
      case "unindexed_card_modules":
      case "unindexed_modules": return [];
      default: throw new Error(`Development core does not implement ${command}`);
    }
  }

  const core: WebCore = {
    async init() {
      database = await openStore("memnoter-web-preview");
      state = (await readRecord<PreviewState>(database, "state")) ?? emptyState();
    },
    call: (command, argsJson) => JSON.stringify(execute(command, JSON.parse(argsJson))),
    set_event_listener() {},
    read_file(path) {
      const bytes = staged.get(path) ?? (Object.prototype.hasOwnProperty.call(state.bytes, path) ? state.bytes[path] : null);
      if (!bytes) throw new Error("File not found");
      return bytes.slice();
    },
    write_file(path, bytes) {
      staged.set(path, bytes);
    },
  };

  return { core, async flush() {
    if (!dirty) return;
    dirty = false;
    try {
      await writeRecord(database, "state", state);
    } catch (error) {
      // A failed write must not leak an unacknowledged change into a retry.
      state = (await readRecord<PreviewState>(database, "state")) ?? emptyState();
      throw error;
    }
  } };
}
