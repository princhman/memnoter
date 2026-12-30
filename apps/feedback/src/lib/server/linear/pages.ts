export interface Connection<Node> {
  nodes: Node[];
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
}

/** Linear returns one page at a time; anything past it is dropped unless asked for. */
export async function allNodes<Node>(
  page: (after: string | null) => Promise<Connection<Node>>,
  first?: Connection<Node>,
) {
  let connection = first ?? (await page(null));
  const nodes = [...connection.nodes];
  while (connection.pageInfo.hasNextPage && connection.pageInfo.endCursor) {
    connection = await page(connection.pageInfo.endCursor);
    nodes.push(...connection.nodes);
  }
  return nodes;
}
