import test from "node:test";
import assert from "node:assert/strict";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { addedWords } from "../src/lib/added-words.ts";
import { homeActivity } from "../src/lib/home-activity.ts";

test("writing counts new words once and ignores remote changes and formatting", () => {
  const schema = new Schema({ nodes: { doc: {content: "text*"}, text: {} }, marks: { bold: {} } });
  let state = EditorState.create({ schema });
  let count = 0;
  for (const c of "Hello світ") {
    const tr = state.tr.insertText(c);
    count += addedWords(tr);
    state = state.apply(tr);
  }
  assert.equal(count, 2);
  assert.equal(addedWords(state.tr.addMark(0, 4, schema.mark("bold"))), 0);
  assert.equal(addedWords(state.tr.insertText(" more text").setMeta(ySyncPluginKey, { isChangeOrigin: true })), 0);
  assert.equal(addedWords(state.tr.insertText(" two words")), 2);
});

test("module scope covers the calendar, notes, time and memory including earlier cards", () => {
  const row = { moduleId: "a", day: "2026-01-12", reviews: 1, words: 0, activeMs: 2000, studiedDelta: 1, longDelta: 0, sectionId: null };
  const rows = [row, {...row, moduleId: "b"}, {...row, day: "2024-01-12", longDelta: 1},
    {...row, day: "2025-01-12", sectionId: "chapter", studiedDelta: 0}];
  const result = homeActivity(rows, new Date(2026, 0, 12), "a");
  assert.equal(result.days.size, 1);
  assert.deepEqual(result.days.get(row.day), [row]);
  assert.deepEqual(result.subjects, [["a", 2000]]);
  assert.equal(result.months[0].long, 1);
  assert.equal(result.months[5].studied, 2);
  assert.equal(result.notes[0].sectionId, "chapter");
});
