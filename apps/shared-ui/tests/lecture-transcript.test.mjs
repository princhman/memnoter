import assert from "node:assert/strict";
import { test } from "node:test";
import { chatLabel, deletion, keptPosition, showEverything, skippedRanges, transcriptRows } from "../src/lib/lecture-transcript.ts";

const line = (t, end, voice) => ({ t: t * 1000, end: end * 1000, text: `${t}`, voice });
const transcript = {
  lines: [line(0, 10, 0), line(11, 13, 1), line(14, 18, 0), line(20, 23, 1), line(24, 27, 2), line(27, 30, 0), line(31, 40, 0)],
  chats: [[19_700, 27_300]],
};
const lecturerOnly = { lecturerOnly: true, hidden: [] };
const shape = rows => rows.map(row => row.kind === "line" ? row.index : row.kind === "chat" ? `chat ${row.indexes}` : `hidden ${row.count}`);

test("lecturer only folds chats whole and marks other hidden lines", () => {
  assert.deepEqual(shape(transcriptRows(transcript, showEverything, new Set())), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(shape(transcriptRows(transcript, lecturerOnly, new Set())), [0, "hidden 1", 2, "chat 3,4", 5, 6]);
  assert.deepEqual(shape(transcriptRows(transcript, lecturerOnly, new Set([0]))), [0, "hidden 1", 2, "chat 3,4", 3, 4, 5, 6]);
  // Words inside a chat go whatever their label.
  const mislabelled = { ...transcript, lines: transcript.lines.map((l, i) => i === 3 ? { ...l, voice: 0 } : l) };
  assert.deepEqual(shape(transcriptRows(mislabelled, lecturerOnly, new Set()))[3], "chat 3,4");
  assert.equal(chatLabel([0, 64_000]), "Chat hidden, 1 min");
});

test("hiding one voice leaves the others and playback jumps only what is hidden", () => {
  const view = { lecturerOnly: false, hidden: [1] };
  assert.deepEqual(shape(transcriptRows(transcript, view, new Set())), [0, "hidden 1", 2, "hidden 1", 4, 5, 6]);
  assert.deepEqual(skippedRanges(transcript, view, new Set()), [[11_000, 13_000], [20_000, 23_000]]);
  assert.deepEqual(skippedRanges(transcript, lecturerOnly, new Set()), [[11_000, 13_000], [19_700, 27_300]]);
  assert.deepEqual(skippedRanges(transcript, lecturerOnly, new Set([0])), [[11_000, 13_000]]);
  assert.deepEqual(skippedRanges(transcript, showEverything, new Set()), []);
  // The lecturer talking at the same time is still played.
  const over = { lines: [line(0, 6, 0), line(5, 9, 1), line(10, 12, 0)] };
  assert.deepEqual(skippedRanges(over, view, new Set()), [[6000, 9000]]);
});

test("a deletion stops at its neighbours and says when the lecturer is in it", () => {
  assert.deepEqual(deletion(transcript, 1, 1), { range: [10_700, 13_300], lecturer: false });
  assert.deepEqual(deletion(transcript, 4, 5), { range: [23_700, 30_300], lecturer: true });
  assert.deepEqual(deletion(transcript, 3, 4, transcript.chats[0]), { range: [19_700, 27_000], lecturer: false });
});

test("deleting a part keeps the position at the same words", () => {
  // Removed before the position, after it, and around it.
  assert.equal(keptPosition(30_000, [], [[5000, 10_000]]), 25_000);
  assert.equal(keptPosition(3000, [], [[5000, 10_000]]), 3000);
  assert.equal(keptPosition(7000, [], [[5000, 10_000]]), 5000);
  // Only what was deleted since moves it.
  assert.equal(keptPosition(25_000, [[5000, 10_000]], [[5000, 10_000], [12_000, 14_000]]), 23_000);
});
