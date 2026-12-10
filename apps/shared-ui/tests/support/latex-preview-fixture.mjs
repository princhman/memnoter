import {readFile} from 'node:fs/promises';

export async function previewFixture(kind) {
 const files=new Map();
 if(kind==='15'){
  files.set('chapter.tex',await readFile(new URL('../fixtures/latex/chapter.tex',import.meta.url)));
  return {source:await readFile(new URL('../fixtures/latex/main.tex',import.meta.url),'utf8'),files,pages:15,marker:'Research notes must',offset:14};
 }
 if(kind==='78')return {source:denseLatex(),files,pages:78,marker:'Observation',offset:11};
 if(kind==='1')return {source:'\\documentclass{article}\n\\begin{document}\nObservation: A short article with $E=mc^2$.\n\\end{document}\n',files,pages:1,marker:'Observation',offset:11};
 if(kind==='images30'){
  const image=await readFile(new URL('../../../../crates/memnoter-latex/tests/fixtures/figure.png',import.meta.url));
  let source='\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n';
  for(let n=0;n<30;n++){files.set(`figure-${n}.png`,image);source+=`${n?'\\clearpage\n':''}Observation ${n}: Thirty separate image resources.\\par\n\\includegraphics[width=10cm]{figure-${n}.png}\n`;}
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
