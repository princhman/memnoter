import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { CANONICAL_DOCX_PARSE_OPTIONS, openOwnedCanonicalDocx } from '@stll/folio-core/docx/canonicalSessionInput';
import { createCanonicalSessionTaking } from '@stll/folio-core/canonical/canonicalSession';
import { serializeCanonicalSave } from '@stll/folio-core/docx/canonicalSave';
import { citationDocx } from './support/citation-docx.mjs';
import { citationInstruction, citationTags, parseWordSources, readWordSources, withWordSources, wordSource } from '../src/lib/word-bibliography.ts';
import { formatBibliography, formatCitation } from '../src/lib/reference-format.ts';

const lee = { id: 'r2', citationKey: 'lee2019', csl: { type: 'article-journal', title: 'Spacing effects', author: [{ family: 'Lee', given: 'Min' }, { family: 'Park', given: 'Ji-woo' }], issued: { 'date-parts': [[2019]] }, 'container-title': 'Memory', volume: 12, issue: 3, page: '1-9', DOI: '10.1/xyz' } };

async function repack(bytes) {
  const parsed = await openOwnedCanonicalDocx(bytes.buffer, { ...CANONICAL_DOCX_PARSE_OPTIONS });
  if (parsed.isErr()) throw parsed.error;
  const session = createCanonicalSessionTaking(parsed.value.document, parsed.value.document.package.styles);
  if (session.isErr()) throw session.error;
  const saved = await serializeCanonicalSave({ snapshot: session.value.captureSaveSnapshot(), featureFlags: { selectiveSave: false } });
  return JSZip.loadAsync(saved.buffer);
}

test('Word citations, bibliography and sources survive a full repack', async () => {
  const zip = await repack(await citationDocx());
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /<w:sdtPr><w:id w:val="-1001"\/><w:citation\/><\/w:sdtPr><w:sdtContent><w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText xml:space="preserve"> CITATION Smi20 \\l 1033 <\/w:instrText>/);
  assert.match(xml, /<w:docPartGallery w:val="Bibliographies"\/>[\s\S]*<w:bibliography\/>[\s\S]*BIBLIOGRAPHY [\s\S]*Oxford University Press\.[\s\S]*w:fldCharType="end"/);
  const sources = parseWordSources(await zip.file('customXml/item1.xml').async('string'));
  assert.equal(sources.get('Smi20').author[0].family, 'Smith');
  assert.ok(zip.file('customXml/itemProps1.xml'));
});

test('saving adds the sources our citations name and keeps Word\'s own', async () => {
  const zip = await JSZip.loadAsync(await citationDocx());
  const xml = await zip.file('word/document.xml').async('string');
  zip.file('word/document.xml', xml.replace('Tail paragraph</w:t></w:r>', `Tail paragraph</w:t></w:r><w:fldSimple w:instr="${citationInstruction(['lee2019'])}"><w:r><w:t>(Lee &amp; Park, 2019)</w:t></w:r></w:fldSimple>`));
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const once = await withWordSources(bytes, [lee]);
  const sources = await readWordSources(once);
  assert.deepEqual([...sources.keys()], ['Smi20', 'lee2019']);
  assert.equal(sources.get('lee2019')['container-title'], 'Memory');
  assert.equal(await withWordSources(once, [lee]), once, 'a second save adds nothing');

  const sourcesXml = async bytes => (await JSZip.loadAsync(bytes)).file('customXml/item1.xml').async('string');
  const ieee = await withWordSources(once, [lee], 'ieee');
  assert.match(await sourcesXml(ieee), /<b:Sources SelectedStyle="\\IEEE2006OfficeOnline\.xsl" StyleName="IEEE" Version="2006" xmlns:b=/, "Word's style follows the chosen one");
  assert.equal(await withWordSources(ieee, [lee], 'ieee'), ieee, 'a matching style is left alone');
  assert.equal(await withWordSources(ieee, [lee], 'vancouver'), ieee, 'Word has no Vancouver, so its style stays');
});

