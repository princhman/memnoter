import { newLatex, projectAction } from "./support/latex-app.mjs";
import JSZip from "jszip";
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserHarness } from './support/browser.mjs';
const {createServer, webkit} = browserHarness(import.meta.url);

test('3000-line source remains responsive during real byte-backed PDF refreshes', {timeout:180000, skip: process.env.LATEX_PHITEX_BENCH === '1'}, async () => {
  const server = await createServer({server:{port:0,strictPort:false},logLevel:'error'});
  let browser;
  const reports = [];
  try {
    await server.listen(); browser = await webkit.launch();
    for (let run = 0; run < Number(process.env.LATEX_BENCH_RUNS ?? 5); run++) {
      const page = await browser.newPage({viewport:{width:1440,height:900}}), errors = [], modules = [];
      page.on('request', request => { if(request.url().includes('codemirror')||request.url().includes('/pdfjs-dist.js')) modules.push(request.url()); });
      page.on('pageerror', error => errors.push(error.message));
      await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
      // Match the document area of the original editor benchmark and demo.
      await page.getByRole('button',{name:'Toggle sidebar',exact:true}).click();
      await projectAction(page, 'New file');
      await page.getByRole('dialog').getByRole('textbox').fill('chapter.tex');
      await page.getByRole('button', {name:'Apply',exact:true}).click();
      const navigation=page.getByRole('button',{name:'Project files and Contents',exact:true});
      if(await navigation.getAttribute('aria-pressed')!=='true')await navigation.click();
      await page.getByRole('button', {name:'main.tex',exact:true}).click();
      await page.waitForSelector('.cm-content');
      await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 300);
      await page.evaluate(async url => {
        const {PagesMapper}=await import(url),mapper=PagesMapper.instance,add=mapper.addListener.bind(mapper);
        window.pdfRefreshes=0;mapper.addListener=listener=>{pdfRefreshes++;add(listener);};
      },modules.find(url=>url.includes('/pdfjs-dist.js')));
      await page.evaluate(async url => {
        const {EditorView} = await import(url);
        window.CMView=EditorView; window.latexView = EditorView.findFromDOM(document.querySelector('.cm-editor'));
      }, modules.find(url => url.includes('codemirror_view.js')));
      const opening = await page.evaluate(async () => {
        const source = Array.from({length:3000}, (_, i) => i % 100 === 0 ? `\\section{Experiment ${i / 100}}` : `The posterior probability for observation ${i} is $p(x \\mid y) = \\frac{p(y \\mid x)p(x)}{p(y)}$.`).join('\n');
        const start = performance.now();
        latexView.dispatch({changes:{from:0,to:latexView.state.doc.length,insert:source},selection:{anchor:0}});
        await new Promise(resolve => latexView.requestMeasure({ read: () => null, write: () => requestAnimationFrame(() => setTimeout(resolve,0)) }));
        const opened = performance.now()-start;
        window.frameGaps=[]; window.typing=[]; window.tracking=true; window.pdfDraws=0; let previous=performance.now();
        const frame = now => { if(!tracking) return; frameGaps.push(now-previous); previous=now; requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
        document.querySelector('.cm-content').addEventListener('keydown', () => {
          const start=performance.now(); requestAnimationFrame(()=>setTimeout(()=>typing.push(performance.now()-start),0));
        });
        const original = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function(...args) {
          const result=original.apply(this,args); if(this.canvas.closest('.pdf-page')) pdfDraws++; return result;
        };
        latexView.focus(); return opened;
      });
      await page.evaluate(async () => { const {flushAll} = await import("/src/lib/write-lifecycle.ts"); await flushAll(); });
      await page.waitForFunction(() => window.latexApp.saves > 0);
      const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
      assert.equal((await saved.file('main.tex').async('string')).split('\n').length, 3000);
      await page.getByRole('button',{name:'chapter.tex',exact:true}).click();
      await page.evaluate(() => {
        const button=[...document.querySelectorAll('.latex-navigation button')].find(button=>button.textContent==='main.tex');
        button.addEventListener('click',()=>{ window.reopenStarted=performance.now(); },{once:true,capture:true});
      });
      await page.getByRole('button',{name:'main.tex',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.cm-editor').contains(document.activeElement));
      const reopening=await page.evaluate(async ()=>{
        window.latexView=CMView.findFromDOM(document.querySelector('.cm-editor'));
        await new Promise(resolve=>latexView.requestMeasure({read:()=>null,write:()=>requestAnimationFrame(()=>setTimeout(resolve,0))}));
        const reopened=performance.now()-reopenStarted;
        window.frameGaps=[]; window.typing=[];
        document.querySelector('.cm-content').addEventListener('keydown',()=>{ const start=performance.now(); requestAnimationFrame(()=>setTimeout(()=>typing.push(performance.now()-start),0)); });
        return reopened;
      });
      await page.evaluate(() => { window.refreshesBeforeCompile = pdfRefreshes; });
      for (let i=0;i<60;i++) await page.keyboard.press('a');
      await page.waitForFunction(() => pdfRefreshes > refreshesBeforeCompile);
      // A fresh document is loading/rendering while the second burst is typed.
      await page.evaluate(() => { window.refreshesBeforeTyping=pdfRefreshes; });
      for (let i=0;i<60;i++) { await page.keyboard.press('b'); await page.waitForTimeout(8); }
      await page.waitForFunction(() => pdfRefreshes > refreshesBeforeTyping);
      const refreshesDuringTyping = await page.evaluate(() => pdfRefreshes-refreshesBeforeTyping);
      await page.waitForTimeout(300);
      const result = await page.evaluate(() => {
        tracking=false;
        const canvas=document.querySelector('.pdf-page canvas');
        const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        let ink=0; for(let i=0;i<pixels.length;i+=64) if(pixels[i]<180 && pixels[i+1]<180 && pixels[i+2]<180 && pixels[i+3]>200) ink++;
        const sorted=typing.toSorted((a,b)=>a-b);
        return {sourceWidth:document.querySelector('[aria-label="LaTeX source"]').clientWidth,previewWidth:document.querySelector('[aria-label="Compiled PDF"]').clientWidth,renderedPages:[...document.querySelectorAll('.pdf-page canvas')].filter(canvas=>canvas.width>0).length,ink,p95:sorted[Math.ceil(sorted.length*.95)-1],maxGap:Math.max(...frameGaps),samples:typing.length,lines:latexView.state.doc.lines,typed:latexView.state.doc.line(1).text.startsWith('a'.repeat(60)+'b'.repeat(60)),pdfDraws,frames:frameGaps.length};
      });
      const report={run:run+1,browser:process.env.BROWSER === 'chromium' ? 'Chromium' : 'WebKit',opening,reopening,...result,refreshesDuringTyping,errors};
      reports.push(report); console.log(JSON.stringify(report)); await page.close();
    }
    const out=process.env.LATEX_RESULT_DIR??join(tmpdir(),'memnoter-latex-typing');
    await mkdir(out,{recursive:true});
    await writeFile(join(out,'benchmark.json'),JSON.stringify({mode:'Vite development',document:'Files-created, worker-saved ZIP; explicit fixture compiler',sidebar:'collapsed to match baseline document area',timing:'keydown to first task after the animation frame (paint proxy)',reports},null,2));
    for (const result of reports) {
      assert.ok(result.ink>20,`run ${result.run}: blank PDF canvas`); assert.equal(result.errors.length,0); assert.equal(result.lines,3000); assert.equal(result.typed,true); assert.ok(result.refreshesDuringTyping>0); assert.ok(result.samples>=120);
      assert.ok(result.reopening<=200,`run ${result.run}: file reopen ${result.reopening} ms`);
      assert.ok(result.opening<=200,`run ${result.run}: opening ${result.opening} ms`);
      assert.ok(result.p95<=33,`run ${result.run}: typing p95 ${result.p95} ms`);
      assert.ok(result.maxGap<=50,`run ${result.run}: frame gap ${result.maxGap} ms`);
    }
  } finally { await browser?.close(); await server.close(); }
});

// Production frontend, native sandboxed engines and canvas paint receipts.
if (process.env.LATEX_PHITEX_BENCH === "1") await import("./latex-preview.bench.mjs");
