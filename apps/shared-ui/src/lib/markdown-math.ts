import type MarkdownIt from "markdown-it";

export function installMarkdownMath(parser: InstanceType<typeof MarkdownIt>, { chat = false } = {}) {
  parser.block.ruler.before("fence", "obsidian_math", (state, start, end, silent) => {
    const line = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
    const first = line(start);
    if (!first.startsWith("$$")) return false;
    let last = start;
    let value = first.slice(2);
    if (!value.trimEnd().endsWith("$$")) {
      while (++last < end && !line(last).trimEnd().endsWith("$$")) { /* find closing delimiter */ }
      if (last >= end) return false;
      value = [value, ...Array.from({ length: last - start }, (_, i) => line(start + i + 1))].join("\n");
    }
    if (!value.trimEnd().endsWith("$$")) return false;
    if (chat && value.indexOf("$$") !== value.trimEnd().length - 2) return false;
    if (silent) return true;
    const token = state.push("obsidian_math_block", "", 0);
    token.map = [start, last + 1];
    token.content = value.trimEnd().slice(0, -2).replace(/^\n|\n$/g, "");
    state.line = last + 1;
    return true;
  }, { alt: chat ? [] : ["paragraph", "blockquote", "list"] });

  parser.inline.ruler.before("escape", "obsidian_math", (state, silent) => {
    if (state.src[state.pos] !== "$") return false;
    const remaining = state.src.slice(state.pos, state.posMax);
    const emit = (type: string, value: string, length: number) => {
      if (!silent) state.push(type, "", 0).content = value;
      state.pos += length;
      return true;
    };
    if (remaining.startsWith("$$")) {
      const end = remaining.indexOf("$$", 2);
      if (end !== -1) return emit("obsidian_math_display", remaining.slice(2, end).replace(/^\n|\n$/g, ""), end + 2);
      return false;
    }
    if (chat || !/\s/.test(remaining[1] ?? " ")) {
      let end = 1;
      while ((end = remaining.indexOf("$", end)) !== -1) {
        if (!chat && remaining[end - 1] === "\\") { end++; continue; }
        const value = remaining.slice(1, end);
        if (value && !value.includes("\n") && (chat ||
          (!/\s$/.test(value) && !/^\d/.test(remaining[end + 1] ?? "") && !/^[\d,.\s]+$/.test(value)))) {
          return emit("obsidian_math_inline", value, end + 1);
        }
        break;
      }
    }
    return false;
  });
}
