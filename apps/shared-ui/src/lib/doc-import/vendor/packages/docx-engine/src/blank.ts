// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import JSZip from 'jszip'
import { APP_PROPERTIES_CONTENT_TYPE, APP_PROPERTIES_PATH, APP_PROPERTIES_REL_TYPE, CORE_PROPERTIES_CONTENT_TYPE, CORE_PROPERTIES_PATH, CORE_PROPERTIES_REL_TYPE, newDocumentAppPropertiesXml, newDocumentCorePropertiesXml } from './doc-properties'
import { THEME_CONTENT_TYPE, THEME_PART_PATH, THEME_REL_TYPE, buildThemeXml } from './theme'
import type { ThemeColors, ThemeFonts } from './types'


/**
 * Blank document template for "new document" and AI from-scratch generation.
 *
 * The generate layer only references styles / numbering that already exist in
 * the package, so a fresh document must ship with the standard set: Normal,
 * Heading1-6, ListParagraph, Hyperlink, TOC1-9 (for generated TOC fields),
 * plus bullet (numId 1) and decimal (numId 2) numbering definitions.
 */

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'


const DOC_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'


/** numId of the template's bullet list definition */
export const BLANK_BULLET_NUM_ID = '1'

/** numId of the template's ordered (decimal) list definition */
export const BLANK_ORDERED_NUM_ID = '2'


/** TOC entry styles referenced by generateTocFieldXml (indent grows per level) */
function tocStyle(level: number): string {
  const ind = level > 1 ? `<w:ind w:left="${220 * (level - 1)}"/>` : ''
  return (
    `<w:style w:type="paragraph" w:styleId="TOC${level}"><w:name w:val="toc ${level}"/>` +
    '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>' +
    `<w:pPr><w:spacing w:after="100"/>${ind}</w:pPr></w:style>`
  )
}


function headingStyle(level: number, sizeHalfPoints: number): string {
  // Word lists Heading 3+ in the gallery only once the document uses them
  const hidden = level >= 3 ? '<w:semiHidden/><w:unhideWhenUsed/>' : ''
  return (
    `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/>` +
    `<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/>${hidden}<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="${level <= 2 ? 240 : 160}" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>` +
    `<w:rPr><w:b/><w:sz w:val="${sizeHalfPoints}"/><w:szCs w:val="${sizeHalfPoints}"/></w:rPr></w:style>`
  )
}


/** accent1 (4472C4) shade BF / text1 tints of the Office theme, as Word caches them in w:val */
const ACCENT_DARK = 'w:val="2F5496" w:themeColor="accent1" w:themeShade="BF"'

const TEXT_BF = 'w:val="404040" w:themeColor="text1" w:themeTint="BF"'

const TEXT_A6 = 'w:val="595959" w:themeColor="text1" w:themeTint="A6"'

const TEXT_A5 = 'w:val="5A5A5A" w:themeColor="text1" w:themeTint="A5"'


function paraStyle(id: string, name: string, priority: number, pPr: string, rPr = ''): string {
  return (
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>` +
    `<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="${priority}"/><w:qFormat/>` +
    `<w:pPr>${pPr}</w:pPr>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:style>`
  )
}


function charStyle(id: string, name: string, priority: number, rPr: string): string {
  return (
    `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${name}"/>` +
    `<w:uiPriority w:val="${priority}"/><w:qFormat/><w:rPr>${rPr}</w:rPr></w:style>`
  )
}


