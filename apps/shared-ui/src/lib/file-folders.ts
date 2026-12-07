type FolderItem = {
  kind: "folder";
  id: string;
  name: string;
  parent_id: string | null;
  module_id?: string;
  sort_order: number;
  deleted: boolean;
};

type PlacementItem = {
  kind: "placement";
  id: string;
  folder_id: string | null;
  sort_order: number;
};

export type FileFolderItem = FolderItem | PlacementItem;
export type FileFolder = Pick<FolderItem, "id" | "name"> & { folderId: string | null; moduleId?: string };
export type FileFolderSource = { kind: "folder" | "document"; id: string; folderId: string | null };

export function fileFolderLayout(items: FileFolderItem[], documents: { id: string }[]) {
  const folders = new Map(items.filter(item => item.kind === "folder").map(item => [item.id, item]));
  const parents = new Map<string, string | null>();
  for (const id of folders.keys()) {
    if (parents.has(id)) continue;
    const path = new Set<string>();
    let parent: string | null = id;
    while (parent !== null && !parents.has(parent)) {
      const folder = folders.get(parent);
      if (!folder) break;
      if (path.has(parent)) {
        // Cut the link from the lowest ID in the cycle, regardless of row order.
        const chain = [...path];
        const cycle = chain.slice(chain.indexOf(parent));
        const root = cycle.reduce((lowest, id) => id < lowest ? id : lowest);
        parents.set(root, null);
        break;
      }
      path.add(parent);
      parent = folder.parent_id;
    }
    for (const child of path) {
      if (parents.has(child)) continue;
      const parent = folders.get(child)?.parent_id ?? null;
      parents.set(child, parent !== null && folders.has(parent) ? parent : null);
    }
  }

  // Resolve tombstone chains without changing the placements or child rows.
  const released = new Map<string, string | null>();
  const liveParent = (id: string | null) => {
    const path: string[] = [];
    let parent = id;
    while (parent !== null && folders.get(parent)?.deleted) {
      if (released.has(parent)) {
        parent = released.get(parent) ?? null;
        break;
      }
      path.push(parent);
      parent = parents.get(parent) ?? null;
    }
    if (parent !== null && !folders.has(parent)) parent = null;
    for (const deleted of path) released.set(deleted, parent);
    return parent;
  };

  const known = new Set(documents.map(doc => doc.id));
  const locations = new Map<string, string | null>();
  for (const item of items) {
    if (item.kind === "placement" && known.has(item.id)) {
      locations.set(item.id, liveParent(item.folder_id));
    }
  }
  return {
    folders: [...folders.values()].filter(item => !item.deleted)
      // Legacy and newly created folders have rank zero and stay alphabetical after ranked siblings.
      .sort((a, b) => Number(a.sort_order === 0) - Number(b.sort_order === 0)
        || a.sort_order - b.sort_order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map(({ id, name, module_id }): FileFolder => ({
        id, name, moduleId: module_id, folderId: liveParent(parents.get(id) ?? null),
      })),
    locations,
  };
}

export function canMoveTo(source: FileFolderSource, target: string | null, folders: Map<string, FileFolder>) {
  if (target === source.folderId) return false;
  if (source.kind === "document") return true;
  for (let ancestor = target; ancestor !== null; ancestor = folders.get(ancestor)?.folderId ?? null) {
    if (ancestor === source.id) return false;
  }
  return true;
}
