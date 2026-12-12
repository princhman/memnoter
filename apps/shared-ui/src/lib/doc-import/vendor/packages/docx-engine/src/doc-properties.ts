// Adapted from GenOffice 347d901; local modifications are listed in vendor/UPSTREAM.
import { escapeXmlText } from './xml-utils'


/** docProps/core.xml — the core properties part. */ // lint-allow: em-dash
export const CORE_PROPERTIES_PATH = 'docProps/core.xml'

/** docProps/app.xml — the extended properties part. */ // lint-allow: em-dash
export const APP_PROPERTIES_PATH = 'docProps/app.xml'


export const CORE_PROPERTIES_CONTENT_TYPE =
  'application/vnd.openxmlformats-package.core-properties+xml'

export const CORE_PROPERTIES_REL_TYPE =
  'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'

export const APP_PROPERTIES_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.extended-properties+xml'

export const APP_PROPERTIES_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties'


/** Application a new GenOffice document records in docProps/app.xml */
export const NEW_DOCUMENT_APPLICATION = 'GenOffice'

/** Template a new GenOffice document records (Word's own default) */
export const NEW_DOCUMENT_TEMPLATE = 'Normal.dotm'

/**
 * OOXML AppVersion uses a two-component XX.YYYY value, not semver
 * (ISO/IEC 29500-1, section 22.2.2.2). Record the docx-engine major/minor,
 * right-padding the minor to four digits; the patch component is omitted.
 * A blank-template test pins this stamp to the package major/minor.
 */
export const NEW_DOCUMENT_APP_VERSION = '0.1000'


/** the W3CDTF stamp Word writes into core properties (seconds, Z) */
export function w3cdtfStamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}


/**
 * Word-like core part of a freshly created document: no creator or other
 * people data, just the creation/modification stamp and revision 0 — the // lint-allow: em-dash
 * template has not been saved anywhere yet, and the first save bumps the
 * revision to 1 the way Word's first Ctrl+S does (genoffice#2554).
 */
export function newDocumentCorePropertiesXml(created: Date = new Date()): string {
  const stamp = w3cdtfStamp(created)
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"' +
    ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"' +
    ' xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>` +
    '<cp:revision>0</cp:revision>' +
    '</cp:coreProperties>'
  )
}


/** Word-like extended part of a freshly created document (no company/manager).
 *  `omitGeneratorFields` drops Application and AppVersion — the fields that name // lint-allow: em-dash
 *  the generating tool — while the harmless Word-default Template stays // lint-allow: em-dash
 *  (genoffice#2554: consumers that must not look machine-generated then skip a
 *  set_properties pass). */
export function newDocumentAppPropertiesXml(
  opts: {
    application?: string
    appVersion?: string
    template?: string
    omitGeneratorFields?: boolean
  } = {},
): string {
  const template = opts.template ?? NEW_DOCUMENT_TEMPLATE
  const fields = opts.omitGeneratorFields
    ? ''
    : `<Application>${escapeXmlText(opts.application ?? NEW_DOCUMENT_APPLICATION)}</Application>` +
      `<AppVersion>${escapeXmlText(opts.appVersion ?? NEW_DOCUMENT_APP_VERSION)}</AppVersion>`
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"' +
    ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    `<Template>${escapeXmlText(template)}</Template>` +
    fields +
    '</Properties>'
  )
}
