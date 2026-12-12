// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import { decodeEntities} from './parse-xml-text'
import type { Run} from './types'


function* bookmarkStartsIn(xml: string): Iterable<string> {
  for (const m of xml.matchAll(/<w:bookmarkStart [^>]*w:name=(?:"([^"]+)"|'([^']+)')/g))
    yield decodeEntities(m[1] ?? m[2] ?? '')
}


/** Bookmarks carried inside the numbering field disappear with it when the field is deleted. */
export function mathTypeFieldBookmarkNames(runs: readonly Run[] = []): Set<string> {
  const names = new Set<string>()
  for (const run of runs) {
    if (!run.mathTypeFieldXml) continue
    for (const name of bookmarkStartsIn(run.mathTypeFieldXml)) names.add(name)
  }
  return names
}


/**
 * What stands for a field Word keeps without a result (a NEXT, a SKIPIF): the
 * run needs a character to carry the field, and this one takes no room. It is
 * never written to the file.
 */
export const NO_FIELD_RESULT = '\u200b'


/**
 * The mail-merge fields whose `«Name»` operands are written as nested merge
 * fields: Word reads a data column no other way, in a SKIPIF or a NEXTIF as in
 * an IF.
 */
export const MERGE_RULE_INSTR_RE = /^\s*(?:IF|SKIPIF|NEXTIF)\s[^«]*«[^»]+»/


/** the bookmark a SET or an ASK instruction names */
export const ruleBookmarkName = (instr: string): string | undefined =>
  /^\s*(?:SET|ASK)\s+(?:"([^"]+)"|([^\s"]+))/
    .exec(instr)
    ?.slice(1)
    .find((name) => name)