/** Word's Quick Style set (Normal and the headings are defined separately), in gallery order */
const QUICK_STYLES_XML =
  '<w:style w:type="paragraph" w:styleId="NoSpacing"><w:name w:val="No Spacing"/><w:uiPriority w:val="1"/><w:qFormat/>' +
  '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>' +
  paraStyle(
    'Title',
    'Title',
    10,
    '<w:spacing w:after="80" w:line="240" w:lineRule="auto"/><w:contextualSpacing/>',
    '<w:spacing w:val="-10"/><w:kern w:val="28"/><w:sz w:val="56"/><w:szCs w:val="56"/>',
  ) +
  paraStyle(
    'Subtitle',
    'Subtitle',
    11,
    '<w:spacing w:after="160"/>',
    `<w:color ${TEXT_A6}/><w:spacing w:val="15"/><w:sz w:val="28"/><w:szCs w:val="28"/>`,
  ) +
  charStyle('SubtleEmphasis', 'Subtle Emphasis', 19, `<w:i/><w:iCs/><w:color ${TEXT_BF}/>`) +
  charStyle('Emphasis', 'Emphasis', 20, '<w:i/><w:iCs/>') +
  charStyle('IntenseEmphasis', 'Intense Emphasis', 21, `<w:i/><w:iCs/><w:color ${ACCENT_DARK}/>`) +
  charStyle('Strong', 'Strong', 22, '<w:b/><w:bCs/>') +
  paraStyle(
    'Quote',
    'Quote',
    29,
    '<w:spacing w:before="200" w:after="480"/><w:jc w:val="center"/>',
    `<w:i/><w:iCs/><w:color ${TEXT_BF}/>`,
  ) +
  paraStyle(
    'IntenseQuote',
    'Intense Quote',
    30,
    `<w:pBdr><w:top w:val="single" w:sz="4" w:space="10" w:color="2F5496" w:themeColor="accent1" w:themeShade="BF"/>` +
      `<w:bottom w:val="single" w:sz="4" w:space="10" w:color="2F5496" w:themeColor="accent1" w:themeShade="BF"/></w:pBdr>` +
      '<w:spacing w:before="360" w:after="440"/><w:ind w:left="864" w:right="864"/><w:jc w:val="center"/>',
    `<w:i/><w:iCs/><w:color ${ACCENT_DARK}/>`,
  ) +
  charStyle('SubtleReference', 'Subtle Reference', 31, `<w:smallCaps/><w:color ${TEXT_A5}/>`) +
  charStyle(
    'IntenseReference',
    'Intense Reference',
    32,
    `<w:b/><w:bCs/><w:smallCaps/><w:color ${ACCENT_DARK}/><w:spacing w:val="5"/>`,
  ) +
  charStyle('BookTitle', 'Book Title', 33, '<w:b/><w:bCs/><w:i/><w:iCs/><w:spacing w:val="5"/>') +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/>' +
  '<w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>'


// A document without w:compat is laid out in Word's oldest table mode: a table's
// indent is measured to its cell text, so its border hangs into the left margin.
// New documents start in the current mode, as Word's own do.
const SETTINGS_XML =
  XML_DECL +
  '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:defaultTabStop w:val="720"/><w:compat>' +
  '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>' +
  '</w:compat></w:settings>'


// Word's default table style: without it Word gives a table no cell margins, so
// text in a table inserted here touched its borders (probe 2026-11-23)
const TABLE_NORMAL_XML =
  '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/>' +
  '<w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/>' +
  '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>' +
  '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'


// Word for Mac 16 lays a document without a theme part out in the current
// Office theme: the colors it caches for a built-in table style's accents are
// these (probe 2026-11-23, Grid Table 4 Accent 1 -> 156082, Accent 2 -> E97132).
// New documents carry the theme, so Docs reads the same colors instead of
// falling back to its older palette.
export const WORD_THEME_COLORS: Readonly<ThemeColors> = {
  name: 'Office',
  dk1: '000000',
  lt1: 'FFFFFF',
  dk2: '0E2841',
  lt2: 'E8E8E8',
  accent1: '156082',
  accent2: 'E97132',
  accent3: '196B24',
  accent4: '0F9ED5',
  accent5: 'A02B93',
  accent6: '4EA72E',
  hlink: '467886',
  folHlink: '96607D',
}


export const WORD_THEME_FONTS: Readonly<ThemeFonts> = { major: 'Aptos Display', minor: 'Aptos' }


const stylesXml = (eastAsiaFont?: string, lang?: string, wordDefaults = false): string =>
  XML_DECL +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr>' +
  `<w:rFonts w:ascii="Calibri"${eastAsiaFont ? ` w:eastAsia="${eastAsiaFont}"` : ''} w:hAnsi="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/>` +
  (lang ? `<w:lang w:val="${lang}"/>` : '') +
  '</w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  (wordDefaults ? TABLE_NORMAL_XML : '') +
  headingStyle(1, 32) +
  headingStyle(2, 28) +
  headingStyle(3, 26) +
  headingStyle(4, 24) +
  headingStyle(5, 22) +
  headingStyle(6, 22) +
  QUICK_STYLES_XML +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
  '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
  Array.from({ length: 9 }, (_, i) => tocStyle(i + 1)).join('') +
  '</w:styles>'


/** name -> style id and kind for every style the blank template defines: a
    legacy document's built-in style of the same name maps onto it instead of
    being emitted beside it (two styles under one name is a Word repair). */
export const BLANK_STYLES_BY_NAME: ReadonlyMap<
  string,
  { id: string; kind: 'paragraph' | 'character' }
