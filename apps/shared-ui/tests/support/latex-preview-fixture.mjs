import {readFile} from 'node:fs/promises';
import {crc32,deflateSync} from 'node:zlib';

function chartImage(seed) {
 const width=1600,height=1000,stride=width*3+1,pixels=Buffer.alloc(stride*height);
 for(let x=0;x<width;x++){
  const curve=Math.round(height*(.5+.3*Math.sin(x/160+seed/4)));
  for(let y=0;y<height;y++){
   const offset=y*stride+x*3+1,grid=x%100===0||y%100===0,ink=Math.abs(y-curve)<3;
   pixels[offset]=ink?95:grid?225:250;pixels[offset+1]=ink?60:grid?225:250;pixels[offset+2]=ink?150:grid?225:250;
  }
 }
 const chunk=(type,data)=>{const body=Buffer.concat([Buffer.from(type),data]),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(body));return Buffer.concat([size,body,crc]);};
 const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}

export async function previewFixture(kind) {
 const files=new Map();
 if(kind==='15'){
  files.set('chapter.tex',await readFile(new URL('../fixtures/latex/chapter.tex',import.meta.url)));
  return {source:await readFile(new URL('../fixtures/latex/main.tex',import.meta.url),'utf8'),files,pages:15,marker:'Research notes must',offset:14};
 }
 if(kind==='78')return {source:denseLatex(),files,pages:78,marker:'Observation',offset:11};
 if(kind==='1')return {source:'\\documentclass{article}\n\\begin{document}\nObservation: A short article with $E=mc^2$.\n\\end{document}\n',files,pages:1,marker:'Observation',offset:11};
 if(kind==='images30'){
  let source='\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n';
  for(let n=0;n<30;n++){files.set(`figure-${n}.png`,chartImage(n));source+=`${n?'\\clearpage\n':''}Observation ${n}: Thirty separate image resources.\\par\n\\includegraphics[width=10cm]{figure-${n}.png}\n`;}
  return {source:source+'\\end{document}\n',files,pages:30,marker:'Observation',offset:11};
 }
 if(kind==='beamer'){
  let source='\\documentclass{beamer}\n\\usetheme{Madrid}\n\\begin{document}\n';
  for(let n=0;n<20;n++)source+=`\\begin{frame}{Research model ${n+1}}\nObservation ${n}: Durable operations and offline retrieval.\n\\[R(t,S)=e^{-t/S}\\]\n\\end{frame}\n`;
  return {source:source+'\\end{document}\n',files,pages:20,marker:'Observation',offset:11};
 }
 throw new Error(`Unknown LaTeX benchmark fixture: ${kind}`);
}

export function denseLatex(){
 const lines=['\\documentclass{article}','\\usepackage[a4paper,margin=20mm]{geometry}','\\usepackage{amsmath,amssymb,graphicx,booktabs,tikz,hyperref}','\\pagestyle{plain}','\\begin{document}','\\raggedbottom'];
 const count=3000-lines.length-77-78-1;
 for(let p=0,n=0;p<78;p++){
  if(p)lines.push('\\clearpage');lines.push(`\\section*{Experiment ${p+1}}`);
  const length=Math.floor(count/78)+(p<count%78?1:0);
  for(let i=0;i<length;i++,n++)lines.push(`Observation ${n}: $p(x\\mid y)=\\frac{p(y\\mid x)p(x)}{p(y)}$ describes a durable local update.\\par`);
 }
 lines.push('\\end{document}');return lines.join('\n');
}
