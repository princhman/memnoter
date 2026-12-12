import {build} from 'vite';
import {resolve,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
const baseline=process.env.LATEX_BASELINE_REF;
if(baseline&&!/^[0-9a-f]{7,40}$/.test(baseline))throw new Error('LATEX_BASELINE_REF must be a commit SHA');
const owners=['components/pdf-viewer.tsx','components/pdf-find.tsx','lib/pdf-state.ts','lib/latex/project.ts','lib/latex/tauri-compiler.ts','lib/latex/archive.ts','lib/latex/preview-work.ts','components/latex-editor/document.tsx','components/latex-editor/source-editor.tsx'];
await build({logLevel:'warn',plugins:[{name:'pdf-stages',enforce:'pre',transform(code,id){
  if(baseline&&owners.some(path=>id.endsWith('/src/'+path)))code=execFileSync('git',['show',`${baseline}:apps/shared-ui/${relative(process.cwd(),id)}`],{encoding:'utf8'});
  if(id.endsWith('/pdf-viewer.tsx'))code=code
    .replace('if (reuse) {','if (reuse) { window.profileReuse(page);')
    .replace('textLayer.render()','window.profileText(page, () => textLayer.render())')
    .replace('await new Promise<void>(resolve => schedulePreviewWork(resolve));','const queuedAt = performance.now(); await new Promise<void>(resolve => schedulePreviewWork(resolve)); window.profileQueue(page, performance.now() - queuedAt);');
  if(id.endsWith('/page-fingerprint.ts'))code=code.replace('  const list = await','  const started = window.profileEffect(page); const list = await').replace('  return Array.from(','  window.profileFingerprint(page, started); return Array.from(');
  if(id.endsWith('/pdf-loading.ts')){const start=code.indexOf('export function loadPdfBytes');code=code.slice(0,start)+code.slice(start).replace('return getDocument(','return window.profilePdf(getDocument(').replace('iccUrl: asset("iccs") });','iccUrl: asset("iccs") }));');}
  return {code,map:null};
}}],build:{outDir:process.env.LATEX_PRODUCTION_DIR,emptyOutDir:true,rollupOptions:{preserveEntrySignatures:'strict',input:{bench:resolve('tests/support/latex-preview-tools.ts')},output:{entryFileNames:'assets/[name].js'}}}});
