// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import type { CharIndents, NumberingLevel, ParaAlign, ParaBorderSides, Run, TabStop} from './types'


export type PropSource =
  'direct' | 'numbering' | 'paraStyle' | 'charStyle' | 'tableStyle' | 'docDefaults' | 'builtin'


export interface LineSpacing {
  rule: 'auto' | 'atLeast' | 'exact'
  raw: number
}


export interface EffectivePPr {
  styleId?: string
  align?: ParaAlign
  bidi: boolean
  indent: { left: number; right: number; firstLine: number; chars?: CharIndents }
  spacing: {
    before: number
    after: number
    beforeAuto: boolean
    afterAuto: boolean
    line?: LineSpacing
  }
  keepNext: boolean
  keepLines: boolean
  pageBreakBefore: boolean
  widowControl: boolean
  contextualSpacing: boolean
  suppressLineNumbers: boolean
  snapToGrid: boolean
  autoSpaceDE: boolean
  autoSpaceDN: boolean
  wordWrap: boolean
  overflowPunct: boolean
  tabStops: TabStop[]
  borders?: ParaBorderSides
  shading?: string
  eastAsiaLang?: string
  list?: { numId: string; ilvl: number; level?: NumberingLevel }
  /** paragraph-mark rPr resolved through the same chain */
  mark: EffectiveRPr
  /** the mark is hidden (direct / style / default-style w:vanish, specVanish excluded) */
  hidden: boolean
  source: Record<string, PropSource>
}


export interface EffectiveRPr {
  styleId?: string
  cs: boolean
  bold: boolean
  italic: boolean
  sizeHalfPoints: number
  fonts: { ascii?: string; eastAsia?: string; cs?: string; eaSlotEmpty?: boolean }
  color?: string
  underline: boolean
  strike: boolean
  caps: 'none' | 'all' | 'small'
  vanish: boolean
  /** w:snapToGrid off (direct / character style / paragraph style): the run leaves the character grid */
  snapToGrid?: false
  charSpacingTwips: number
  kernHalfPoints?: number
  vertAlign?: 'superscript' | 'subscript'
  bdr?: Run['bdr']
  shading?: string
  eastAsiaLang?: string
  source: Record<string, PropSource>
  /** toggles whose style-layer XOR inverted the winning layer's own value (display override) */
  styleXor?: Array<'bold' | 'italic' | 'strike' | 'vanish'>
}
