// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import { sdtCheckboxGlyphs, sdtCheckboxIsChecked, syncSdtCheckbox } from './checkbox-control'
import type { FieldTextRun, GeneratedBlock, ParaFormat, ParaFrame, RevisionInfo, Run, TextFill, TextFillStop, TextGlow, TextOutline, TextReflection, TextShadow} from './types'
import { COMBINE_BRACKETS } from './types'
import { escapeXmlAttr, escapeXmlText } from './xml-utils'
import { mathTypeFieldBookmarkNames, MERGE_RULE_INSTR_RE, NO_FIELD_RESULT, ruleBookmarkName } from './parse-props'


export interface GenerateContext {
  /** heading level -> styleId existing in the original styles.xml */
  headingStyleIds: Map<number, string>
  /** styleId for list paragraphs, if present in the original doc */
  listParagraphStyleId?: string
  /** allocate a new relationship id for a hyperlink target; returns rId */
  allocateHyperlinkRel: (href: string) => string
  /**
   * Mint the w:bookmarkStart/@w:id for a bookmark name. w:id must be unique in
   * the part, so a caller writing into an existing document supplies an
   * allocator seeded above that part's highest id. Without one (a fragment
   * rendered outside any document) ids come from a process counter, which
   * keeps them unique among themselves but is not coordinated with a part.
   */
  allocateBookmarkId?: (name: string) => number
  /** Mint w:id for a tracked change that has none; document-wide so two edited paragraphs never share ids */
  allocateRevisionId?: () => string
}


/** CT_PPr child sequence (subset), for schema-ordered assembly and merging */
export const PPR_CHILD_ORDER = [
  'w:pStyle',
  'w:keepNext',
  'w:keepLines',
  'w:pageBreakBefore',
  'w:framePr',
  'w:widowControl',
  'w:numPr',
  'w:suppressLineNumbers',
  'w:pBdr',
  'w:shd',
  'w:tabs',
  'w:suppressAutoHyphens',
  'w:kinsoku',
  'w:wordWrap',
  'w:overflowPunct',
  'w:topLinePunct',
  'w:autoSpaceDE',
  'w:autoSpaceDN',
  'w:bidi',
  'w:adjustRightInd',
  'w:snapToGrid',
  'w:spacing',
  'w:ind',
  'w:contextualSpacing',
  'w:mirrorIndents',
  'w:suppressOverlap',
  'w:jc',
  'w:textDirection',
  'w:textAlignment',
  'w:textboxTightWrap',
  'w:outlineLvl',
  'w:divId',
  'w:cnfStyle',
  'w15:collapsed',
  'w:rPr',
  'w:sectPr',
  'w:pPrChange',
]


interface PPrChild {
  name: string
  xml: string
}


/** w:spacing element for a ParaFormat ('' when nothing is set) — shared by body and table-cell paragraphs */ // lint-allow: em-dash
function paraSpacingXml(format: ParaFormat): string {
  const attrs: string[] = []
  if (format.spaceBefore && format.spaceBefore > 0) {
    attrs.push(`w:before="${Math.round(format.spaceBefore)}"`)
  }
  // explicit "0" must be written back: a bare literal would not override a
  // style-chain autospacing (Word resolves the attributes independently)
  if (format.spaceBeforeAuto !== undefined)
    attrs.push(`w:beforeAutospacing="${format.spaceBeforeAuto ? 1 : 0}"`)
  // explicit 0 overrides the style's space-after in Word, so it must be written back
  if (format.spaceAfter !== undefined && format.spaceAfter >= 0) {
    attrs.push(`w:after="${Math.round(format.spaceAfter)}"`)
  }
  if (format.spaceAfterAuto !== undefined)
    attrs.push(`w:afterAutospacing="${format.spaceAfterAuto ? 1 : 0}"`)
  if ((format.lineRule === 'exact' || format.lineRule === 'atLeast') && format.lineRawTwips) {
    // Exact/at-least line height: write the twips back verbatim (previously only auto was
    // recognized, so edited paragraphs lost their line spacing)
    attrs.push(`w:line="${Math.round(format.lineRawTwips)}"`, `w:lineRule="${format.lineRule}"`)
  } else if (format.lineSpacing && format.lineSpacing > 0) {
    attrs.push(`w:line="${Math.round(format.lineSpacing * 240)}"`, 'w:lineRule="auto"')
  }
  return attrs.length > 0 ? `<w:spacing ${attrs.join(' ')}/>` : ''
}


/** pPr children the ParaFormat model owns (rebuilt on format edits) */
function formatPPrChildren(format: ParaFormat | undefined): PPrChild[] {
  if (!format) return []
  const out: PPrChild[] = []
  if (format.pageBreakBefore) out.push({ name: 'w:pageBreakBefore', xml: '<w:pageBreakBefore/>' })
  for (const tag of PPR_FLAG_TAGS) {
    const v = format[PPR_FLAG_FIELDS[tag]]
    if (v !== undefined) out.push({ name: tag, xml: v ? `<${tag}/>` : `<${tag} w:val="0"/>` })
  }
  if (format.borders) {
    const style = format.borderStyle
    const defaultSz = Math.max(2, Math.round(style?.szEighths ?? 4))
    // ECMA-376 17.3.4: an omitted w:space is 0; the renderer pads an undeclared side by the same 0
    const space = Math.min(31, Math.max(0, Math.round(style?.spacePt ?? 0)))
    const defaultColor = style?.color ? escapeXmlAttr(style.color) : 'auto'
    const line = (side: string, ch: 't' | 'b' | 'l' | 'r') => {
      const declared = format.borderLines?.[ch]
      const sz = declared?.szPt ? Math.max(1, Math.round(declared.szPt * 8)) : defaultSz
      const color = declared?.color ? escapeXmlAttr(declared.color) : defaultColor
      const sp =
        declared?.spacePt !== undefined
          ? Math.min(31, Math.max(0, Math.round(declared.spacePt)))
          : space
      const val = declared?.val ? escapeXmlAttr(declared.val) : 'single'
      const fx = `${declared?.shadow ? ' w:shadow="1"' : ''}${declared?.frame ? ' w:frame="1"' : ''}`
      return `<w:${side} w:val="${val}" w:sz="${sz}" w:space="${sp}" w:color="${color}"${fx}/>`
    }
    const sides: string[] = []
    // schema order inside pBdr: top, left, bottom, right
    if (format.borders.includes('t')) sides.push(line('top', 't'))
    if (format.borders.includes('l')) sides.push(line('left', 'l'))
    if (format.borders.includes('b')) sides.push(line('bottom', 'b'))
    if (format.borders.includes('r')) sides.push(line('right', 'r'))
    if (sides.length > 0) out.push({ name: 'w:pBdr', xml: `<w:pBdr>${sides.join('')}</w:pBdr>` })
  }
  if (format.shadingFill || format.shadingPattern) {
    const pattern = format.shadingPattern
    const val = pattern ? escapeXmlAttr(pattern.val) : 'clear'
    const color = pattern?.color ? escapeXmlAttr(pattern.color) : 'auto'
    const fill = format.shadingFill ? escapeXmlAttr(format.shadingFill) : 'auto'
    out.push({ name: 'w:shd', xml: `<w:shd w:val="${val}" w:color="${color}" w:fill="${fill}"/>` })
  }
  if (format.bidi) out.push({ name: 'w:bidi', xml: '<w:bidi/>' })
  const spacing = paraSpacingXml(format)
  if (spacing) out.push({ name: 'w:spacing', xml: spacing })
  const indAttrs: string[] = []
  // w:left/w:right are signed in OOXML — negative indents (text extending // lint-allow: em-dash
  // into the margin) are valid and must survive a paragraph rebuild; the
  // old > 0 guard silently dropped them, shifting rebuilt paragraphs
  // rightward on save.
  // explicit w:left="0" must be written back: it cancels a numbering-level indent
  if (format.indentLeft !== undefined) indAttrs.push(`w:left="${Math.round(format.indentLeft)}"`)
  if (format.indentRight !== undefined) indAttrs.push(`w:right="${Math.round(format.indentRight)}"`)
  // a character-unit special indent rides along its twips twin (Word writes
  // both; the *Chars attribute wins and rescales with the first run's size — // lint-allow: em-dash
  // CJK "first line: 2 characters", issue #1892)
  if (format.charIndents?.firstLine)
    indAttrs.push(`w:firstLineChars="${Math.round(format.charIndents.firstLine)}"`)
  if (format.indentFirstLine !== undefined) {
    if (format.indentFirstLine >= 0)
      indAttrs.push(`w:firstLine="${Math.round(format.indentFirstLine)}"`)
    else indAttrs.push(`w:hanging="${Math.round(-format.indentFirstLine)}"`)
  }
  if (indAttrs.length > 0) out.push({ name: 'w:ind', xml: `<w:ind ${indAttrs.join(' ')}/>` })
  if (format.align) {
    let jc: string = format.align === 'justify' ? 'both' : format.align
    // convert visual value back to Word's logical value (inverse of the parse side)
    if ((format.bidi || format.bidiInherited) && (jc === 'left' || jc === 'right'))
      jc = jc === 'left' ? 'right' : 'left'
    out.push({ name: 'w:jc', xml: `<w:jc w:val="${jc}"/>` })
  }
  // rel stops (w:ptab mirrors) and style-inherited stops are display-only: never written into w:tabs
  const realStops = (format.tabStops ?? []).filter((ts) => !ts.rel && !ts.inherited)
  if (realStops.length > 0) {
    const tabXml = realStops
      .map((ts) => {
        let xml = `<w:tab w:val="${escapeXmlAttr(ts.val)}" w:pos="${ts.pos}"`
        if (ts.leader && ts.leader !== 'none') xml += ` w:leader="${escapeXmlAttr(ts.leader)}"`
        return xml + '/>'
      })
      .join('')
    out.push({ name: 'w:tabs', xml: `<w:tabs>${tabXml}</w:tabs>` })
  }
  if (format.textDirection) {
    out.push({ name: 'w:textDirection', xml: `<w:textDirection w:val="${format.textDirection}"/>` })
  }
  if (format.textAlignment) {
    out.push({
      name: 'w:textAlignment',
      xml: `<w:textAlignment w:val="${escapeXmlAttr(format.textAlignment)}"/>`,
    })
  }
  if (format.frame) {
    out.push({ name: 'w:framePr', xml: framePrXml(format.frame) })
  } else if (format.dropCap) {
    const { type, lines, hSpace } = format.dropCap
    const gap = hSpace && hSpace > 0 ? ` w:hSpace="${Math.round(hSpace)}"` : ''
    out.push({
      name: 'w:framePr',
      xml: `<w:framePr w:dropCap="${type}" w:lines="${lines}"${gap} w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>`,
    })
  }
  if (format.emptyRunSizeHalfPoints) {
    const sz = Math.round(format.emptyRunSizeHalfPoints)
    out.push({ name: 'w:rPr', xml: `<w:rPr><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>` })
  }
  return out
}


