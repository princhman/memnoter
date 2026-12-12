// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.


/** preserveOrder node shape from fast-xml-parser */
export type XNode = Record<string, unknown>


export function nameOf(node: XNode): string | undefined {
  for (const k in node) {
    if (Object.prototype.hasOwnProperty.call(node, k) && k !== ':@' && k !== '#text') return k
  }
  return undefined
}


export function childrenOf(node: XNode): XNode[] {
  const name = nameOf(node)
  if (!name) return []
  const value = node[name]
  return Array.isArray(value) ? (value as XNode[]) : []
}


export function attrsOf(node: XNode): Record<string, string> {
  return (node[':@'] as Record<string, string>) ?? {}
}


export function findChild(node: XNode, name: string): XNode | undefined {
  const children = childrenOf(node)
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!
    if (nameOf(child) === name) return child
  }
  return undefined
}


// Control characters outside \t \n \r are illegal in XML 1.0 even when escaped
// eslint-disable-next-line no-control-regex
const ILLEGAL_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g


export function escapeXmlText(text: string): string {
  return text
    .replace(ILLEGAL_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}


export function escapeXmlAttr(text: string): string {
  return escapeXmlText(text).replace(/"/g, '&quot;')
}
