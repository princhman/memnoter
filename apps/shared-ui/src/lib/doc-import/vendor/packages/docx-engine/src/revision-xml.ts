// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
/**
 * Accept / reject tracked changes in a raw WordprocessingML part (headers,
 * footers, footnotes, endnotes): the parts the editor never loads as nodes.
 * Word's Accept All semantics on the markup itself: deleted runs leave,
 * inserted runs stay unwrapped, moved text stays only at its destination,
 * property-change records drop, a deleted paragraph mark joins the paragraph
 * into the next one, a deleted row goes.
 */

export type RevisionXmlMode = 'accept' | 'reject'


export type RevisionXmlType = 'insertion' | 'deletion' | 'formatting' | 'move'


export interface RevisionXmlFilter {
  /** case-insensitive w:author match */
  author?: string
  type?: RevisionXmlType
  /** ISO date: only changes recorded strictly before it */
  before?: string
  /** exact w:date match */
  date?: string
  /** w:id of the wrapper / record */
  ids?: string[]
}


/** one accept / reject the editor applied to a part it holds as a display model */
export interface RevisionResolution {
  mode: RevisionXmlMode
  /** absent = every tracked change in the part */
  filter?: RevisionXmlFilter
}


/** who wrote one pending tracked change, as the editor's record summary carries it */
export interface TrackedChangeRecord {
  kind: 'ins' | 'del' | 'move' | 'formatting'
  author?: string
  date?: string
  /** the record's own w:id (selective accept addresses the XML record by it) */
  id?: string
}
