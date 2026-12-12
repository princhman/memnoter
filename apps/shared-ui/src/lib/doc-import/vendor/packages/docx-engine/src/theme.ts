// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import type { ThemeColors, ThemeFonts } from './types'
import { escapeXmlAttr } from './xml-utils'


/**
 * Theme part support (word/theme/theme1.xml). Theme fonts rewrite the
 * major/minor font pair; theme colors rewrite the a:clrScheme entries. Documents
 * whose styles reference theme fonts/colors re-render in Word accordingly.
 */

export const THEME_PART_PATH = 'word/theme/theme1.xml'


export const THEME_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme'


export const THEME_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.theme+xml'


function sectionOf(xml: string, tag: string): string | null {
  return new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`).exec(xml)?.[0] ?? null
}


interface FontGroup {
  latin: string
  ea?: string
  cs?: string
  scripts?: Record<string, string>
}


/** rewrite the typefaces of one font group; a face left undefined keeps what the part has */
function applyFontGroup(xml: string, tag: string, group: FontGroup): string {
  const section = sectionOf(xml, tag)
  if (!section) return xml
  const face = (kind: string, typeface: string) => (all: string, was: string) =>
    was === typeface ? all : `<a:${kind} typeface="${escapeXmlAttr(typeface)}"/>`
  // a panose number describes the face it was written for
  let next = section.replace(/<a:latin typeface="([^"]*)"[^>]*>/, face('latin', group.latin))
  if (group.ea !== undefined)
    next = next.replace(/<a:ea typeface="([^"]*)"[^>]*>/, face('ea', group.ea))
  if (group.cs !== undefined)
    next = next.replace(/<a:cs typeface="([^"]*)"[^>]*>/, face('cs', group.cs))
  if (group.scripts) {
    const fonts = Object.entries(group.scripts)
      .map(
        ([script, typeface]) =>
          `<a:font script="${script}" typeface="${escapeXmlAttr(typeface)}"/>`,
      )
      .join('')
    next = next
      .replace(/\s*<a:font script="[^"]*"[^>]*>/g, '')
      .replace(`</${tag}>`, () => `${fonts}</${tag}>`)
  }
  return xml.replace(section, () => next)
}


export function applyThemeFonts(themeXml: string, fonts: ThemeFonts): string {
  let xml = applyFontGroup(themeXml, 'a:majorFont', {
    latin: fonts.major,
    ea: fonts.majorEastAsia ?? fonts.eastAsia,
    cs: fonts.majorCs,
    scripts: fonts.majorScripts,
  })
  xml = applyFontGroup(xml, 'a:minorFont', {
    latin: fonts.minor,
    ea: fonts.eastAsia,
    cs: fonts.minorCs,
    scripts: fonts.minorScripts,
  })
  if (fonts.name)
    xml = xml.replace(
      /(<a:fontScheme name=")[^"]*(")/,
      (_m, open: string, close: string) => open + escapeXmlAttr(fonts.name!) + close,
    )
  return xml
}


const COLOR_TAGS = [
  'dk2',
  'lt2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
] as const


/** all clrScheme slots, including read-only ones (dk1/lt1 may be sysClr) */
const READ_TAGS = ['dk1', 'lt1', ...COLOR_TAGS, 'hlink', 'folHlink'] as const


/** built-in Office palette: what Word resolves theme colors against when a
 *  document ships no word/theme/theme1.xml part */
export const DEFAULT_THEME_COLORS: Readonly<ThemeColors> = {
  dk1: '000000',
  lt1: 'FFFFFF',
  dk2: '44546A',
  lt2: 'E7E6E6',
  accent1: '4472C4',
  accent2: 'ED7D31',
  accent3: 'A5A5A5',
  accent4: 'FFC000',
  accent5: '5B9BD5',
  accent6: '70AD47',
  hlink: '0563C1',
  folHlink: '954F72',
}


const SYSTEM_SLOTS: Partial<Record<keyof ThemeColors, [name: string, color: string]>> = {
  dk1: ['windowText', '000000'],
  lt1: ['window', 'FFFFFF'],
}


/** a clrScheme slot's colour element; black text and a white page stay the system's pair */
function slotColorXml(tag: (typeof READ_TAGS)[number], hex: string): string {
  const system = SYSTEM_SLOTS[tag]
  return system && system[1] === hex.toUpperCase()
    ? `<a:sysClr val="${system[0]}" lastClr="${system[1]}"/>`
    : `<a:srgbClr val="${hex}"/>`
}


/** the theme's name and its format scheme (fill, line and effect styles) as an a:fmtScheme element */
export interface ThemeFormat {
  name: string
  xml: string
}


export function applyThemeFormat(themeXml: string, format: ThemeFormat): string {
  const scheme = sectionOf(themeXml, 'a:fmtScheme')
  const xml = scheme ? themeXml.replace(scheme, () => format.xml) : themeXml
  return xml.replace(
    /(<a:theme\b[^>]*? name=")[^"]*(")/,
    (_m, open: string, close: string) => open + escapeXmlAttr(format.name) + close,
  )
}


/** Word refuses a theme part without a:fmtScheme; this is the Office one it writes itself */
const OFFICE_FMT_SCHEME =
  '<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/>' +
  '</a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0">' +
  '<a:schemeClr val="phClr"><a:tint val="50000"/><a:satMod val="300000"/></a:schemeClr>' +
  '</a:gs><a:gs pos="35000"><a:schemeClr val="phClr"><a:tint val="37000"/>' +
  '<a:satMod val="300000"/></a:schemeClr></a:gs><a:gs pos="100000">' +
  '<a:schemeClr val="phClr"><a:tint val="15000"/><a:satMod val="350000"/></a:schemeClr>' +
  '</a:gs></a:gsLst><a:lin ang="16200000" scaled="1"/></a:gradFill>' +
  '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr">' +
  '<a:tint val="100000"/><a:shade val="100000"/><a:satMod val="130000"/></a:schemeClr>' +
  '</a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:tint val="50000"/>' +
  '<a:shade val="100000"/><a:satMod val="350000"/></a:schemeClr></a:gs></a:gsLst>' +
  '<a:lin ang="16200000" scaled="0"/></a:gradFill></a:fillStyleLst><a:lnStyleLst>' +
  '<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr">' +
  '<a:shade val="95000"/><a:satMod val="105000"/></a:schemeClr></a:solidFill>' +
  '<a:prstDash val="solid"/></a:ln><a:ln w="25400" cap="flat" cmpd="sng" algn="ctr">' +
  '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
  '<a:ln w="38100" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/>' +
  '</a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst><a:effectStyleLst>' +
  '<a:effectStyle><a:effectLst>' +
  '<a:outerShdw blurRad="40000" dist="20000" dir="5400000" rotWithShape="0">' +
  '<a:srgbClr val="000000"><a:alpha val="38000"/></a:srgbClr></a:outerShdw></a:effectLst>' +
  '</a:effectStyle><a:effectStyle><a:effectLst>' +
  '<a:outerShdw blurRad="40000" dist="23000" dir="5400000" rotWithShape="0">' +
  '<a:srgbClr val="000000"><a:alpha val="35000"/></a:srgbClr></a:outerShdw></a:effectLst>' +
  '</a:effectStyle><a:effectStyle><a:effectLst>' +
  '<a:outerShdw blurRad="40000" dist="23000" dir="5400000" rotWithShape="0">' +
  '<a:srgbClr val="000000"><a:alpha val="35000"/></a:srgbClr></a:outerShdw></a:effectLst>' +
  '<a:scene3d><a:camera prst="orthographicFront"><a:rot lat="0" lon="0" rev="0"/>' +
  '</a:camera><a:lightRig rig="threePt" dir="t"><a:rot lat="0" lon="0" rev="1200000"/>' +
  '</a:lightRig></a:scene3d><a:sp3d><a:bevelT w="63500" h="25400"/></a:sp3d>' +
  '</a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill>' +
  '<a:schemeClr val="phClr"/></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst>' +
  '<a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="40000"/><a:satMod val="350000"/>' +
  '</a:schemeClr></a:gs><a:gs pos="40000"><a:schemeClr val="phClr"><a:tint val="45000"/>' +
  '<a:shade val="99000"/><a:satMod val="350000"/></a:schemeClr></a:gs><a:gs pos="100000">' +
  '<a:schemeClr val="phClr"><a:shade val="20000"/><a:satMod val="255000"/></a:schemeClr>' +
  '</a:gs></a:gsLst><a:path path="circle">' +
  '<a:fillToRect l="50000" t="-80000" r="50000" b="180000"/></a:path></a:gradFill>' +
  '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr">' +
  '<a:tint val="80000"/><a:satMod val="300000"/></a:schemeClr></a:gs><a:gs pos="100000">' +
  '<a:schemeClr val="phClr"><a:shade val="30000"/><a:satMod val="200000"/></a:schemeClr>' +
  '</a:gs></a:gsLst><a:path path="circle">' +
  '<a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill>' +
  '</a:bgFillStyleLst></a:fmtScheme>'


function clrSchemeXml(colors: ThemeColors): string {
  const c = (tag: (typeof READ_TAGS)[number]) =>
    `<a:${tag}>${slotColorXml(tag, colors[tag] ?? DEFAULT_THEME_COLORS[tag]!)}</a:${tag}>`
  return (
    `<a:clrScheme name="${escapeXmlAttr(colors.name ?? 'Office')}">` +
    READ_TAGS.map(c).join('') +
    '</a:clrScheme>'
  )
}


function fontSchemeXml(fonts: ThemeFonts): string {
  const font = (tag: string, typeface: string) =>
    `<${tag}><a:latin typeface="${escapeXmlAttr(typeface)}"/>` +
    `<a:ea typeface="${escapeXmlAttr(fonts.eastAsia ?? '')}"/><a:cs typeface=""/></${tag}>`
  return `<a:fontScheme name="Office">${font('a:majorFont', fonts.major)}${font('a:minorFont', fonts.minor)}</a:fontScheme>`
}


/** Minimal but complete theme part for documents that have none (e.g. the blank template). */
export function buildThemeXml(
  fonts: ThemeFonts,
  colors: ThemeColors,
  format?: ThemeFormat,
): string {
  const skeleton =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">' +
    '<a:themeElements>' +
    clrSchemeXml(colors) +
    fontSchemeXml(fonts) +
    OFFICE_FMT_SCHEME +
    '</a:themeElements></a:theme>'
  // the faces beyond the Latin pair and the format scheme go in the way they do for an existing part
  const themed = applyThemeFonts(skeleton, fonts)
  return format ? applyThemeFormat(themed, format) : themed
}