test('a package without sources gets a bibliography part Word can find', async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:fldSimple w:instr="${citationInstruction(['lee2019', 'Other'])}"/></w:p></w:body></w:document>`);
  const out = await JSZip.loadAsync(await withWordSources(await zip.generateAsync({ type: 'arraybuffer' }), [lee]));
  assert.match(await out.file('customXml/itemProps1.xml').async('string'), /schemaRef ds:uri="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/bibliography"/);
  assert.match(await out.file('word/_rels/document.xml.rels').async('string'), /relationships\/customXml" Target="..\/customXml\/item1.xml"/);
  assert.match(await out.file('[Content_Types].xml').async('string'), /\/customXml\/itemProps1.xml/);
  assert.deepEqual([...parseWordSources(await out.file('customXml/item1.xml').async('string')).keys()], ['lee2019']);
});

test('citation instructions and APA text', () => {
  assert.deepEqual(citationTags(citationInstruction(['a', 'b'])), ['a', 'b']);
  assert.equal(formatCitation([lee.csl]), '(Lee & Park, 2019)');
  assert.match(wordSource('lee2019', lee.csl), /<b:SourceType>JournalArticle<\/b:SourceType>[\s\S]*<b:JournalName>Memory<\/b:JournalName>/);
});

test('module references become a .bib that \\cite can use', async () => {
  const { referencesBib } = await import('../src/lib/latex/module-references.ts');
  const bib = referencesBib([{ id: 'r3', citationKey: 'who2020', csl: { type: 'report', title: 'Sleep', author: [{ literal: 'World Health Organization' }], issued: { 'date-parts': [[2020]] } } }, lee]);
  assert.match(bib, /^% Written by Memnoter[\s\S]*@article\{lee2019,[\s\S]*@techreport\{who2020,/);
  assert.doesNotMatch(bib, /r3|r2/, 'storage ids stay out of the .bib');
});

test('numbered styles number works by first appearance in the document', () => {
  const smith = { id: 'r1', type: 'book', title: 'Memory and Learning', author: [{ family: 'Smith', given: 'Jane' }], issued: { 'date-parts': [[2020]] }, publisher: 'Oxford University Press' };
  // Smith is cited first, so Lee is [2] in IEEE, while APA names it.
  assert.equal(formatCitation([lee.csl], 'ieee', [smith, lee.csl]), '[2]');
  assert.equal(formatCitation([lee.csl], 'apa', [smith, lee.csl]), '(Lee & Park, 2019)');
  const ieee = formatBibliography([smith, lee.csl], 'ieee');
  assert.match(ieee[0], /^\[1\] J\. Smith/);
  assert.match(ieee[1], /^\[2\] M\. Lee/);
});

test("a document's own citation style is a custom property Word and PowerPoint keep", async () => {
  const { readDocumentStyle, withDocumentStyle } = await import('../src/lib/document-style.ts');
  const bytes = await citationDocx();
  assert.equal(await readDocumentStyle(bytes), null, 'a document follows Settings until it has a style');
  const mla = await withDocumentStyle(bytes, 'mla');
  const zip = await JSZip.loadAsync(mla);
  assert.match(await zip.file('docProps/custom.xml').async('string'), /<property fmtid="\{D5CDD505-2E9C-101B-9397-08002B2CF9AE\}" pid="2" name="MemnoterCitationStyle"><vt:lpwstr>mla<\/vt:lpwstr><\/property>/);
  assert.match(await zip.file('[Content_Types].xml').async('string'), /PartName="\/docProps\/custom.xml"/);
  assert.match(await zip.file('_rels/.rels').async('string'), /relationships\/custom-properties" Target="docProps\/custom.xml"/);
  assert.equal(await readDocumentStyle(mla), 'mla');
  assert.equal(await withDocumentStyle(mla, 'mla'), mla, 'the same style leaves the package alone');
  const ieee = await withDocumentStyle(mla, 'ieee');
  assert.equal(await readDocumentStyle(ieee), 'ieee');
  assert.equal((await (await JSZip.loadAsync(ieee)).file('docProps/custom.xml').async('string')).match(/MemnoterCitationStyle/g).length, 1);
  assert.equal(await readDocumentStyle(await withDocumentStyle(ieee, null)), null, 'back to the Settings default');

  // A deck also records which references each citation names, beside its style.
  const { readDocumentReferences, withDocumentReferences } = await import('../src/lib/document-style.ts');
  const cited = await withDocumentReferences(ieee, { style: 'ieee', citations: [['r1'], ['r2', 'r&1']] });
  assert.deepEqual(await readDocumentReferences(cited), { style: 'ieee', citations: [['r1'], ['r2', 'r&1']] });
  assert.equal(await withDocumentReferences(cited, { style: 'ieee', citations: [['r1'], ['r2', 'r&1']] }), cited);
  assert.deepEqual(await readDocumentReferences(await withDocumentReferences(cited, { style: null, citations: [] })), { style: null, citations: [] });
});
