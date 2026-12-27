import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import blankDocument from "@/assets/blank.docx?url&inline";
import blankPresentation from "@/assets/blank.pptx?url";
import { fromBase64 } from "@/lib/base64";

export const pdfName = "Cell biology handout.pdf";
export const pdfQuote = "The cell membrane controls what enters and leaves.";
export const pastPaperName = "Cell biology past paper.pdf";
export const pastPaperQuestion = "1. What is the role of the nucleus?";
export const wordName = "Microscope lab notes.docx";
export const presentationName = "Inside a cell.pptx";

export function handout() {
  return singlePagePdf([
    "BT /F1 26 Tf 48 530 Td (Cell biology handout) Tj",
    "/F1 14 Tf 0 -42 Td",
    `(${pdfQuote}) Tj`,
    "0 -26 Td (The nucleus stores most of the cell's DNA.) Tj",
    "0 -26 Td (Mitochondria release energy from nutrients.) Tj ET",
  ]);
}

export function pastPaper() {
  return singlePagePdf([
    "BT /F1 24 Tf 48 530 Td (Cell biology past paper) Tj",
    "/F1 16 Tf 0 -62 Td",
    `(${pastPaperQuestion}) Tj`,
    "0 -90 Td (2. What do mitochondria do?) Tj ET",
  ]);
}

function singlePagePdf(lines: string[]) {
  // ASCII keeps the PDF's stream lengths and cross-reference offsets in bytes.
  const stream = lines.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 600] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return strToU8(pdf + `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

export function labNotes() {
  const files = unzipSync(fromBase64(blankDocument.slice(blankDocument.indexOf(",") + 1)));
  const path = "word/document.xml";
  const paragraphs = [
    '<w:p><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Microscope lab notes</w:t></w:r></w:p>',
    "<w:p><w:r><w:t>Start with the lowest-power objective. Bring the edge of the onion tissue into focus.</w:t></w:r></w:p>",
    "<w:p><w:r><w:t>Observation: the cells line up in rows, with a clear wall around each one.</w:t></w:r></w:p>",
  ];
  files[path] = strToU8(strFromU8(files[path]).replace(/<w:p\b.*?<\/w:p>/, paragraphs.join("")));
  return zipSync(files);
}

export async function cellSlides() {
  const response = await fetch(blankPresentation);
  if (!response.ok) throw new Error("Could not load the presentation template.");
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const edit = (path: string, replace: (xml: string) => string) => {
    files[path] = strToU8(replace(strFromU8(files[path])));
  };
  const template = strFromU8(files["ppt/slides/slide1.xml"]);
  const layout = files["ppt/slides/_rels/slide1.xml.rels"];

  [
    ["Inside a cell", "A short tour of the parts that keep cells alive"],
    ["The nucleus", "Stores DNA and helps direct cell activity"],
    ["Mitochondria", "Release energy the cell can use"],
  ].forEach(([title, subtitle], index) => {
    const page = index + 1;
    const words = [title, subtitle];
    files[`ppt/slides/slide${page}.xml`] = strToU8(template.replace(/<a:p\/>/g, () => `<a:p><a:r><a:t>${words.shift()}</a:t></a:r></a:p>`));
    if (page === 1) return;

    const relationship = `rId${page + 6}`;
    files[`ppt/slides/_rels/slide${page}.xml.rels`] = layout;
    edit("ppt/presentation.xml", xml => xml.replace("</p:sldIdLst>", `<p:sldId id="${255 + page}" r:id="${relationship}"/></p:sldIdLst>`));
    edit("ppt/_rels/presentation.xml.rels", xml => xml.replace("</Relationships>", `<Relationship Id="${relationship}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${page}.xml"/></Relationships>`));
    edit("[Content_Types].xml", xml => xml.replace("</Types>", `<Override PartName="/ppt/slides/slide${page}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`));
  });
  return zipSync(files);
}
