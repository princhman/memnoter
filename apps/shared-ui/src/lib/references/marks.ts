/** Where saved words are on a page: each line of each text, once. */
export function findRanges(root: Node, texts: string[]): Range[] {
  const nodes: { node: Text; at: number[] }[] = [];
  let all = "";
  // Every run of white space counts as one space, as in a saved quote.
  const walker = root.ownerDocument!.createTreeWalker(root, 4 /* text nodes */);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest("script, style, noscript, template")) continue;
    const at: number[] = [];
    for (let i = 0; i < node.data.length; i++) {
      const space = /\s/.test(node.data[i]);
      if (space && (!all || all.endsWith(" "))) continue;
      at[all.length] = i;
      all += space ? " " : node.data[i];
    }
    if (at.length) nodes.push({ node, at });
  }
  const point = (index: number) => {
    const found = nodes.find(entry => entry.at[index] !== undefined)!;
    return { node: found.node, offset: found.at[index]! };
  };
  return texts.flatMap(text => text.split("\n")).flatMap(line => {
    const wanted = line.replace(/\s+/g, " ").trim();
    const start = wanted ? all.indexOf(wanted) : -1;
    if (start < 0) return [];
    const from = point(start);
    const to = point(start + wanted.length - 1);
    const range = root.ownerDocument!.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset + 1);
    return [range];
  });
}