/** positioned paragraph frame (P19): w:framePr with absolute x/y, Word's attribute order */
function framePrXml(frame: ParaFrame): string {
  const attrs = [`w:w="${Math.round(frame.wTwips)}"`]
  if (frame.hTwips !== undefined) {
    attrs.push(`w:h="${Math.round(frame.hTwips)}"`, `w:hRule="${frame.hRule ?? 'atLeast'}"`)
  }
  if (frame.vSpaceTwips) attrs.push(`w:vSpace="${Math.round(frame.vSpaceTwips)}"`)
  if (frame.hSpaceTwips) attrs.push(`w:hSpace="${Math.round(frame.hSpaceTwips)}"`)
  attrs.push(
    `w:wrap="${frame.wrap ?? 'none'}"`,
    `w:vAnchor="${frame.vAnchor ?? 'page'}"`,
    `w:hAnchor="${frame.hAnchor ?? 'page'}"`,
    `w:x="${Math.round(frame.xTwips)}"`,
  )
  if (frame.xAlign) attrs.push(`w:xAlign="${frame.xAlign}"`)
  attrs.push(`w:y="${Math.round(frame.yTwips)}"`)
  if (frame.yAlign) attrs.push(`w:yAlign="${frame.yAlign}"`)
  if (frame.anchorLock) attrs.push('w:anchorLock="1"')
  return `<w:framePr ${attrs.join(' ')}/>`
}


/** tri-state pPr flags: undefined = not edited (raw bytes kept), false = explicit w:val="0" overriding the style */
const PPR_FLAG_FIELDS = {
  'w:keepNext': 'keepNext',
  'w:keepLines': 'keepLines',
  'w:widowControl': 'widowControl',
  'w:suppressLineNumbers': 'suppressLineNumbers',
  'w:contextualSpacing': 'contextualSpacing',
  'w:kinsoku': 'kinsoku',
  'w:wordWrap': 'wordWrapDirect',
  'w:topLinePunct': 'topLinePunct',
  'w:overflowPunct': 'overflowPunctDirect',
  'w:autoSpaceDE': 'autoSpaceDE',
  'w:autoSpaceDN': 'autoSpaceDN',
  'w:suppressAutoHyphens': 'suppressAutoHyphens',
  'w:adjustRightInd': 'adjustRightInd',
  'w:snapToGrid': 'snapToGrid',
  'w:mirrorIndents': 'mirrorIndents',
  'w15:collapsed': 'collapsed',
} as const

const PPR_FLAG_TAGS = Object.keys(PPR_FLAG_FIELDS) as Array<keyof typeof PPR_FLAG_FIELDS>


/** top-level child elements of an XML fragment (depth-aware, attrs kept) */
export function splitXmlChildren(xml: string): PPrChild[] {
  const out: PPrChild[] = []
  const tagRe = /<(\/?)([A-Za-z0-9:._-]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g
  let depth = 0
  let start = -1
  let name = ''
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(xml)) !== null) {
    const closing = match[1] === '/'
    const selfClosing = match[3].endsWith('/')
    if (closing) {
      depth--
      if (depth === 0) out.push({ name, xml: xml.slice(start, match.index + match[0].length) })
    } else if (selfClosing) {
      if (depth === 0) out.push({ name: match[2], xml: match[0] })
    } else {
      if (depth === 0) {
        start = match.index
        name = match[2]
      }
      depth++
    }
  }
  return out
}


/**
 * w:del / w:ins marker for a paragraph mark the editor tracked ('' when the
 * record is absent or malformed). Without an allocator the id is left empty
 * for fillRevisionIds to mint at save, like row/cell revisions.
 */
export function paraMarkRevisionXml(
  kind: 'del' | 'ins',
  record: string | null | undefined,
  mintId: () => string = () => '',
): string {
  if (!record) return ''
  try {
    const info = JSON.parse(record) as { author?: string; date?: string }
    const date = info.date ? ` w:date="${escapeXmlAttr(info.date)}"` : ''
    return `<w:${kind} w:id="${mintId()}" w:author="${escapeXmlAttr(info.author ?? '')}"${date}/>`
  } catch {
    return ''
  }
}


/** Build a pPrChange child from the editor's JSON snapshot of the previous properties. */
function revisionPPrChangeXml(changeJson: string): string | null {
  let change: Record<string, unknown>
  try {
    change = JSON.parse(changeJson) as Record<string, unknown>
  } catch {
    return null
  }
  const old = (change.old ?? {}) as Record<string, unknown>
  const snapshot = (old.format && typeof old.format === 'object' ? old.format : old) as Record<
    string,
    unknown
  >
  // a property the snapshot holds as null was not set: writing it would record an explicit off
  const oldFormat = Object.fromEntries(
    Object.entries(snapshot).filter(([, value]) => value !== null),
  ) as ParaFormat
  const children: PPrChild[] = []
  if (old.styleId) {
    children.push({
      name: 'w:pStyle',
      xml: `<w:pStyle w:val="${escapeXmlAttr(String(old.styleId))}"/>`,
    })
  }
  if (old.type === 'docListItem' && old.numId) {
    const ilvl = Math.min(Math.max(Number(old.ilvl) || 0, 0), 8)
    children.push({
      name: 'w:numPr',
      xml: `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${escapeXmlAttr(String(old.numId))}"/></w:numPr>`,
    })
  }
  children.push(...formatPPrChildren(oldFormat))
  children.sort((a, b) => PPR_CHILD_ORDER.indexOf(a.name) - PPR_CHILD_ORDER.indexOf(b.name))
  const attrs =
    ` w:id="${escapeXmlAttr(String(change.id ?? '0'))}"` +
    ` w:author="${escapeXmlAttr(String(change.author ?? ''))}"` +
    (change.date ? ` w:date="${escapeXmlAttr(String(change.date))}"` : '') +
    (change.dateUtc ? ` w16du:dateUtc="${escapeXmlAttr(String(change.dateUtc))}"` : '')
  return `<w:pPrChange${attrs}><w:pPr>${children.map((child) => child.xml).join('')}</w:pPr></w:pPrChange>`
}


/** the comment ranges a paragraph holds for want of a run: what opens at its start and closes at its end */
function commentRangeEndsXml(held: { commentStarts?: string[]; commentEnds?: string[] }): {
  starts: string
  ends: string
} {
  return {
    starts: (held.commentStarts ?? [])
      .map((id) => `<w:commentRangeStart w:id="${escapeXmlAttr(id)}"/>`)
      .join(''),
    ends: (held.commentEnds ?? [])
      .map(
        (id) =>
          `<w:commentRangeEnd w:id="${escapeXmlAttr(id)}"/>` +
          `<w:r><w:commentReference w:id="${escapeXmlAttr(id)}"/></w:r>`,
      )
      .join(''),
  }
}


/**
 * Generate an OOXML <w:p> fragment for an edited/new block.
 * Only references styles that already exist in the original document, so the
 * patched file never needs styles.xml modifications. When `rawPPr` is set the
 * paragraph properties pass through byte-identical instead of being rebuilt.
 */
export function generateParagraphXml(block: GeneratedBlock, ctx: GenerateContext): string {
  const { starts: crossStarts, ends: crossEnds } = commentRangeEndsXml(block)
  const marks = bookmarksXml(
    ctx,
    [...(block.hiddenBookmarks ?? []), ...(block.bookmarks ?? [])],
    block.runs,
  )
  const content =
    marks.starts + crossStarts + generateRunsXml(block.runs, ctx) + crossEnds + marks.ends
  if (block.rawPPr !== undefined) return `<w:p>${block.rawPPr}${content}</w:p>`

  const children: PPrChild[] = []
  let styleId: string | undefined
  if (block.type === 'heading') {
    const level = Math.min(Math.max(block.level ?? 1, 1), 9)
    if (block.outlineOnly) {
      styleId = block.styleId
      children.push({ name: 'w:outlineLvl', xml: `<w:outlineLvl w:val="${level - 1}"/>` })
    } else styleId = block.styleId ?? ctx.headingStyleIds.get(level)
  } else if (block.type === 'listItem') {
    styleId = block.styleId ?? ctx.listParagraphStyleId
  } else {
    styleId = block.styleId
  }
  if (styleId)
    children.push({ name: 'w:pStyle', xml: `<w:pStyle w:val="${escapeXmlAttr(styleId)}"/>` })
  if (block.type === 'listItem' && block.list) {
    const ilvl = Math.min(Math.max(block.list.ilvl, 0), 8)
    children.push({
      name: 'w:numPr',
      xml: `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${escapeXmlAttr(block.list.numId)}"/></w:numPr>`,
    })
  }
  children.push(...formatPPrChildren(block.format))
  if (block.pPrChange) {
    const revision = revisionPPrChangeXml(block.pPrChange)
    if (revision) children.push({ name: 'w:pPrChange', xml: revision })
  }
  const markRevision =
    paraMarkRevisionXml('del', block.paraMarkDel, ctx.allocateRevisionId) +
    paraMarkRevisionXml('ins', block.paraMarkIns, ctx.allocateRevisionId)
  if (markRevision) {
    const rPr = children.find((c) => c.name === 'w:rPr')
    if (rPr) rPr.xml = rPr.xml.replace('<w:rPr>', `<w:rPr>${markRevision}`)
    else children.push({ name: 'w:rPr', xml: `<w:rPr>${markRevision}</w:rPr>` })
  }
  children.sort((a, b) => PPR_CHILD_ORDER.indexOf(a.name) - PPR_CHILD_ORDER.indexOf(b.name))
  const pPr = children.length > 0 ? `<w:pPr>${children.map((c) => c.xml).join('')}</w:pPr>` : ''
  return `<w:p>${pPr}${content}</w:p>`
}


/**
 * Fallback id source for a caller that has no document to coordinate with: a
 * counter, so ids stay unique among themselves. A hash of the name cannot do
 * that job: w:id is unique per part, the hash space overlaps the small ids
 * Word itself hands out, and two names collide by birthday at a few tens of
 * thousands of bookmarks — after which Word mis-pairs the bookmarks and a // lint-allow: em-dash
 * cross-reference lands on the wrong target.
 */
let standaloneBookmarkSeq = 0


function bookmarksXml(
  ctx: Pick<GenerateContext, 'allocateBookmarkId'> | null,
  names: string[],
  runs?: readonly Run[],
): { starts: string; ends: string } {
  if (names.length === 0) return { starts: '', ends: '' }
  // The field already writes its own bookmark around the number that REF should display.
  const fieldBookmarks = mathTypeFieldBookmarkNames(runs)
  // the bookmark spans the paragraph's text: a REF field to an empty bookmark shows nothing in Word
  let starts = ''
  let ends = ''
  for (const name of names) {
    if (fieldBookmarks.has(name)) continue
    const id = ctx?.allocateBookmarkId?.(name) ?? ++standaloneBookmarkSeq
    starts += `<w:bookmarkStart w:id="${id}" w:name="${escapeXmlAttr(name)}"/>`
    ends += `<w:bookmarkEnd w:id="${id}"/>`
  }
  return { starts, ends }
}


