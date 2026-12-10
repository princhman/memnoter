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
