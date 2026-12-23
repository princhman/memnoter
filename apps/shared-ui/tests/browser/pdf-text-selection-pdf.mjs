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

export function textPdfBytes(pageCount = 3, content = plainPage) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${3 + index * 2} 0 R`).join(" ")}] /Count ${pageCount} >>`];
  for (let index = 0; index < pageCount; index++) {
    const stream = content(index);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 ${3 + pageCount * 2} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
