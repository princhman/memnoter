/** What a transcript shows, plays and deletes. Times are in milliseconds. */

export type Line = { t: number; end?: number; text: string; voice?: number };
export type Range = [number, number];
export type Transcript = { lines: Line[]; model?: string; chats?: Range[]; cuts?: Range[] };
export type TranscriptView = { lecturerOnly: boolean; hidden: number[] };

export const showEverything: TranscriptView = { lecturerOnly: false, hidden: [] };

/** Stretches are stored with this much room around the speech. */
const CHAT_PAD = 300;
/** Room kept around deleted words, without reaching into a neighbouring line. */
const CUT_PAD = 300;

const endOf = (line: Line) => Math.max(line.end ?? 0, line.t + 1);

export const isOther = (line: Line) => (line.voice ?? 0) > 0;

/** Whether voices were told apart, so there is something to filter. */
export const canFilter = ({ lines, chats }: Transcript) => !!chats?.length || lines.some(isOther);

export type Row =
  | { kind: "line"; index: number; chat?: number }
  | { kind: "chat"; chat: number; indexes: number[]; open: boolean }
  | { kind: "hidden"; count: number; index: number };

export const chatOf = (line: Line, chats: Range[]) =>
  chats.findIndex(([start, end]) => line.t < end - CHAT_PAD && endOf(line) > start + CHAT_PAD);

export function transcriptRows(transcript: Transcript, view: TranscriptView, open: ReadonlySet<number>): Row[] {
  const chats = view.lecturerOnly ? transcript.chats ?? [] : [];
  const rows: Row[] = [];
  const folded = new Map<number, Extract<Row, { kind: "chat" }>>();
  transcript.lines.forEach((line, index) => {
    const chat = chatOf(line, chats);
    if (chat >= 0) {
      let row = folded.get(chat);
      if (!row) {
        folded.set(chat, row = { kind: "chat", chat, indexes: [], open: open.has(chat) });
        rows.push(row);
      }
      row.indexes.push(index);
      if (row.open) rows.push({ kind: "line", index, chat });
    } else if (isOther(line) && (view.lecturerOnly || view.hidden.includes(line.voice!))) {
      const last = rows[rows.length - 1];
      if (last?.kind === "hidden") last.count++;
      else rows.push({ kind: "hidden", count: 1, index });
    } else rows.push({ kind: "line", index });
  });
  return rows;
}

/** Parts playback jumps over: folded chats whole, and other hidden lines except
 *  where a line that is shown is being spoken too. */
export function skippedRanges(transcript: Transcript, view: TranscriptView, open: ReadonlySet<number>): Range[] {
  const rows = transcriptRows(transcript, view, open);
  const shown = rows.flatMap(row => row.kind === "line" ? [transcript.lines[row.index]] : []);
  const chats = rows.flatMap(row => row.kind === "chat" && !row.open ? [transcript.chats![row.chat]] : []);
  const gaps: Range[] = [];
  for (const row of rows) {
    if (row.kind !== "hidden") continue;
    const lines = transcript.lines.slice(row.index, row.index + row.count);
    let parts: Range[] = [[lines[0].t, Math.max(...lines.map(endOf))]];
    for (const line of shown) {
      parts = parts.flatMap(([start, end]): Range[] => [[start, Math.min(end, line.t)], [Math.max(start, endOf(line)), end]])
        .filter(([start, end]) => end > start);
    }
    gaps.push(...parts);
  }
  return merge([...chats, ...gaps]);
}

function merge(ranges: Range[]): Range[] {
  const merged: Range[] = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** The audio that deleting lines `first` to `last` removes, or a whole chat
 *  stretch when its lines are given with it. */
export function deletion(transcript: Transcript, first: number, last: number, chat?: Range) {
  const { lines } = transcript;
  const inside = lines.slice(first, last + 1);
  const from = lines[first].t, to = Math.max(...inside.map(endOf));
  const start = Math.min(from, Math.max(first > 0 ? endOf(lines[first - 1]) : 0, chat ? Math.min(chat[0], from) : from - CUT_PAD));
  const end = Math.max(to, Math.min(lines[last + 1]?.t ?? Infinity, chat ? Math.max(chat[1], to) : to + CUT_PAD));
  return {
    range: [Math.max(0, start), end] as Range,
    lecturer: inside.some(line => !isOther(line)),
  };
}

/** Deleting the whole of one chat stretch. */
export function chatDeletion(transcript: Transcript, chat: number) {
  const chats = transcript.chats!;
  const inside = transcript.lines.flatMap((line, index) => chatOf(line, chats) === chat ? [index] : []);
  return deletion(transcript, inside[0], inside[inside.length - 1], chats[chat]);
}

export function chatLabel([start, end]: Range) {
  const seconds = Math.round((end - start) / 1000);
  return `Chat hidden, ${seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`}`;
}

/** Where the words at `ms` are once the deleted parts change from `before` to
 *  `after`, both in the time of the whole recording. A position inside a newly
 *  deleted part moves to where it was cut. */
export function keptPosition(ms: number, before: Range[], after: Range[]) {
  let original = ms;
  for (const [start, end] of before) if (start <= original) original += end - start;
  return after.reduce((left, [start, end]) => left - Math.max(0, Math.min(end, original) - start), original);
}
