import { call } from "./backend";
import { documentsKey } from "./use-documents";

export type FileFolder = { id: string; name: string; folderId: string | null };
export type FileFolderLayout = { folders: FileFolder[]; locations: Record<string, string | undefined> };
export type FileFolderSource = { kind: "folder" | "document"; id: string; folderId: string | null };
export type FileFolderEdit =
  | ({ kind: "create" } & FileFolder)
  | { kind: "rename"; id: string; name: string }
  | { kind: "delete"; id: string }
  | { kind: "moveFolder" | "moveDocument"; id: string; folderId: string | null };

export const fileFoldersKey = [...documentsKey, "folders"];
export const listFileFolders = () => call<FileFolderLayout>("file_folders");
export const editFileFolders = (edit: FileFolderEdit) => call<void>("edit_file_folders", { edit });

export function canMoveTo(source: FileFolderSource, target: string | null, folders: Map<string, FileFolder>) {
  if (target === source.folderId) return false;
  if (source.kind === "document") return true;
  for (let ancestor = target; ancestor !== null; ancestor = folders.get(ancestor)?.folderId ?? null) {
    if (ancestor === source.id) return false;
  }
  return true;
}