> = new Map(
  [
    ...stylesXml().matchAll(
      /<w:style w:type="(\w+)"[^>]*w:styleId="([^"]+)"><w:name w:val="([^"]+)"/g,
    ),
  ].map((m) => {
    const kind = m[1] === 'character' ? ('character' as const) : ('paragraph' as const)
    return [m[3]!, { id: m[2]!, kind }] as const
  }),
)


/** the boolean toggles the template's own rPr / pPr can carry, per layer */
const BLANK_RUN_TOGGLES = [
  'w:b',
  'w:bCs',
  'w:i',
  'w:iCs',
  'w:strike',
  'w:caps',
  'w:smallCaps',
  'w:vanish',
] as const

const BLANK_PARAGRAPH_TOGGLES = [
  'w:keepNext',
  'w:keepLines',
  'w:widowControl',
  'w:contextualSpacing',
] as const


/** is the tag present in this XML fragment switched on (no explicit off)? */
const blankToggleOn = (xml: string, tag: string): boolean => {
  const m = new RegExp(`<${tag.replace(':', '\\:')}((?:\\s[^>]*)?)/>`).exec(xml)
  if (!m) return false
  return !/w:val="(?:0|false|off)"/.test(m[1] ?? '')
}


export interface BlankStyleToggles {
  /** rPr toggles the template chain turns ON (w:b, w:i, …) */
  run: readonly string[]
  /** pPr toggles the template chain turns ON (w:keepNext, w:contextualSpacing, …) */
  paragraph: readonly string[]
}


/** styleId -> the toggles the template style chain turns ON. A legacy document
    whose style maps onto a template style inherits these silently once it
    carries the template's w:styleId — so a property its own chain leaves // lint-allow: em-dash
    silent must be stated explicitly off instead (a plain-heading document
    mapped onto the bold template headings would otherwise come out bold). */
export const BLANK_STYLE_ON_TOGGLES_BY_ID: ReadonlyMap<string, BlankStyleToggles> = (() => {
  const own = new Map<string, { basedOn?: string; run: string[]; paragraph: string[] }>()
  for (const m of stylesXml().matchAll(
    /<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g,
  )) {
    const id = m[1]!
    const body = m[2] ?? ''
    const rPr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(body)?.[1] ?? ''
    const pPr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(body)?.[1] ?? ''
    own.set(id, {
      basedOn: /<w:basedOn w:val="([^"]+)"/.exec(body)?.[1],
      run: BLANK_RUN_TOGGLES.filter((tag) => blankToggleOn(rPr, tag)),
      paragraph: BLANK_PARAGRAPH_TOGGLES.filter((tag) => blankToggleOn(pPr, tag)),
    })
  }
  const folded = new Map<string, BlankStyleToggles>()
  const fold = (id: string, seen = new Set<string>()): BlankStyleToggles => {
    const cached = folded.get(id)
    if (cached) return cached
    const def = own.get(id)
    if (!def || seen.has(id)) return { run: [], paragraph: [] }
    seen.add(id)
    const base = def.basedOn ? fold(def.basedOn, seen) : { run: [], paragraph: [] }
    const toggles: BlankStyleToggles = {
      run: [...new Set([...base.run, ...def.run])],
      paragraph: [...new Set([...base.paragraph, ...def.paragraph])],
    }
    folded.set(id, toggles)
    return toggles
  }
  for (const id of own.keys()) fold(id)
  return folded
})()


function bulletLevels(): string {
  let xml = ''
  for (let ilvl = 0; ilvl < 5; ilvl++) {
    xml +=
      `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#61623;"/>` +
      `<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr>` +
      '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>'
  }
  return xml
}


function decimalLevels(): string {
  let xml = ''
  for (let ilvl = 0; ilvl < 5; ilvl++) {
    xml +=
      `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${ilvl + 1}."/>` +
      `<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`
  }
  return xml
}


/** The blank template's numbering.xml (bullet numId 1 / decimal numId 2);
 *  base content used when the document has no such part */
export const BLANK_NUMBERING_XML =
  XML_DECL +
  '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  `<w:abstractNum w:abstractNumId="0">${bulletLevels()}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1">${decimalLevels()}</w:abstractNum>` +
  `<w:num w:numId="${BLANK_BULLET_NUM_ID}"><w:abstractNumId w:val="0"/></w:num>` +
  `<w:num w:numId="${BLANK_ORDERED_NUM_ID}"><w:abstractNumId w:val="1"/></w:num>` +
  '</w:numbering>'


const NUMBERING_XML = BLANK_NUMBERING_XML


export type BlankPaperSize = 'A4' | 'Letter'


