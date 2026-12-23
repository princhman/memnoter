const plainPage = index => `BT /F1 16 Tf 40 340 Td (Page ${index + 1} first line) Tj 0 -30 Td (Second line <plain>.) Tj ET\n`;

// Lines alternate between the columns in the file, as many producers write them.
const columns = [
  ['The left column opens with a', 'sentence that wraps and hy-', 'phenates before it ends here.', 'It then goes on for one more', 'line and closes the paragraph.'],
  ['The right column is separate', 'and must never be picked up', 'by a drag that stays inside', 'the left one, even though its', 'lines sit at the same height.'],
];
export const twoColumnPdfBytes = () => textPdfBytes(1, () => columns[0].map((_, row) => columns.map((lines, column) =>
  `BT /F1 10 Tf ${column ? 220 : 40} ${340 - row * 13} Td (${lines[row]}) Tj ET\n`).join('')).join(''));

// Larger inline maths on tight lines, with lone letters, as papers set it.
export const inlineMathPdfBytes = () => textPdfBytes(1, () => `BT /F1 10 Tf 40 340 Td (A candidate vertical gutter between) Tj
0 -11 Td /F1 16 Tf ([) Tj /F1 12 Tf (m) Tj /F1 16 Tf (]) Tj /F1 10 Tf ( splits a region whenever its) Tj
0 -11 Td (width exceeds ) Tj /F1 16 Tf (max) Tj /F1 10 Tf ( and both parts are wide.) Tj ET\n`);

// TeX fonts by name, every glyph half as wide as it is tall except the root sign. CMSY's 0x27 has no Unicode name, as in older papers.
const texFont = (name, names = '', ascent = 750, descent = -250) => `/${name} << /Type /Font /Subtype /Type1 /BaseFont /ABCDEF+${name} /FirstChar 0 /LastChar 255 /Widths [500 ${name === 'CMSY10' ? 833 : 500} ${'500 '.repeat(254)}] /Encoding << /Type /Encoding /Differences [0 ${names}] >>
  /FontDescriptor << /Type /FontDescriptor /FontName /ABCDEF+${name} /Flags 4 /ItalicAngle 0 /StemV 70 /CapHeight 700 /FontBBox [-30 ${descent} 1100 ${ascent}] /Ascent ${ascent} /Descent ${descent} >> >>`;
const texFonts = [
  texFont('CMR10'), texFont('CMMI10', '/theta /alpha'), texFont('CMMI7'), texFont('CMR7'), texFont('CMSY10', '/minus /radical 39 /similarequal', 750, -960), texFont('CMEX10', '/summationdisplay', 40, -600),
].join(' ');
const glyphs = (font, size, x, y, text) => `/${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm <${Buffer.from(text, 'latin1').toString('hex')}> Tj\n`;
/** A page of positioned glyphs and drawn bars: [font, size, x, y, text] or [x1, x2, y]. */
export const mathPdfBytes = marks => textPdfBytes(1, () => `BT\n${marks.filter(mark => mark.length === 5).map(mark => glyphs(...mark)).join('')}ET\n` +
  marks.filter(mark => mark.length === 3).map(([x1, x2, y]) => `0.4 w ${x1} ${y} m ${x2} ${y} l S\n`).join(''), texFonts);

export const formulaPage = [
  ['F1', 10, 40, 340, 'We divide every score in the table by the root of'],
  ['CMMI10', 10, 270, 340, 'd'], ['CMMI7', 7, 275, 338.5, 'k'], ['F1', 10, 281, 340, 'as follows:'],
  ['CMMI10', 10, 120, 300, 's'], ['CMR10', 10, 129, 300, '='],
  ['CMMI10', 10, 146, 307, 'QK'], ['CMMI7', 7, 156.5, 310.6, 'T'], [140, 162, 302.5],
  ['CMSY10', 10, 141, 299, '\x01'], [149.3, 158.3, 299], ['CMMI10', 10, 149.3, 291, 'd'], ['CMMI7', 7, 154.3, 289.5, 'k'],
  ['F1', 10, 40, 260, 'The rest of this paragraph is set in ordinary words again.'],
];

export function textPdfBytes(pageCount = 3, content = plainPage, fonts = '') {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${3 + index * 2} 0 R`).join(" ")}] /Count ${pageCount} >>`];
  for (let index = 0; index < pageCount; index++) {
    const stream = content(index);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 ${3 + pageCount * 2} 0 R ${fonts} >> >> /Contents ${4 + index * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