/**
 * The run's phonetic guide with the run's formatting on its base text. The
 * formatting of a guide lives on the runs inside it, not on the run around
 * it; a guide that already says how its base looks is written as it is.
 */
function rubyWithBaseFormat(run: Run, insideLink: boolean): string {
  const { xml } = run.ruby!
  const base = /<w:rubyBase>\s*<w:r>(?!\s*<w:rPr[\s>])/.exec(xml)
  if (!base) return xml
  const rPr = runRPrXml({ ...run, ruby: undefined }, insideLink)
  if (!rPr) return xml
  const at = base.index + base[0].length
  return xml.slice(0, at) + rPr + xml.slice(at)
}


const fieldTextRPr = (run: FieldTextRun, noProof = false): string => {
  const inner =
    (run.bold ? '<w:b/>' : '') +
    (run.italic ? '<w:i/>' : '') +
    (run.underline ? '<w:u w:val="single"/>' : '') +
    (noProof ? '<w:noProof/>' : '')
  return inner ? `<w:rPr>${inner}</w:rPr>` : ''
}


/** a field code as runs: the formatted pieces of its quoted long text stand in for that text */
function fieldCodeRuns(code: string, formatted: FieldTextRun[] | undefined): FieldTextRun[] {
  const text = formatted?.map((r) => r.text).join('') ?? ''
  const at = text ? code.indexOf(`"${text}"`) : -1
  if (at === -1) return [{ text: code }]
  return [
    { text: code.slice(0, at + 1) },
    ...formatted!,
    { text: code.slice(at + 1 + text.length) },
  ]
}


/**
 * The instruction runs of a field. A mail-merge IF, SKIPIF or NEXTIF carries its nested
 * MERGEFIELD operands as «Name»; Word only reads them as nested fields, so
 * each one is written back as a field of its own. A tracked-deleted field
 * writes the instruction as w:delInstrText and the nested placeholder result
 * as w:delText, the way Word records a field deleted with track changes.
 */
function fieldInstructionXml(instr: string, deleted = false): string {
  const instrTag = deleted ? 'w:delInstrText' : 'w:instrText'
  const textTag = deleted ? 'w:delText' : 'w:t'
  const text = (part: string): string =>
    `<w:r><${instrTag} xml:space="preserve">${escapeXmlText(part)}</${instrTag}></w:r>`
  if (!MERGE_RULE_INSTR_RE.test(instr)) return text(` ${instr} `)
  return ` ${instr} `
    .split(/(«[^»]+»)/)
    .map((part) => {
      const name = /^«([^»]+)»$/.exec(part)?.[1]
      if (name === undefined) return part === '' ? '' : text(part)
      const code = /\s/.test(name) ? `"${name}"` : name
      return (
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        text(` MERGEFIELD ${code} `) +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        `<w:r><${textTag}>${escapeXmlText(part)}</${textTag}></w:r>` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
      )
    })
    .join('')
}


function generateRunsXml(runs: Run[], ctx: GenerateContext): string {
  return runsXml(runs, ctx.allocateHyperlinkRel, ctx.allocateRevisionId, ctx)
}


/**
 * OOXML runs for a run list. `allocate` mints rIds for new external links;
 * pass null where no relationship allocation is possible (textbox patches) — // lint-allow: em-dash
 * links without an existing rId then degrade to plain runs.
 */
function runsXml(
  runs: Run[],
  allocate: ((href: string) => string) | null,
  allocateRevisionId?: () => string,
  bookmarkCtx: Pick<GenerateContext, 'allocateBookmarkId'> | null = null,
): string {
  // comment ranges: re-emit start/end/reference markers around the first..last
  // run each id covers, so editing a commented paragraph keeps its comments
  const firstOf = new Map<string, number>()
  const lastOf = new Map<string, number>()
  runs.forEach((run, i) => {
    for (const id of run.commentIds ?? []) {
      if (!firstOf.has(id)) firstOf.set(id, i)
      lastOf.set(id, i)
    }
  })
  const startsAt = (i: number) =>
    [...firstOf]
      .filter(([, at]) => at === i)
      .map(([id]) => `<w:commentRangeStart w:id="${escapeXmlAttr(id)}"/>`)
      .join('')
  const endsAt = (i: number) =>
    [...lastOf]
      .filter(([, at]) => at === i)
      .map(
        ([id]) =>
          `<w:commentRangeEnd w:id="${escapeXmlAttr(id)}"/>` +
          `<w:r><w:commentReference w:id="${escapeXmlAttr(id)}"/></w:r>`,
      )
      .join('')

  const parts: string[] = []

  // a NOTEREF field finds its note through a bookmark on the mark itself, in a link or not
  const fragment = (run: Run, insideLink: boolean): string => {
    const held =
      run.fldBookmarkText !== undefined && run.instrField !== undefined
        ? ruleBookmarkName(run.instrField)
        : undefined
    if (held) return ranRuleFieldXml(run, bookmarksXml(bookmarkCtx, [held]), insideLink)
    const onMark = bookmarksXml(bookmarkCtx, run.noteRef?.bookmarks ?? [])
    return onMark.starts + runFragmentXml(run, insideLink) + onMark.ends
  }

  // serialize run indices [from, to) handling hyperlink grouping + comment markers
  const emitRange = (from: number, to: number) => {
    let i = from
    while (i < to) {
      const run = runs[i]
      if (run.link) {
        // group consecutive runs sharing the same link target; runs parsed from
        // distinct w:hyperlink elements (own rId) stay separate so no relationship is orphaned
        const group: Run[] = []
        const groupStart = i
        const href = run.link.href
        const { anchor, history, targetFrame, docLocation } = run.link
        let rId = run.link.rId
        while (
          i < to &&
          runs[i].link?.href === href &&
          runs[i].link?.anchor === anchor &&
          runs[i].link?.history === history &&
          runs[i].link?.targetFrame === targetFrame &&
          runs[i].link?.docLocation === docLocation
        ) {
          const next = runs[i].link!.rId
          if (group.length > 0 && next !== undefined && rId !== undefined && next !== rId) break
          rId = rId ?? next
          group.push(runs[i])
          i++
        }
        // a comment boundary inside the link group widens to the whole hyperlink
        for (let j = groupStart; j < i; j++) parts.push(startsAt(j))
        const tooltip = group[0]?.link?.tooltip
        const tipAttr = tooltip ? ` w:tooltip="${escapeXmlAttr(tooltip)}"` : ''
        const frameAttr =
          targetFrame === undefined ? '' : ` w:tgtFrame="${escapeXmlAttr(targetFrame)}"`
        const locationAttr =
          docLocation === undefined ? '' : ` w:docLocation="${escapeXmlAttr(docLocation)}"`
        if (href.startsWith('#')) {
          const inner = group.map((r) => fragment(r, true)).join('')
          parts.push(
            `<w:hyperlink w:anchor="${escapeXmlAttr(href.slice(1))}"${tipAttr}${frameAttr}${locationAttr}>${inner}</w:hyperlink>`,
          )
        } else {
          const finalRId = rId ?? allocate?.(href)
          if (finalRId) {
            const anchorAttr = anchor === undefined ? '' : ` w:anchor="${escapeXmlAttr(anchor)}"`
            const historyAttr =
              history === undefined ? '' : ` w:history="${escapeXmlAttr(history)}"`
            const inner = group.map((r) => fragment(r, true)).join('')
            parts.push(
              `<w:hyperlink r:id="${escapeXmlAttr(finalRId)}"${anchorAttr}${tipAttr}${historyAttr}${frameAttr}${locationAttr}>${inner}</w:hyperlink>`,
            )
          } else {
            parts.push(group.map((r) => fragment(r, false)).join(''))
          }
        }
        for (let j = groupStart; j < i; j++) parts.push(endsAt(j))
      } else {
        parts.push(startsAt(i))
        parts.push(fragment(run, false))
        parts.push(endsAt(i))
        i++
      }
    }
  }

  // tracked changes: wrap consecutive runs of the same revision in w:ins / w:del.
  // An insertion later deleted (both set) nests w:del inside w:ins, as Word does.
  const revKey = (r: Run) =>
    r.ins || r.del
      ? JSON.stringify([
          r.ins?.author ?? null,
          r.ins?.date ?? null,
          r.ins?.dateUtc ?? null,
          r.ins?.id ?? null,
          r.ins?.move ?? null,
          r.del?.author ?? null,
          r.del?.date ?? null,
          r.del?.dateUtc ?? null,
          r.del?.id ?? null,
          r.del?.move ?? null,
        ])
      : ''
  let revSeq = 9001
  const mintRevisionId = allocateRevisionId ?? (() => String(revSeq++))
  // a later edit splitting one w:ins in two leaves both halves with the stored id
  const emittedIds = new Set<string>()
  const revisionId = (info: RevisionInfo) => {
    let id = info.id && !emittedIds.has(info.id) ? info.id : mintRevisionId()
    while (emittedIds.has(id)) id = mintRevisionId()
    emittedIds.add(id)
    return id
  }
  const revAttrs = (info: RevisionInfo) =>
    ` w:id="${escapeXmlAttr(revisionId(info))}"` +
    ` w:author="${escapeXmlAttr(info.author)}"` +
    (info.date ? ` w:date="${escapeXmlAttr(info.date)}"` : '') +
    (info.dateUtc ? ` w16du:dateUtc="${escapeXmlAttr(info.dateUtc)}"` : '')

  // a move wraps its runs in w:moveFrom / w:moveTo inside a named range
  // (w:moveFromRangeStart .. End); the twin side carries the same w:name
  const moveOf = (r: Run | undefined): { side: 'From' | 'To'; name: string } | null =>
    r?.del?.move
      ? { side: 'From', name: r.del.move }
      : r?.ins?.move
        ? { side: 'To', name: r.ins.move }
        : null
  const sameMove = (a: ReturnType<typeof moveOf>, b: ReturnType<typeof moveOf>) =>
    !!a && !!b && a.side === b.side && a.name === b.name
  let openRange: { side: 'From' | 'To'; id: string } | null = null
  let g = 0
  while (g < runs.length) {
    const key = revKey(runs[g])
    let end = g
    while (end < runs.length && revKey(runs[end]) === key) end++
    if (key === '') {
      emitRange(g, end)
    } else {
      const { ins, del } = runs[g]
      const move = moveOf(runs[g])
      if (move && !sameMove(move, moveOf(runs[g - 1]))) {
        const info = move.side === 'From' ? del! : ins!
        const id = mintRevisionId()
        parts.push(
          `<w:move${move.side}RangeStart w:id="${escapeXmlAttr(id)}"` +
            ` w:author="${escapeXmlAttr(info.author)}"` +
            (info.date ? ` w:date="${escapeXmlAttr(info.date)}"` : '') +
            ` w:name="${escapeXmlAttr(move.name)}"/>`,
        )
        openRange = { side: move.side, id }
      }
      const insTag = ins?.move ? 'w:moveTo' : 'w:ins'
      const delTag = del?.move ? 'w:moveFrom' : 'w:del'
      if (ins) parts.push(`<${insTag}${revAttrs(ins)}>`)
      if (del) parts.push(`<${delTag}${revAttrs(del)}>`)
      emitRange(g, end)
      if (del) parts.push(`</${delTag}>`)
      if (ins) parts.push(`</${insTag}>`)
      if (openRange && !sameMove(move, moveOf(runs[end]))) {
        parts.push(`<w:move${openRange.side}RangeEnd w:id="${escapeXmlAttr(openRange.id)}"/>`)
        openRange = null
      }
    }
    g = end
  }
  return parts.join('')
}


