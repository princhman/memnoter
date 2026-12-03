import assert from "node:assert/strict";
import { test } from "node:test";
import { fileFolderLayout } from "../src/lib/file-folders.ts";

const folder = (id, parent_id, deleted = false) => ({
  kind: "folder", id, name: id, parent_id, sort_order: 0, deleted,
});
const placement = (id, folder_id) => ({ kind: "placement", id, folder_id, sort_order: 0 });

test("nested folders release children and PDFs through deleted parents", () => {
  const items = [
    folder("root", null), folder("deleted", "root", true), folder("also-deleted", "deleted", true),
    folder("child", "also-deleted"), folder("orphan", "missing"), folder("removed-root", "missing", true),
    placement("placed", "child"), placement("released", "also-deleted"), placement("unfiled", "removed-root"),
    placement("unknown", "root"),
  ];
  const layout = fileFolderLayout(items, ["placed", "released", "unfiled", "new"].map(id => ({ id })));
  assert.deepEqual(layout.folders.map(({ id, folderId }) => [id, folderId]), [
    ["child", "root"], ["orphan", null], ["root", null],
  ]);
  assert.deepEqual(layout.locations, new Map([
    ["placed", "child"], ["released", "root"], ["unfiled", null],
  ]));
});

test("cycles release the lowest ID regardless of row order", () => {
  const items = [
    folder("branch", "c"), folder("c", "a"), folder("b", "c", true),
    folder("a", "b"), folder("self", "self"),
  ];
  for (const rows of [items, [...items].reverse()]) {
    assert.deepEqual(fileFolderLayout(rows, []).folders.map(({ id, folderId }) => [id, folderId]), [
      ["a", null], ["branch", "c"], ["c", "a"], ["self", null],
    ]);
  }
});
