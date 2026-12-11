// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import { attrsOf, findChild, type XNode } from './xml-utils'


/** hex color value tolerance: Word/LO accept a leading '#' (tdf#57589) */
export function stripHash(v: string): string {
  const t = (v ?? '').trim()
  return t.startsWith('#') ? t.slice(1) : t
}


/** OOXML on/off toggle, three-state: absent → undefined, explicit off → false */
export function onOffOf(parent: XNode, name: string): boolean | undefined {
  const child = findChild(parent, name)
  if (!child) return undefined
  const val = attrsOf(child)['w:val']
  if (val === undefined) return true
  return !['0', 'false', 'none', 'off'].includes(val.toLowerCase())
}


const HYPHEN_CHARS = { noBreakHyphen: '\u2011', softHyphen: '\u00ad' } as const


export function plainText(xml: string): string {
  const texts: string[] = []
  // a space at cell boundaries keeps table text from gluing together
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(noBreakHyphen|softHyphen)\s*\/>|<\/w:tc>/g
  let m: RegExpExecArray | null
  let pendingGap = false
  while ((m = re.exec(xml)) !== null) {
    if (m[0] === '</w:tc>') {
      pendingGap = texts.length > 0
      continue
    }
    if (pendingGap) {
      texts.push(' ')
      pendingGap = false
    }
    texts.push(m[1] ?? HYPHEN_CHARS[m[2] as keyof typeof HYPHEN_CHARS])
  }
  return decodeEntities(texts.join(''))
}


/**
 * Numeric character references only (`&#65;` / `&#xF0B7;`), which fast-xml-parser
 * leaves alone. Text and attribute values read off the parse tree have already had
 * the five named entities resolved, so they must NOT be run through the named-entity
 * replacements again: a document whose visible text is literally `&lt;` is stored as
 * `&amp;lt;`, and a second decode would turn it into `<`.
 */
export function decodeNumericCharRefs(text: string): string {
  return text.replace(
    /&#(?:x([0-9a-f]+)|([0-9]+));/gi,
    (entity, hex: string | undefined, decimal: string | undefined) => {
      const codePoint = parseInt(hex ?? decimal ?? '', hex ? 16 : 10)
      return Number.isFinite(codePoint) &&
        codePoint >= 0 &&
        codePoint <= 0x10ffff &&
        !(codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? String.fromCodePoint(codePoint)
        : entity
    },
  )
}


/** Full decode, for raw XML slices that never passed through the parser. */
export function decodeEntities(text: string): string {
  return decodeNumericCharRefs(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}


export const EMU_PER_PX = 9525
