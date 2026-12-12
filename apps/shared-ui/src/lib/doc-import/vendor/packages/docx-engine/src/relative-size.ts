// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.


/** what a relative width is a share of (wp14:sizeRelH relativeFrom) */
export const REL_SIZE_FROM_H = [
  'margin',
  'page',
  'leftMargin',
  'rightMargin',
  'insideMargin',
  'outsideMargin',
] as const


/** what a relative height is a share of (wp14:sizeRelV relativeFrom) */
export const REL_SIZE_FROM_V = [
  'margin',
  'page',
  'topMargin',
  'bottomMargin',
  'insideMargin',
  'outsideMargin',
] as const


export type RelSizeFrom = (typeof REL_SIZE_FROM_H)[number] | (typeof REL_SIZE_FROM_V)[number]


/** a side of a drawing sized as a share of the page: percent (40 is 40%) of `from` */
export interface RelSize {
  from: RelSizeFrom
  pct: number
}


/** wp14:sizeRelH / wp14:sizeRelV of a drawing; a side Word sizes absolutely (pct 0) is absent */
export interface DrawingRelSize {
  w?: RelSize
  h?: RelSize
}