const PAPER_TWIPS: Record<BlankPaperSize, { w: number; h: number }> = {
  A4: { w: 11906, h: 16838 },
  Letter: { w: 12240, h: 15840 },
}


export interface BlankDocxOptions {
  /**
   * docDefaults East Asian font (w:eastAsia); pick per UI language so e.g.
   * Japanese/Korean users don't start with a Simplified-Chinese face.
   * When omitted no w:eastAsia is written — like an en-US Word document, // lint-allow: em-dash
   * Word/our renderer then substitute per script when CJK text appears.
   */
  eastAsiaFont?: string
  /**
   * docDefaults w:lang w:val (BCP-47). Word hyphenates only text that declares a
   * language; omitted, none is written.
   */
  lang?: string
  /** Page size of the single section; defaults to A4. */
  paperSize?: BlankPaperSize
  /** Creation stamp of docProps/core.xml; defaults to now (tests pin a fixed date). */
  createdAt?: Date
  /** docProps/app.xml Application; defaults to "GenOffice". */
  application?: string
  /** docProps/app.xml AppVersion; defaults to the OOXML-formatted engine major/minor. */
  appVersion?: string
  /** docProps/app.xml Template; defaults to Word's "Normal.dotm". */
  template?: string
  /** start like a document Word creates: the current compatibility mode
   *  (settings.xml), the Normal Table style and the current Office theme. Converters that write their own
   *  settings part, or keep an older mode, leave it off; defaults to false. */
  wordDefaults?: boolean
  /** drop the Application / AppVersion generator fields from docProps/app.xml
   *  (the Word-default Template stays); defaults to false. */
  omitGeneratorFields?: boolean
}


/** Build a minimal valid .docx: one empty paragraph, portrait page, standard styles. */
export async function buildBlankDocx(options?: BlankDocxOptions): Promise<Uint8Array> {
  const zip = new JSZip()

  zip.file(
    '[Content_Types].xml',
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
      (options?.wordDefaults
        ? '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
          `<Override PartName="/${THEME_PART_PATH}" ContentType="${THEME_CONTENT_TYPE}"/>`
        : '') +
      `<Override PartName="/${CORE_PROPERTIES_PATH}" ContentType="${CORE_PROPERTIES_CONTENT_TYPE}"/>` +
      `<Override PartName="/${APP_PROPERTIES_PATH}" ContentType="${APP_PROPERTIES_CONTENT_TYPE}"/>` +
      '</Types>',
  )

  zip.file(
    '_rels/.rels',
    `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      `<Relationship Id="rId2" Type="${CORE_PROPERTIES_REL_TYPE}" Target="${CORE_PROPERTIES_PATH}"/>` +
      `<Relationship Id="rId3" Type="${APP_PROPERTIES_REL_TYPE}" Target="${APP_PROPERTIES_PATH}"/>` +
      '</Relationships>',
  )

  zip.file(
    'word/_rels/document.xml.rels',
    `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
      (options?.wordDefaults
        ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
          `<Relationship Id="rId4" Type="${THEME_REL_TYPE}" Target="theme/theme1.xml"/>`
        : '') +
      '</Relationships>',
  )

  const wordDefaults = options?.wordDefaults === true
  zip.file('word/styles.xml', stylesXml(options?.eastAsiaFont, options?.lang, wordDefaults))
  zip.file('word/numbering.xml', NUMBERING_XML)
  if (wordDefaults) {
    zip.file('word/settings.xml', SETTINGS_XML)
    zip.file(
      THEME_PART_PATH,
      buildThemeXml({ ...WORD_THEME_FONTS, eastAsia: options?.eastAsiaFont }, WORD_THEME_COLORS),
    )
  }

  // Word always writes both parts; a document created here carries minimal
  // Word-like ones so later property sets have a home (and DMS tools see the
  // expected metadata instead of nothing)
  zip.file(CORE_PROPERTIES_PATH, newDocumentCorePropertiesXml(options?.createdAt))
  zip.file(
    APP_PROPERTIES_PATH,
    newDocumentAppPropertiesXml({
      application: options?.application,
      appVersion: options?.appVersion,
      template: options?.template,
      omitGeneratorFields: options?.omitGeneratorFields,
    }),
  )

  const paper = PAPER_TWIPS[options?.paperSize ?? 'A4']
  const sectPr =
    `<w:sectPr><w:pgSz w:w="${paper.w}" w:h="${paper.h}"/>` +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>' +
    '</w:sectPr>'
  zip.file(
    'word/document.xml',
    `${XML_DECL}<w:document ${DOC_NS}><w:body><w:p/>${sectPr}</w:body></w:document>`,
  )

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