/**
 * One run's OOXML, including atomic constructs the plain-text run cannot
 * express: footnote/endnote reference markers and trailing XE index fields.
 */
/** Runs whose text mixes box glyphs with typed characters: each glyph becomes
 *  its own field / control, the characters between them plain runs. */
function splitGlyphRuns(
  run: Run,
  isGlyph: (ch: string) => boolean,
  glyphXml: (ch: string) => string,
  plainXml: (text: string) => string,
): string {
  let out = ''
  let plain = ''
  for (const ch of run.text) {
    if (isGlyph(ch)) {
      if (plain) out += plainXml(plain)
      plain = ''
      out += glyphXml(ch)
    } else plain += ch
  }
  if (plain) out += plainXml(plain)
  return out
}


/** a SET or an ASK that has run: the text it gave its bookmark is its result, under the bookmark */
function ranRuleFieldXml(
  run: Run,
  mark: { starts: string; ends: string },
  insideLink: boolean,
): string {
  const text = generateRunXml(
    { ...run, text: run.fldBookmarkText ?? '', instrField: undefined, fldBookmarkText: undefined },
    insideLink,
  )
  return (
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    fieldInstructionXml(run.instrField ?? '', !!run.del && run.del.move === undefined) +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    mark.starts +
    text +
    mark.ends +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  )
}


function runFragmentXml(run: Run, insideLink: boolean): string {
  if (run.mathTypeFieldXml !== undefined) return run.mathTypeFieldXml
  // atomic inline formula: a MathType OLE equation decoded to OMML keeps its
  // original <w:object> bytes verbatim until the user converts/edits it; a
  // native <m:oMath> fragment is emitted directly (patch.ts adds xmlns:m)
  if (run.math) {
    if (run.math.oleXml) {
      return `<w:r>${run.math.oleRawRPr ?? ''}${run.math.oleXml}</w:r>`
    }
    return run.math.display && !/^<m:oMathPara[\s/>]/.test(run.math.omml)
      ? `<m:oMathPara>${run.math.omml}</m:oMathPara>`
      : run.math.omml
  }
  // atomic phonetic guide: the <w:ruby> fragment re-wrapped in a run
  if (run.ruby) return `<w:r>${rubyWithBaseFormat(run, insideLink)}</w:r>`
  // enclosed or combined characters: the EQ field's own runs
  if (run.eqLayout) return eqLayoutFieldXml(run, insideLink)
  // atomic cell picture: the exact <w:drawing> fragment re-wrapped in a run
  if (run.image) {
    const text = run.text === '' ? '' : generateRunXml({ ...run, image: undefined }, insideLink)
    return `${text}<w:r>${run.rawRPr ?? ''}${run.image.xml}</w:r>`
  }
  if (run.sym) {
    return (
      `<w:r>${runRPrXml(run, insideLink)}<w:sym w:font="${escapeXmlAttr(run.sym.font)}"` +
      ` w:char="${escapeXmlAttr(run.sym.char)}"/></w:r>`
    )
  }
  if (run.noteRef) {
    const tag = run.noteRef.kind === 'footnote' ? 'w:footnoteReference' : 'w:endnoteReference'
    // a marker parsed from the file keeps its own rPr bytes verbatim — rStyle, // lint-allow: em-dash
    // fonts, size — whatever else in the paragraph the save rebuilds (the // lint-allow: em-dash
    // marker is an atom no text op can target, so there is nothing to merge).
    // A marker the app minted has no rPr and keeps the superscript it has
    // always carried.
    const markerRPr = run.rawRPr ?? '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>'
    const { customMark } = run.noteRef
    if (customMark === undefined)
      return `<w:r>${markerRPr}<${tag} w:id="${escapeXmlAttr(run.noteRef.id)}"/></w:r>`
    const markText = customMark
      ? `<w:t xml:space="preserve">${escapeXmlText(customMark)}</w:t>`
      : ''
    return `<w:r>${markerRPr}<${tag} w:customMarkFollows="1" w:id="${escapeXmlAttr(run.noteRef.id)}"/>${markText}</w:r>`
  }
  const deletedInstr = !!run.del && run.del.move === undefined
  const instrTag = deletedInstr ? 'w:delInstrText' : 'w:instrText'
  if (run.refField !== undefined) {
    // cross-reference: full REF field, run text is the cached display result;
    // the original instruction (with its switches) is written back verbatim
    const name = run.refField.replace(/"/g, '')
    const instr = run.refInstr ?? ` REF ${name} \\h `
    return (
      `<w:r><w:fldChar w:fldCharType="begin"${fieldFlags(run)}/></w:r>` +
      `<w:r><${instrTag} xml:space="preserve">${escapeXmlText(instr)}</${instrTag}></w:r>` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      generateRunXml(
        { ...run, refField: undefined, fldDirty: undefined, fldLock: undefined },
        insideLink,
      ) +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    )
  }
  if (run.sdtCheckboxXml) {
    // Each box glyph in the run is one control sharing the same w:sdtPr, with
    // w14:checked set from the glyph; other characters are plain text beside it.
    // No glyph left means the user typed over the box, and the control goes.
    const glyphs = sdtCheckboxGlyphs(run.sdtCheckboxXml)
    const inner = (text: string) =>
      generateRunXml({ ...run, text, sdtCheckboxXml: undefined }, insideLink)
    return splitGlyphRuns(
      run,
      (ch) => ch === glyphs.checked || ch === glyphs.unchecked,
      (ch) =>
        `<w:sdt>${syncSdtCheckbox(run.sdtCheckboxXml!, sdtCheckboxIsChecked(run.sdtCheckboxXml!, ch))}` +
        `<w:sdtContent>${inner(ch)}</w:sdtContent></w:sdt>`,
      inner,
    )
  }
  if (run.instrField !== undefined) {
    // Generic inline field: run text is the cached result; the instruction is written back verbatim.
    // A preserved begin run (form fields: w:ffData) replaces the bare begin, and the run text is a
    // synthesized glyph Word must not see as a cached result — Word draws the box from ffData. // lint-allow: em-dash
    // A tracked-deleted field keeps Word's form: the instruction rides w:delInstrText.
    const instrXml =
      fieldInstructionXml(run.instrField, deletedInstr) +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
    const endXml = '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    if (run.text === NO_FIELD_RESULT)
      return (
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        fieldInstructionXml(run.instrField, deletedInstr) +
        endXml
      )
    if (run.zoteroFieldPart && run.zoteroFieldPart !== 'single') {
      const cachedXml = generateRunXml(
        {
          ...run,
          instrField: undefined,
          zoteroFieldId: undefined,
          zoteroFieldPart: undefined,
        },
        insideLink,
      )
      if (run.zoteroFieldPart === 'begin') {
        return '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' + instrXml + cachedXml
      }
      if (run.zoteroFieldPart === 'end') return cachedXml + endXml
      return cachedXml
    }
    if (run.fldBeginXml) {
      // Adjacent identical checkboxes merge into one text node in the editor
      // (equal marks), so each ☐/☒ glyph in the run is one field sharing the
      // same ffData; characters typed beside them survive as plain text runs.
      // The glyph is the source of truth for the checked state: an in-editor
      // ☐↔☒ edit must land in w:checked or Word keeps the old state.
      const syncedField = (checked: boolean): string => {
        const val = `<w:checked w:val="${checked ? '1' : '0'}"/>`
        let begin = run.fldBeginXml!.replace(/<w:checked(?:\s[^>]*)?\/>/g, '')
        if (begin.includes('</w:checkBox>'))
          begin = begin.replace('</w:checkBox>', `${val}</w:checkBox>`)
        else
          begin = begin.replace(/<w:checkBox((?:\s[^>]*)?)\/>/, `<w:checkBox$1>${val}</w:checkBox>`)
        return begin + instrXml + endXml
      }
      // no glyph left = the user typed over / deleted the checkbox; Word also
      // removes the form field then, so only the replacement text survives
      return splitGlyphRuns(
        run,
        (ch) => ch === '☐' || ch === '☒',
        (ch) => syncedField(ch === '☒'),
        (plain) =>
          generateRunXml(
            { ...run, text: plain, instrField: undefined, fldBeginXml: undefined },
            insideLink,
          ),
      )
    }
    return (
      `<w:r><w:fldChar w:fldCharType="begin"${fieldFlags(run)}/></w:r>` +
      instrXml +
      generateRunXml(
        { ...run, instrField: undefined, fldDirty: undefined, fldLock: undefined },
        insideLink,
      ) +
      endXml
    )
  }
  let xml = run.text === '' ? '' : generateRunXml(run, insideLink)
  const kept = run.taInstr !== undefined ? `TA ${run.taInstr}` : run.tcInstr && `TC ${run.tcInstr}`
  if (run.linkBegin !== undefined) {
    xml +=
      `<w:r><w:fldChar w:fldCharType="begin"${run.fldLock ? ' w:fldLock="true"' : ''}/></w:r>` +
      `<w:r><w:instrText xml:space="preserve">${escapeXmlText(run.linkBegin)}</w:instrText></w:r>` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
  } else if (run.linkEnd) {
    xml += '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  } else if (run.rangeMark) {
    // the id is left empty: the save gives both ends of the range the same one
    xml += `<w:bookmark${run.rangeMark.end ? 'End' : 'Start'} w:id="" w:name="${escapeXmlAttr(run.rangeMark.name)}"/>`
  } else if (kept) {
    // a citation or contents entry rides the index entry's slot: its instruction goes back as it was read
    xml +=
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      fieldCodeRuns(` ${kept} `, run.taRuns)
        .map(
          (piece) =>
            `<w:r>${fieldTextRPr(piece)}<${instrTag} xml:space="preserve">${escapeXmlText(piece.text)}</${instrTag}></w:r>`,
        )
        .join('') +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  } else if (run.xeTerm !== undefined) {
    // embedded quotes would break the field instruction syntax; drop them
    const term = run.xeTerm.replace(/"/g, '')
    xml +=
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><${instrTag} xml:space="preserve"> XE "${escapeXmlText(term)}" ${
        run.xeSwitches ? escapeXmlText(run.xeSwitches) + ' ' : ''
      }</${instrTag}></w:r>` +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  }
  return xml
}


const EMU_PER_POINT = 12700


/** a w14 colour with its transparency, as the reader takes it back */
function w14ColorXml(color: string, alpha: number | undefined): string {
  const inner =
    alpha !== undefined && alpha < 1 ? `<w14:alpha w14:val="${Math.round(alpha * 100000)}"/>` : ''
  const hex = escapeXmlAttr(color)
  return inner
    ? `<w14:srgbClr w14:val="${hex}">${inner}</w14:srgbClr>`
    : `<w14:srgbClr w14:val="${hex}"/>`
}


function w14TextFillXml(color: string): string {
  return `<w14:textFill><w14:solidFill>${w14ColorXml(color, undefined)}</w14:solidFill></w14:textFill>`
}


/** a brightness (-100..100 percent) as Office writes it on a colour: lumMod, with lumOff when brighter */
function w14BrightnessXml(brightness: number): string {
  const b = Math.max(-100, Math.min(100, brightness))
  if (!Number.isFinite(b) || b === 0) return ''
  const off = Math.round(Math.abs(b) * 1000)
  return b > 0
    ? `<w14:lumMod w14:val="${100000 - off}"/><w14:lumOff w14:val="${off}"/>`
    : `<w14:lumMod w14:val="${100000 - off}"/>`
}


/** a w14:textFill as the reader takes it back: w14:alpha is how transparent the colour is */
function w14TextFillXmlOf(fill: TextFill): string {
  const color = (hex: string, alpha: number | undefined, lum = '') => {
    const val = escapeXmlAttr(hex)
    const inner =
      lum +
      (alpha !== undefined && alpha < 1
        ? `<w14:alpha w14:val="${Math.round((1 - alpha) * 100000)}"/>`
        : '')
    return inner
      ? `<w14:srgbClr w14:val="${val}">${inner}</w14:srgbClr>`
      : `<w14:srgbClr w14:val="${val}"/>`
  }
  const stopColor = (stop: TextFillStop) => {
    const lum = stop.base ? w14BrightnessXml(stop.brightness ?? 0) : ''
    return lum ? color(stop.base!, stop.alpha, lum) : color(stop.color, stop.alpha)
  }
  if (fill.kind === 'none') return '<w14:textFill><w14:noFill/></w14:textFill>'
  if (fill.kind === 'solid')
    return `<w14:textFill><w14:solidFill>${color(fill.color, fill.alpha)}</w14:solidFill></w14:textFill>`
  const stops = fill.stops
    .map((stop) => `<w14:gs w14:pos="${Math.round(stop.pos * 100000)}">${stopColor(stop)}</w14:gs>`)
    .join('')
  const rect = fill.fillToRect ?? { l: 50000, t: 50000, r: 50000, b: 50000 }
  const side = (value: number) => (Number.isFinite(value) ? Math.round(value) : 0)
  const spread = fill.path
    ? `<w14:path w14:path="${fill.path}"><w14:fillToRect w14:l="${side(rect.l)}" w14:t="${side(rect.t)}" w14:r="${side(rect.r)}" w14:b="${side(rect.b)}"/></w14:path>`
    : `<w14:lin w14:ang="${Math.round(fill.angleDeg * 60000)}" w14:scaled="${fill.scaled ? 1 : 0}"/>`
  return `<w14:textFill><w14:gradFill><w14:gsLst>${stops}</w14:gsLst>${spread}</w14:gradFill></w14:textFill>`
}


/** the literal colour of a raw solid w14:textFill; '' when the fill is solid in a scheme colour */
function rawSolidFill(xml: string | undefined): string | undefined {
  const solid = /^<w14:textFill>\s*<w14:solidFill>\s*<w14:(srgbClr|schemeClr)\b[^>]*>/.exec(
    xml ?? '',
  )
  if (!solid) return undefined
  return solid[1] === 'srgbClr' ? (rawAttr(solid[0], 'w14:val') ?? '').toUpperCase() : ''
}


function w14GlowXml(glow: TextGlow): string {
  const rad = Math.round(glow.radiusPt * EMU_PER_POINT)
  return `<w14:glow w14:rad="${rad}">${w14ColorXml(glow.color, glow.alpha)}</w14:glow>`
}


function w14ShadowXml(shadow: TextShadow): string {
  return (
    `<w14:shadow w14:blurRad="${Math.round(shadow.blurPt * EMU_PER_POINT)}" ` +
    `w14:dist="${Math.round(shadow.distPt * EMU_PER_POINT)}" ` +
    `w14:dir="${Math.round(shadow.dirDeg * 60000)}" ` +
    'w14:sx="100000" w14:sy="100000" w14:kx="0" w14:ky="0" w14:algn="tl">' +
    `${w14ColorXml(shadow.color, shadow.alpha)}</w14:shadow>`
  )
}


function w14ReflectionXml(reflection: TextReflection): string {
  const pct = (v: number) => Math.round(v * 100000)
  return (
    `<w14:reflection w14:blurRad="${Math.round(reflection.blurPt * EMU_PER_POINT)}" ` +
    `w14:stA="${pct(reflection.startAlpha)}" w14:stPos="0" w14:endA="300" ` +
    `w14:endPos="${pct(reflection.endPos)}" ` +
    `w14:dist="${Math.round(reflection.distPt * EMU_PER_POINT)}" ` +
    'w14:dir="5400000" w14:fadeDir="5400000" w14:sx="100000" w14:sy="-100000" ' +
    'w14:kx="0" w14:ky="0" w14:algn="bl"/>'
  )
}


function w14TextOutlineXml(outline: TextOutline): string {
  return (
    `<w14:textOutline w14:w="${Math.round(outline.widthPt * EMU_PER_POINT)}" ` +
    'w14:cap="rnd" w14:cmpd="sng" w14:algn="ctr">' +
    `<w14:solidFill>${w14ColorXml(outline.color, outline.alpha)}</w14:solidFill>` +
    '<w14:prstDash w14:val="solid"/><w14:bevel/></w14:textOutline>'
  )
}


/** CT_RPr child sequence (subset), for schema-ordered assembly and merging */
export const RPR_CHILD_ORDER = [
  'w:rStyle',
  'w:rFonts',
  'w:b',
  'w:bCs',
  'w:i',
  'w:iCs',
  'w:caps',
  'w:smallCaps',
  'w:strike',
  'w:dstrike',
  'w:outline',
  'w:shadow',
  'w:emboss',
  'w:imprint',
  'w:noProof',
  'w:snapToGrid',
  'w:vanish',
  'w:webHidden',
  'w:color',
  'w:spacing',
  'w:w',
  'w:kern',
  'w:position',
  'w:sz',
  'w:szCs',
  'w:highlight',
  'w:u',
  'w:effect',
  'w:bdr',
  'w:shd',
  'w:fitText',
  'w:vertAlign',
  'w:rtl',
  'w:cs',
  'w:em',
  'w:lang',
  'w:eastAsianLayout',
  'w:specVanish',
  'w:oMath',
  'w14:glow',
  'w14:shadow',
  'w14:reflection',
  'w14:textOutline',
  'w14:textFill',
  'w14:ligatures',
  'w14:numForm',
  'w14:numSpacing',
  'w14:stylisticSets',
  'w14:cntxtAlts',
  'w:rPrChange',
]


/** rPr children modeled by the run model, grouped by modeled field (tags within a group are kept or rebuilt together) */
const RUN_MANAGED_GROUPS: Array<{ key: string; tags: string[] }> = [
  { key: 'rStyle', tags: ['w:rStyle'] },
  { key: 'rFonts', tags: ['w:rFonts'] },
  { key: 'bold', tags: ['w:b', 'w:bCs'] },
  { key: 'italic', tags: ['w:i', 'w:iCs'] },
  { key: 'strike', tags: ['w:strike'] },
  { key: 'caps', tags: ['w:caps', 'w:smallCaps'] },
  { key: 'dstrike', tags: ['w:dstrike'] },
  { key: 'vanish', tags: ['w:vanish'] },
  { key: 'snapToGrid', tags: ['w:snapToGrid'] },
  { key: 'color', tags: ['w:color'] },
  { key: 'spacing', tags: ['w:spacing'] },
  { key: 'scale', tags: ['w:w'] },
  { key: 'kern', tags: ['w:kern'] },
  { key: 'position', tags: ['w:position'] },
  { key: 'size', tags: ['w:sz', 'w:szCs'] },
  { key: 'highlight', tags: ['w:highlight'] },
  { key: 'underline', tags: ['w:u'] },
  { key: 'bdr', tags: ['w:bdr'] },
  { key: 'fitText', tags: ['w:fitText'] },
  { key: 'eaLayout', tags: ['w:eastAsianLayout'] },
  { key: 'lang', tags: ['w:lang'] },
  { key: 'noProof', tags: ['w:noProof'] },
  { key: 'shading', tags: ['w:shd'] },
  { key: 'vertAlign', tags: ['w:vertAlign'] },
  { key: 'rtl', tags: ['w:rtl'] },
  { key: 'em', tags: ['w:em'] },
  { key: 'otLigatures', tags: ['w14:ligatures'] },
  { key: 'otNumForm', tags: ['w14:numForm'] },
  { key: 'otNumSpacing', tags: ['w14:numSpacing'] },
  { key: 'otSets', tags: ['w14:stylisticSets'] },
  { key: 'otAlts', tags: ['w14:cntxtAlts'] },
  { key: 'fxGlow', tags: ['w14:glow'] },
  { key: 'fxShadow', tags: ['w14:shadow'] },
  { key: 'fxReflection', tags: ['w14:reflection'] },
  { key: 'fxOutline', tags: ['w14:textOutline'] },
  { key: 'fxFill', tags: ['w14:textFill'] },
  { key: 'rPrChange', tags: ['w:rPrChange'] },
]


const rawAttr = (xml: string | undefined, attr: string): string | undefined =>
  xml ? new RegExp(` ${attr}="([^"]*)"`).exec(xml)?.[1] : undefined


/** the switched-on w14:styleSet ids of a raw w14:stylisticSets, as parse reads them */
function rawStyleSets(xml: string | undefined): number[] {
  return [...(xml ?? '').matchAll(/<w14:styleSet\b[^>]*>/g)]
    .filter((m) => !/^(0|false|off)$/.test(rawAttr(m[0], 'w14:val') ?? ''))
    .map((m) => parseInt(rawAttr(m[0], 'w14:id') ?? '', 10))
    .filter((id) => id >= 1 && id <= 20)
}


type RunBorder = NonNullable<Run['bdr']>


/** the run's own w:bdr as parse reads it: null for none/nil, undefined when there is no element */
function rawRunBorder(xml: string | undefined): RunBorder | null | undefined {
  if (!xml) return undefined
  const val = rawAttr(xml, 'w:val')
  if (!val || val === 'none' || val === 'nil') return null
  const color = rawAttr(xml, 'w:color')
  const space = parseInt(rawAttr(xml, 'w:space') ?? '', 10)
  return {
    val,
    sz: parseInt(rawAttr(xml, 'w:sz') ?? '', 10) || 4,
    ...(color && color !== 'auto' ? { color: color.replace(/^#/, '') } : {}),
    ...(space > 0 ? { space } : {}),
  }
}


function sameRunBorder(a: RunBorder | null | undefined, b: RunBorder | null): boolean {
  if (!a || !b) return a === b
  return (
    a.val === b.val && a.sz === b.sz && a.color === b.color && (a.space ?? 0) === (b.space ?? 0)
  )
}


/** w:bdr for a run; null writes the explicit "no border" that overrides a style's */
function runBorderXml(bdr: RunBorder | null): string {
  if (!bdr) return '<w:bdr w:val="nil"/>'
  return `<w:bdr w:val="${escapeXmlAttr(bdr.val)}" w:sz="${bdr.sz}" w:space="${bdr.space ?? 0}" w:color="${escapeXmlAttr(bdr.color ?? 'auto')}"/>`
}


/** String version of boolProp: element present means true unless w:val negates it */
function rawBool(xml: string | undefined): boolean {
  return rawOnOff(xml) === true
}


/** Tri-state read of a toggle element: undefined when absent */
function rawOnOff(xml: string | undefined): boolean | undefined {
  if (!xml) return undefined
  const val = rawAttr(xml, 'w:val')
  if (val === undefined) return true
  return !['0', 'false', 'none', 'off'].includes(val.toLowerCase())
}


const rawInt = (xml: string | undefined): number | undefined => {
  const v = rawAttr(xml, 'w:val')
  if (v === undefined) return undefined
  const n = parseInt(v, 10)
  return Number.isNaN(n) ? undefined : n
}


/** Mirrors the parse side: w:caps wins over w:smallCaps; either explicitly off reads as 'none' */
function rawCaps(caps: string | undefined, smallCaps: string | undefined): Run['caps'] {
  const c = rawOnOff(caps)
  const sc = rawOnOff(smallCaps)
  if (c) return 'all'
  if (sc) return 'small'
  if (c === false || sc === false) return 'none'
  return undefined
}


const onOffXml = (tag: string, on: boolean): string => (on ? `<${tag}/>` : `<${tag} w:val="0"/>`)


/** rFonts built from the model alone (no original element to preserve).
 * Latin-only keeps eastAsia empty; a lone primary font fills every slot (legacy behavior);
 * a complex-script font fills the cs slot instead of mirroring the ascii font. */
function freshRFontsXml(
  font: string | undefined,
  fontAscii: string | undefined,
  fontCs?: string,
  eastAsiaFont?: string,
): string {
  // Older callers use a lone primary font for every slot. Explicit slot edits
  // must leave the other slots absent so their style/theme inheritance survives.
  const legacy = font && fontAscii === undefined && eastAsiaFont === undefined ? font : undefined
  const ascii = fontAscii ?? legacy
  // a Latin-only run carries the same face in both slots; writing it as eastAsia
  // would pin CJK to the Latin font (see mergeRFontsXml)
  const ea = eastAsiaFont ?? (fontAscii !== undefined && font === fontAscii ? undefined : font)
  const cs = fontCs ?? legacy
  return `<w:rFonts${ascii ? ` w:ascii="${escapeXmlAttr(ascii)}"` : ''}${ea ? ` w:eastAsia="${escapeXmlAttr(ea)}"` : ''}${ascii ? ` w:hAnsi="${escapeXmlAttr(ascii)}"` : ''}${cs ? ` w:cs="${escapeXmlAttr(cs)}"` : ''}/>`
}


/**
 * Rebuild rFonts merging the model into the original attributes: only the slots the
 * model holds are overwritten (their theme attrs dropped so the explicit value wins);
 * cs/hint and any untouched slot keep their original values.
 */
function mergeRFontsXml(rawXml: string, run: Run): string {
  const attrs = new Map<string, string>()
  for (const m of rawXml.matchAll(/ ([\w:]+)="([^"]*)"/g)) attrs.set(m[1], m[2])
  // run.font may just be the parse-side derivation of an ascii-only element; writing
  // it back would invent an eastAsia slot that pins CJK to the old Latin font. Only
  // write eastAsia when the slot already existed or the user actually changed it.
  const rawPrimary = attrs.get('w:eastAsia') ?? attrs.get('w:ascii') ?? attrs.get('w:hAnsi')
  const hadEastAsia = attrs.has('w:eastAsia') || attrs.has('w:eastAsiaTheme')
  const set = (slot: string, theme: string, value: string) => {
    attrs.set(slot, escapeXmlAttr(value))
    attrs.delete(theme)
  }
  // slots still equal to their theme-resolved value are untouched: keep the theme attrs
  if (run.fontAscii && run.fontAscii !== run.themeRFonts?.fontAscii) {
    set('w:ascii', 'w:asciiTheme', run.fontAscii)
    set('w:hAnsi', 'w:hAnsiTheme', run.fontAscii)
  }
  if (
    run.font &&
    run.font !== run.themeRFonts?.font &&
    (hadEastAsia || run.font !== rawPrimary || run.eastAsiaFont !== undefined)
  ) {
    set('w:eastAsia', 'w:eastAsiaTheme', run.font)
  }
  if (run.fontCs) set('w:cs', 'w:cstheme', run.fontCs)
  return `<w:rFonts${[...attrs].map(([k, v]) => ` ${k}="${v}"`).join('')}/>`
}


function revisionRPrChangeXml(run: Run): string | null {
  const change = run.rPrChange
  if (!change) return null
  const attrs =
    ` w:id="${escapeXmlAttr(change.id ?? '0')}"` +
    ` w:author="${escapeXmlAttr(change.author)}"` +
    (change.date ? ` w:date="${escapeXmlAttr(change.date)}"` : '') +
    (change.dateUtc ? ` w16du:dateUtc="${escapeXmlAttr(change.dateUtc)}"` : '')
  if (change.oldRPr !== undefined) {
    const rPr = change.oldRPr ? `<w:rPr>${change.oldRPr}</w:rPr>` : '<w:rPr/>'
    return `<w:rPrChange${attrs}>${rPr}</w:rPrChange>`
  }
  const old = change.old ?? {}
  const props: string[] = []
  if (old.styleId) props.push(`<w:rStyle w:val="${escapeXmlAttr(old.styleId)}"/>`)
  if (old.font || old.fontAscii) props.push(freshRFontsXml(old.font, old.fontAscii))
  // no Cs twins here: this nested w:rPr records what the run looked like before the tracked
  // revision, and old.bold cannot tell w:b from w:b plus w:bCs. Adding them would invent a
  // complex-script flag the document never had, so rejecting the revision would bold Arabic
  // that was never bold.
  if (old.bold) props.push('<w:b/>')
  if (old.italic) props.push('<w:i/>')
  if (old.strike) props.push('<w:strike/>')
  if (old.color) props.push(`<w:color w:val="${escapeXmlAttr(old.color)}"/>`)
  if (old.charSpacingTwips) props.push(`<w:spacing w:val="${old.charSpacingTwips}"/>`)
  if (old.charScalePct) props.push(`<w:w w:val="${old.charScalePct}"/>`)
  if (old.sizeHalfPoints) {
    props.push(`<w:sz w:val="${old.sizeHalfPoints}"/>`)
    props.push(`<w:szCs w:val="${old.sizeHalfPoints}"/>`)
  }
  if (old.highlight) props.push(`<w:highlight w:val="${escapeXmlAttr(old.highlight)}"/>`)
  if (old.underline) props.push('<w:u w:val="single"/>')
  if (old.vertAlign) props.push(`<w:vertAlign w:val="${old.vertAlign}"/>`)
  return `<w:rPrChange${attrs}><w:rPr>${props.join('')}</w:rPr></w:rPrChange>`
}


/** Fresh rPr children for the modeled fields (one-to-one with what buildRun reads on the parse side) */
function modelRPrChildren(run: Run, insideLink: boolean): PPrChild[] {
  const out: PPrChild[] = []
  // a link run keeps the document's own character style (localized ids like "ae")
  const styleId = run.styleId ?? (insideLink && !run.link?.plain ? 'Hyperlink' : undefined)
  if (styleId) out.push({ name: 'w:rStyle', xml: `<w:rStyle w:val="${escapeXmlAttr(styleId)}"/>` })
  if (run.font || run.fontAscii || run.fontCs) {
    out.push({
      name: 'w:rFonts',
      xml: freshRFontsXml(run.font, run.fontAscii, run.fontCs, run.eastAsiaFont),
    })
  }
  // the Cs twins carry the same flag for complex-script text; without them clicking Bold
  // on Arabic or Hebrew changes nothing on screen, which is what Word writes too.
  // Explicit false is written as val="0": a run whose paragraph rides a style
  // that turns the toggle on must be able to state its own off.
  if (run.bold !== undefined) {
    out.push(
      { name: 'w:b', xml: run.bold ? '<w:b/>' : '<w:b w:val="0"/>' },
      { name: 'w:bCs', xml: run.bold ? '<w:bCs/>' : '<w:bCs w:val="0"/>' },
    )
  }
  if (run.italic !== undefined) {
    out.push(
      { name: 'w:i', xml: run.italic ? '<w:i/>' : '<w:i w:val="0"/>' },
      { name: 'w:iCs', xml: run.italic ? '<w:iCs/>' : '<w:iCs w:val="0"/>' },
    )
  }
  if (run.strike !== undefined)
    out.push({ name: 'w:strike', xml: run.strike ? '<w:strike/>' : '<w:strike w:val="0"/>' })
  if (run.caps === 'all') out.push({ name: 'w:caps', xml: '<w:caps/>' })
  else if (run.caps === 'small') out.push({ name: 'w:smallCaps', xml: '<w:smallCaps/>' })
  else if (run.caps === 'none') {
    out.push(
      { name: 'w:caps', xml: onOffXml('w:caps', false) },
      { name: 'w:smallCaps', xml: onOffXml('w:smallCaps', false) },
    )
  }
  if (run.dstrike !== undefined)
    out.push({ name: 'w:dstrike', xml: onOffXml('w:dstrike', run.dstrike) })
  if (run.vanishOwn !== undefined)
    out.push({ name: 'w:vanish', xml: onOffXml('w:vanish', run.vanishOwn) })
  if (run.snapToGridOwn !== undefined)
    out.push({ name: 'w:snapToGrid', xml: onOffXml('w:snapToGrid', run.snapToGridOwn) })
  if (run.bdrOwn !== undefined) out.push({ name: 'w:bdr', xml: runBorderXml(run.bdrOwn) })
  if (run.fitTextTwips)
    out.push({ name: 'w:fitText', xml: `<w:fitText w:val="${Math.round(run.fitTextTwips)}"/>` })
  if (run.eaLayout && (run.eaLayout.combine || run.eaLayout.vert)) {
    const { combine, brackets, vert, vertCompress, id } = run.eaLayout
    out.push({
      name: 'w:eastAsianLayout',
      xml:
        `<w:eastAsianLayout${id === undefined ? '' : ` w:id="${id}"`}` +
        `${combine ? ' w:combine="1"' : ''}` +
        `${combine && brackets ? ` w:combineBrackets="${brackets}"` : ''}` +
        `${vert ? ' w:vert="1"' : ''}${vert && vertCompress ? ' w:vertCompress="1"' : ''}/>`,
    })
  }
  if (run.lang && (run.lang.val || run.lang.eastAsia || run.lang.bidi)) {
    const slot = (attr: string, value?: string) =>
      value ? ` ${attr}="${escapeXmlAttr(value)}"` : ''
    out.push({
      name: 'w:lang',
      xml: `<w:lang${slot('w:val', run.lang.val)}${slot('w:eastAsia', run.lang.eastAsia)}${slot('w:bidi', run.lang.bidi)}/>`,
    })
  }
  if (run.noProof) out.push({ name: 'w:noProof', xml: '<w:noProof/>' })
  if (run.color)
    out.push({ name: 'w:color', xml: `<w:color w:val="${escapeXmlAttr(run.color)}"/>` })
  if (run.charSpacingTwips !== undefined)
    out.push({ name: 'w:spacing', xml: `<w:spacing w:val="${run.charSpacingTwips}"/>` })
  if (run.charScalePct) out.push({ name: 'w:w', xml: `<w:w w:val="${run.charScalePct}"/>` })
  if (run.kernHalfPoints !== undefined)
    out.push({ name: 'w:kern', xml: `<w:kern w:val="${run.kernHalfPoints}"/>` })
  if (run.positionHalfPoints)
    out.push({ name: 'w:position', xml: `<w:position w:val="${run.positionHalfPoints}"/>` })
  if (run.sizeHalfPoints) {
    out.push({ name: 'w:sz', xml: `<w:sz w:val="${run.sizeHalfPoints}"/>` })
    out.push({ name: 'w:szCs', xml: `<w:szCs w:val="${run.sizeHalfPoints}"/>` })
  }
  if (run.highlight)
    out.push({ name: 'w:highlight', xml: `<w:highlight w:val="${escapeXmlAttr(run.highlight)}"/>` })
  if (run.underline) {
    const color =
      run.underlineColor && run.underlineColor !== 'auto'
        ? ` w:color="${escapeXmlAttr(run.underlineColor)}"`
        : ''
    out.push({
      name: 'w:u',
      xml: `<w:u w:val="${escapeXmlAttr(run.underlineStyle ?? 'single')}"${color}/>`,
    })
  }
  if (run.shading) {
    out.push({
      name: 'w:shd',
      xml: `<w:shd w:val="clear" w:color="auto" w:fill="${escapeXmlAttr(run.shading)}"/>`,
    })
  }
  if (run.vertAlign)
    out.push({ name: 'w:vertAlign', xml: `<w:vertAlign w:val="${run.vertAlign}"/>` })
  if (run.rtl) out.push({ name: 'w:rtl', xml: '<w:rtl/>' })
  if (run.em && run.em !== 'none') out.push({ name: 'w:em', xml: `<w:em w:val="${run.em}"/>` })
  // the effects the editor set on the run; a cleared one writes nothing and its element goes
  if (run.fxOwn?.glow) out.push({ name: 'w14:glow', xml: w14GlowXml(run.fxOwn.glow) })
  if (run.fxOwn?.shadow) out.push({ name: 'w14:shadow', xml: w14ShadowXml(run.fxOwn.shadow) })
  if (run.fxOwn?.reflection)
    out.push({ name: 'w14:reflection', xml: w14ReflectionXml(run.fxOwn.reflection) })
  if (run.fxOwn?.outline)
    out.push({ name: 'w14:textOutline', xml: w14TextOutlineXml(run.fxOwn.outline) })
  if (run.fxOwn?.textFill)
    out.push({ name: 'w14:textFill', xml: w14TextFillXmlOf(run.fxOwn.textFill) })
  else if (run.fxOwn?.fill && run.color)
    out.push({ name: 'w14:textFill', xml: w14TextFillXml(run.color) })
  const otf = run.otf
  if (otf?.ligatures && otf.ligatures !== 'none')
    out.push({
      name: 'w14:ligatures',
      xml: `<w14:ligatures w14:val="${escapeXmlAttr(otf.ligatures)}"/>`,
    })
  if (otf?.numForm && otf.numForm !== 'default')
    out.push({ name: 'w14:numForm', xml: `<w14:numForm w14:val="${otf.numForm}"/>` })
  if (otf?.numSpacing && otf.numSpacing !== 'default')
    out.push({ name: 'w14:numSpacing', xml: `<w14:numSpacing w14:val="${otf.numSpacing}"/>` })
  if (otf?.stylisticSets?.length)
    out.push({
      name: 'w14:stylisticSets',
      xml: `<w14:stylisticSets>${otf.stylisticSets
        .map((id) => `<w14:styleSet w14:id="${Math.round(id)}"/>`)
        .join('')}</w14:stylisticSets>`,
    })
  if (otf?.cntxtAlts) out.push({ name: 'w14:cntxtAlts', xml: '<w14:cntxtAlts/>' })
  const rPrChange = revisionRPrChangeXml(run)
  if (rPrChange) out.push({ name: 'w:rPrChange', xml: rPrChange })
  return out
}


/**
 * Merge the raw rPr slice with the run model: groups whose model value matches the raw
 * encoding keep their original bytes (double underline/themeColor/all four rFonts slots
 * do not degrade); mismatched (edited) groups are rebuilt from the model; children the
 * model does not cover (bdr/em/lang/effects…) are always kept.
 */
export function mergeRPrModel(rawRPr: string, run: Run, insideLink: boolean): string {
  const open = /^<w:rPr(?: [^>]*)?>/.exec(rawRPr)?.[0]
  const fresh = modelRPrChildren(run, insideLink)
  if (!open) {
    // '<w:rPr/>' or unrecognizable: rebuild from the model
    return fresh.length > 0 ? `<w:rPr>${fresh.map((c) => c.xml).join('')}</w:rPr>` : ''
  }
  const inner = rawRPr.slice(open.length, rawRPr.length - '</w:rPr>'.length)
  const rawChildren = splitXmlChildren(inner)
  const rawOf = (tag: string) => rawChildren.find((c) => c.name === tag)?.xml
  // rtl runs decode bold/italic/size from the Cs twins on the parse side;
  // compare against the same elements or every untouched rtl run would get "rebuilt".
  // run.cs can be dropped by round-trips that rebuild the Run (editor marks), so an
  // explicit raw w:rtl re-selects the Cs set on its own.
  const cs = !!run.cs || rawBool(rawOf('w:rtl'))

  // Compare model vs raw-encoded values group by group; equal → keep the original bytes
  // (drop the group from fresh)
  const rebuiltTags = new Set<string>()
  const freshByGroup = new Map<string, PPrChild[]>()
  for (const g of RUN_MANAGED_GROUPS) freshByGroup.set(g.key, [])
  for (const f of fresh) {
    const g = RUN_MANAGED_GROUPS.find((grp) => grp.tags.includes(f.name))!
    freshByGroup.get(g.key)!.push(f)
  }
  const groupEqual = (key: string): boolean => {
    switch (key) {
      case 'rStyle': {
        const raw = rawAttr(rawOf('w:rStyle'), 'w:val')
        if (run.styleId) return raw === run.styleId
        // a run that already sat in the document's hyperlink (rId) stays unstyled if it was unstyled
        return raw === undefined
          ? !insideLink || !!run.link?.rId || !!run.link?.plain
          : raw === 'Hyperlink'
      }
      case 'rFonts': {
        // mirrors the parse side: primary = eastAsia ?? ascii ?? hAnsi, latin = ascii ?? hAnsi,
        // complex-script = literal w:cs
        const attrs = rawOf('w:rFonts')
        const ascii = rawAttr(attrs, 'w:ascii') ?? rawAttr(attrs, 'w:hAnsi')
        // an absent model fontCs is "untouched", not a removal: editor-rebuilt
        // Runs drop unmodeled fields, and losing w:cs on an unrelated edit
        // would corrupt complex-script runs (mergeRFontsXml likewise only
        // writes w:cs when the model carries one)
        // a model value resolved from a theme ref counts as untouched: the literal
        // attrs can never equal it, and rebuilding would materialize the theme link
        return (
          ((rawAttr(attrs, 'w:eastAsia') ?? ascii) === run.font ||
            (run.font !== undefined && run.font === run.themeRFonts?.font)) &&
          (ascii === run.fontAscii ||
            (run.fontAscii !== undefined && run.fontAscii === run.themeRFonts?.fontAscii)) &&
          (run.eastAsiaFont === undefined ||
            rawAttr(attrs, 'w:eastAsia') === run.eastAsiaFont ||
            run.eastAsiaFont === run.themeRFonts?.font) &&
          (run.fontCs === undefined || rawAttr(attrs, 'w:cs') === run.fontCs)
        )
      }
      case 'bold':
        return rawBool(rawOf(cs ? 'w:bCs' : 'w:b')) === !!run.bold
      case 'italic':
        return rawBool(rawOf(cs ? 'w:iCs' : 'w:i')) === !!run.italic
      case 'strike':
        return rawBool(rawOf('w:strike')) === !!run.strike
      case 'caps':
        return rawCaps(rawOf('w:caps'), rawOf('w:smallCaps')) === run.caps
      case 'dstrike':
        return rawBool(rawOf('w:dstrike')) === !!run.dstrike
      // `vanish` may be style-inherited; only the run's own value is compared
      case 'vanish':
        return run.vanishOwn === undefined || rawOnOff(rawOf('w:vanish')) === run.vanishOwn
      case 'snapToGrid':
        return (
          run.snapToGridOwn === undefined || rawOnOff(rawOf('w:snapToGrid')) === run.snapToGridOwn
        )
      case 'spacing':
        return rawInt(rawOf('w:spacing')) === run.charSpacingTwips
      case 'scale': {
        const raw = rawInt(rawOf('w:w'))
        return (raw && raw !== 100 ? raw : undefined) === run.charScalePct
      }
      case 'kern': {
        const raw = rawAttr(rawOf('w:kern'), 'w:val')
        return (raw === undefined ? undefined : parseInt(raw, 10) || 0) === run.kernHalfPoints
      }
      case 'position':
        return (rawInt(rawOf('w:position')) || undefined) === run.positionHalfPoints
      case 'color': {
        const raw = rawAttr(rawOf('w:color'), 'w:val')
        // a theme-resolved model value never equals the cached literal; rebuilding
        // would materialize the theme link (same rule as rFonts above)
        return (
          raw === run.color ||
          (run.themeColor !== undefined && run.color === run.themeColor) ||
          // the colour was read from the fill: the file has no w:color to compare
          (raw === undefined &&
            !!run.color &&
            rawSolidFill(rawOf('w14:textFill')) === run.color.toUpperCase())
        )
      }
      case 'size': {
        const raw = rawAttr(rawOf(cs ? 'w:szCs' : 'w:sz'), 'w:val')
        return (raw ? parseInt(raw, 10) || undefined : undefined) === run.sizeHalfPoints
      }
      case 'highlight': {
        const raw = rawAttr(rawOf('w:highlight'), 'w:val')
        return (raw === 'none' ? undefined : raw) === run.highlight
      }
      case 'shading': {
        const raw = rawAttr(rawOf('w:shd'), 'w:fill')
        return (raw && raw !== 'auto' ? raw : undefined) === run.shading
      }
      // undefined is "not touched": what the file says about these stays
      case 'fitText':
        return (
          run.fitTextTwips === undefined || (rawInt(rawOf('w:fitText')) || 0) === run.fitTextTwips
        )
      case 'eaLayout': {
        if (run.eaLayout === undefined) return true
        const raw = rawOf('w:eastAsianLayout')
        const on = (attr: string) => /^(1|true|on)$/.test(rawAttr(raw, attr) ?? '')
        const brackets = on('w:combine')
          ? COMBINE_BRACKETS.find((b) => b === rawAttr(raw, 'w:combineBrackets'))
          : undefined
        return (
          on('w:combine') === !!run.eaLayout.combine &&
          on('w:vert') === !!run.eaLayout.vert &&
          brackets === run.eaLayout.brackets &&
          (on('w:vert') && on('w:vertCompress')) === !!run.eaLayout.vertCompress
        )
      }
      case 'lang': {
        if (run.lang === undefined) return true
        const raw = rawOf('w:lang')
        return (['val', 'eastAsia', 'bidi'] as const).every(
          (slot) => (rawAttr(raw, `w:${slot}`) || undefined) === (run.lang?.[slot] || undefined),
        )
      }
      case 'noProof':
        return run.noProof === undefined || rawBool(rawOf('w:noProof')) === run.noProof
      // `bdr` may be style-inherited; only the run's own border is compared
      case 'bdr':
        return run.bdrOwn === undefined || sameRunBorder(rawRunBorder(rawOf('w:bdr')), run.bdrOwn)
      case 'underline': {
        // w:u is not a boolean prop: no w:val (or val="none") means no
        // underline, regardless of other attributes like w:color. Must match
        // underlineProp() used at parse time.
        const val = rawAttr(rawOf('w:u'), 'w:val')
        if ((val !== undefined && val !== 'none') !== !!run.underline) return false
        if (!run.underline) return true
        // a model without a style or colour never asked for another line: the file's own stays
        return (
          (run.underlineStyle === undefined || val === run.underlineStyle) &&
          (run.underlineColor === undefined ||
            (rawAttr(rawOf('w:u'), 'w:color') ?? 'auto') === run.underlineColor)
        )
      }
      case 'vertAlign': {
        const raw = rawAttr(rawOf('w:vertAlign'), 'w:val')
        const modeled = raw === 'superscript' || raw === 'subscript' ? raw : undefined
        return modeled === run.vertAlign
      }
      case 'rtl':
        return rawBool(rawOf('w:rtl')) === !!run.rtl
      // undefined is "not touched": what the file says stays; the default value removes it
      case 'em':
        return run.em === undefined || (rawAttr(rawOf('w:em'), 'w:val') ?? 'none') === run.em
      case 'otLigatures':
        return (
          run.otf?.ligatures === undefined ||
          (rawAttr(rawOf('w14:ligatures'), 'w14:val') ?? 'none') === run.otf.ligatures
        )
      case 'otNumForm':
        return (
          run.otf?.numForm === undefined ||
          (rawAttr(rawOf('w14:numForm'), 'w14:val') ?? 'default') === run.otf.numForm
        )
      case 'otNumSpacing':
        return (
          run.otf?.numSpacing === undefined ||
          (rawAttr(rawOf('w14:numSpacing'), 'w14:val') ?? 'default') === run.otf.numSpacing
        )
      case 'otSets':
        return (
          run.otf?.stylisticSets === undefined ||
          rawStyleSets(rawOf('w14:stylisticSets')).join() === run.otf.stylisticSets.join()
        )
      case 'otAlts': {
        if (run.otf?.cntxtAlts === undefined) return true
        const raw = rawOf('w14:cntxtAlts')
        return (
          (!!raw && !/^(0|false|off)$/.test(rawAttr(raw, 'w14:val') ?? '')) === run.otf.cntxtAlts
        )
      }
      // undefined is "not touched in the editor": what the file says stays
      case 'fxGlow':
        return run.fxOwn?.glow === undefined
      case 'fxShadow':
        return run.fxOwn?.shadow === undefined
      case 'fxReflection':
        return run.fxOwn?.reflection === undefined
      case 'fxOutline':
        return run.fxOwn?.outline === undefined
      // Word shows the fill, not w:color: a solid fill of the file follows a change of colour
      case 'fxFill': {
        if (run.fxOwn?.fill !== undefined || run.fxOwn?.textFill !== undefined) return false
        const raw = rawOf('w14:textFill')
        if (raw === undefined || groupEqual('color')) return true
        // a gradient or an empty fill gives way to a colour picked over it, as in Word
        const rawFill = rawSolidFill(raw)
        if (rawFill === undefined) return false
        return rawFill === '' && rawOf('w:color') === undefined
      }
      case 'rPrChange':
        return !!rawOf('w:rPrChange') === !!run.rPrChange
      default:
        return true
    }
  }
  const freshOut: PPrChild[] = []
  for (const g of RUN_MANAGED_GROUPS) {
    if (groupEqual(g.key)) continue
    for (const t of g.tags) rebuiltTags.add(t)
    const rawRFonts = g.key === 'rFonts' ? rawOf('w:rFonts') : undefined
    if (rawRFonts && (run.font || run.fontAscii)) {
      // edited font slots merge into the original element instead of replacing it
      freshOut.push({ name: 'w:rFonts', xml: mergeRFontsXml(rawRFonts, run) })
    } else if (
      g.key === 'fxFill' &&
      run.fxOwn?.fill === undefined &&
      run.fxOwn?.textFill === undefined
    ) {
      if (run.color) freshOut.push({ name: 'w14:textFill', xml: w14TextFillXml(run.color) })
    } else {
      freshOut.push(...freshByGroup.get(g.key)!)
    }
  }

  const kept = rawChildren.filter((c) => !rebuiltTags.has(c.name))
  const rank = (n: string) => RPR_CHILD_ORDER.indexOf(n)
  const parts: string[] = []
  let fi = 0
  let prevRank = -1
  for (const child of kept) {
    const own = rank(child.name)
    const effective = own === -1 ? prevRank : Math.max(own, prevRank)
    while (fi < freshOut.length && rank(freshOut[fi].name) < effective)
      parts.push(freshOut[fi++].xml)
    parts.push(child.xml)
    prevRank = effective
  }
  while (fi < freshOut.length) parts.push(freshOut[fi++].xml)
  if (parts.length === 0) return ''
  return `${open}${parts.join('')}</w:rPr>`
}


/** the size text has when neither it nor the editor names one (Word's 10.5 pt) */
const DEFAULT_SIZE_HALF_POINTS = 21


/**
 * The EQ field of enclosed or combined characters. One read from the file is
 * written as it was. A new one is written the way Word writes it: the parts
 * overlaid with \o, every run in the run's own formatting, the sized part
 * carrying its size and baseline shift.
 */
function eqLayoutFieldXml(run: Run, insideLink: boolean): string {
  const layout = run.eqLayout!
  if (layout.xml) return layout.xml
  const base: Run = { ...run, eqLayout: undefined, text: '' }
  const rPr = (over: Partial<Run> = {}) => runRPrXml({ ...base, ...over }, insideLink)
  const plain = rPr()
  const code = (text: string, props = plain) =>
    `<w:r>${props}<w:instrText xml:space="preserve">${escapeXmlText(text)}</w:instrText></w:r>`
  const size = run.sizeHalfPoints ?? DEFAULT_SIZE_HALF_POINTS
  let body: string
  if (layout.kind === 'enclose') {
    const enclosure =
      layout.style === 'enlarge'
        ? rPr({
            sizeHalfPoints: Math.round(size * 1.5),
            positionHalfPoints: -Math.round(size * 0.19),
          })
        : plain
    const inside =
      layout.style === 'shrink'
        ? rPr({
            sizeHalfPoints: Math.max(2, Math.round((size * 2) / 3)),
            positionHalfPoints: Math.round(size * 0.1),
          })
        : plain
    body =
      code(' eq \\o\\ac(') +
      code(layout.a, enclosure) +
      code(',') +
      code(layout.b, inside) +
      code(')')
  } else {
    // two lines of half-size text, one raised and one lowered about the baseline (points)
    const small = rPr({ sizeHalfPoints: Math.max(2, Math.round(size / 2)) })
    const up = Math.max(1, Math.round(size / 4))
    const down = Math.max(1, Math.round(size / 10))
    body =
      code(` eq \\o(\\s\\up ${up}(`) +
      code(layout.a, small) +
      code(`),\\s\\do ${down}(`) +
      code(layout.b, small) +
      code('))')
  }
  return (
    `<w:r>${plain}<w:fldChar w:fldCharType="begin"/></w:r>` +
    body +
    `<w:r>${plain}<w:fldChar w:fldCharType="end"/></w:r>`
  )
}


function runRPrXml(run: Run, insideLink: boolean): string {
  // OOXML requires rPr children in schema order:
  // rStyle < rFonts < b < i < strike < color < sz < highlight < u < vertAlign
  if (run.rawRPr !== undefined) return mergeRPrModel(run.rawRPr, run, insideLink)
  const props = modelRPrChildren(run, insideLink).map((c) => c.xml)
  return props.length > 0 ? `<w:rPr>${props.join('')}</w:rPr>` : ''
}


const fieldFlags = (run: Run): string =>
  (run.fldDirty ? ' w:dirty="true"' : '') + (run.fldLock ? ' w:fldLock="true"' : '')


function generateRunXml(run: Run, insideLink: boolean): string {
  const rPr = runRPrXml(run, insideLink)

  // Translate embedded control characters back to OOXML elements.
  // Deleted runs carry their text in w:delText instead of w:t; a moved-away run keeps w:t, as Word writes it.
  const textTag = run.del && !run.del.move ? 'w:delText' : 'w:t'
  const segments: string[] = []
  let buffer = ''
  const flush = () => {
    if (buffer !== '') {
      segments.push(`<${textTag} xml:space="preserve">${escapeXmlText(buffer)}</${textTag}>`)
      buffer = ''
    }
  }
  for (const ch of run.text) {
    if (ch === '\t') {
      flush()
      segments.push('<w:tab/>')
    } else if (ch === '\n') {
      flush()
      segments.push('<w:br/>')
    } else if (ch === '\f') {
      flush()
      segments.push('<w:br w:type="page"/>')
    } else if (ch === '\v') {
      flush()
      segments.push('<w:br w:type="column"/>')
    } else if (ch === '\u001e') {
      flush()
      segments.push('<w:br w:type="textWrapping" w:clear="all"/>')
    } else if (ch === '\u2011') {
      flush()
      segments.push('<w:noBreakHyphen/>')
    } else if (ch === '\u00ad') {
      flush()
      segments.push('<w:softHyphen/>')
    } else {
      buffer += ch
    }
  }
  flush()
  return `<w:r>${rPr}${segments.join('')}</w:r>`
}
