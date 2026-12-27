import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { readPptx, binaryPartOf, PPTX_ZIP_LIMITS } from '@pptx-editor.dev/core/store';
import { resolveSlide } from '@pptx-editor.dev/core/cascade';
import { layoutSlide, createFixedMeasurer } from '@pptx-editor.dev/core/layout';
import { installPresentationEngine } from '../src/lib/presentation/index.ts';
import { readPresentationZip } from '../src/lib/presentation/open-worker.ts';
import { backgroundPresentationSave } from '../src/lib/presentation/background-save.ts';

const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const c = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const rels = entries => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([id,type,target])=>`<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
async function deck(type = 'barChart', fallbackPicture = false, themeBackground = false) {
  const zip = new JSZip();
  const chart = `<c:chartSpace xmlns:c="${c}" xmlns:a="${a}"><c:chart><c:plotArea><c:${type}><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>Revenue</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>24</c:v></c:pt></c:numLit></c:val></c:ser></c:${type}><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend/></c:chart></c:chartSpace>`;
  zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>`);
  zip.file('_rels/.rels',rels([['rId1','officeDocument','ppt/presentation.xml']]));
  zip.file('ppt/presentation.xml',`<p:presentation xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr i="1"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels',rels([['rId1','slide','slides/slide1.xml']]));
  zip.file('ppt/slides/_rels/slide1.xml.rels',rels([['chart','chart','../charts/chart1.xml'],['layout','slideLayout','../slideLayouts/slideLayout1.xml']]));
  zip.file('ppt/slideLayouts/slideLayout1.xml',`<p:sldLayout xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree/></p:cSld></p:sldLayout>`);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels',rels([['master','slideMaster','../slideMasters/slideMaster1.xml']]));
  zip.file('ppt/slideMasters/slideMaster1.xml',`<p:sldMaster xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree/></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`);
  zip.file('ppt/slides/slide1.xml',`<p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}" xmlns:c="${c}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Upright title</a:t></a:r><a:r><a:rPr i="1"/><a:t>Italic run</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="1000000"/><a:ext cx="8000000" cy="5000000"/></p:xfrm><a:graphic><a:graphicData uri="${c}"><c:chart r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`);
  if (fallbackPicture) {
    let slide = await zip.file('ppt/slides/slide1.xml').async('string');
    slide = slide.replace('<p:graphicFrame>', `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="p"><p:graphicFrame>`).replace('</p:graphicFrame>', `</p:graphicFrame></mc:Choice><mc:Fallback><p:pic><p:nvPicPr><p:cNvPr id="4" name="Cached chart"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="picture"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="1000000"/><a:ext cx="8000000" cy="5000000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic></mc:Fallback></mc:AlternateContent>`);
    zip.file('ppt/slides/slide1.xml', slide);
    zip.file('ppt/slides/_rels/slide1.xml.rels',rels([['chart','chart','../charts/chart1.xml'],['picture','image','../media/chart.png']]));
    zip.file('ppt/media/chart.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  }
  if (themeBackground) {
    let master = await zip.file('ppt/slideMasters/slideMaster1.xml').async('string');
    zip.file('ppt/slideMasters/slideMaster1.xml', master.replace('<p:cSld>', '<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'));
    zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['theme','theme','../theme/theme1.xml']]));
    zip.file('ppt/theme/theme1.xml', `<a:theme xmlns:a="${a}" xmlns:r="${r}"><a:themeElements><a:fmtScheme name="Test"><a:bgFillStyleLst><a:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`);
    zip.file('ppt/theme/_rels/theme1.xml.rels', rels([['image','image','../media/theme.png']]));
    zip.file('ppt/media/theme.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  }
  zip.file('ppt/charts/chart1.xml',chart);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const opened = readPptx(bytes);
  assert.equal(opened.ok,true);
  return { pkg: opened.pkg, chart, bytes };
}

test('the bundled WebKit origin opens and saves presentations without a module worker', async t => {
  let workers = 0;
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperties(globalThis, {
    Worker: { configurable: true, value: class { constructor() { workers++; } } },
    location: { configurable: true, value: new URL('memnoter-app://bundle/host.html') },
  });
  t.after(() => {
    for (const name of ['Worker', 'location']) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else delete globalThis[name];
    }
  });
  const source = new Uint8Array(await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url)));
  const opened = await readPresentationZip(source, PPTX_ZIP_LIMITS);
  assert.equal(opened.ok, true);
  const saver = backgroundPresentationSave({
    prepareSave: () => assert.fail('Worker serialization should be bypassed'),
    save: () => source,
  });
  assert.deepEqual(new Uint8Array(await saver.save()), source);
  assert.equal(workers, 0);
});

test('master text style replaces presentation defaults; explicit run italics survive',async()=>{
  const {pkg}=await deck();
  const title=resolveSlide(pkg,0).elements.find(e=>e.kind==='shape'&&e.text);
  assert.deepEqual(title.text.paragraphs[0].runs.map(run=>run.props.italic),[false,true]);
});

test('chart caches become layout geometry and labels without changing chart bytes',async()=>{
  installPresentationEngine();
  for(const type of ['barChart','lineChart','areaChart','pieChart','doughnutChart','scatterChart','bubbleChart','radarChart','surfaceChart']) {
    const {pkg,chart}=await deck(type);
    const layout=layoutSlide(resolveSlide(pkg,0),createFixedMeasurer());
    const frame=layout.items.find(item=>item.kind==='frame');
    assert.ok(frame.chart?.length>0,`${type} must render`);
    assert.ok(!layout.diagnostics.some(d=>d.includes('placeholder: chart')));
    const labels=frame.chart.flatMap(item=>item.kind==='shape'?item.text?.lines.flatMap(line=>line.runs.map(run=>run.text))??[]:[]).join(' ');
    assert.match(labels,type==='surfaceChart'?/surface chart/:['pieChart','doughnutChart'].includes(type)?/Q1.*Q2/:/Revenue/);
    assert.equal(new TextDecoder().decode(binaryPartOf(pkg,'/ppt/charts/chart1.xml')),chart);
  }
});


test('unsupported chart displays its cached picture; supported chart still renders its data',async()=>{
  installPresentationEngine();
  for (const type of ['surfaceChart','barChart']) {
    const {pkg}=await deck(type,true);
    const layout=layoutSlide(resolveSlide(pkg,0),createFixedMeasurer());
    const frame=layout.items.find(item=>item.kind==='frame');
    assert.equal(frame.chart[0].kind,type==='surfaceChart'?'picture':'shape');
  }
});


test('theme background pictures resolve their image relationship against the theme part',async()=>{
  const {pkg}=await deck('barChart',false,true);
  const slide=resolveSlide(pkg,0);
  assert.equal(slide.background.type,'picture');
  assert.equal(slide.backgroundPart,'/ppt/theme/theme1.xml');
});

test('TIFF decoding loads on demand and repaints the open slide with original pixels', { timeout: 60_000 }, async () => {
  const { createServer } = await import('vite');
  const { webkit } = await import('playwright');
  const { bytes } = await deck();
  const zip = await JSZip.loadAsync(bytes);
  const slide = await zip.file('ppt/slides/slide1.xml').async('string');
  zip.file('ppt/slides/slide1.xml', slide.replace('</p:spTree>', '<p:pic><p:nvPicPr><p:cNvPr id="4" name="TIFF"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="photo"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic></p:spTree>'));
  zip.file('ppt/slides/_rels/slide1.xml.rels', rels([['chart','chart','../charts/chart1.xml'], ['photo','image','../media/photo.tiff']]));
  zip.file('ppt/media/photo.tiff', Buffer.from('SUkqAAgAAAAKAAABBAABAAAAAgAAAAEBBAABAAAAAgAAAAIBAwADAAAAhgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAABEBBAABAAAAjAAAABUBAwABAAAAAwAAABYBBAABAAAAAgAAABcBBAABAAAADAAAABwBAwABAAAAAQAAAAAAAAAIAAgACADcHijcHijcHijcHig=', 'base64'));
  const base64 = await zip.generateAsync({ type: 'base64' });
  const root = new URL('..', import.meta.url).pathname;
  const entry = `import {createPptxEditor} from '@pptx-editor.dev/core'; import '@pptx-editor.dev/core/styles/editor.css'; import {installPresentationEngine} from '/src/lib/presentation/index.ts'; window.editor=createPptxEditor({...installPresentationEngine(),zoom:'fit'}); window.editor.attach(document.getElementById('root'));`;
  const server = await createServer({ root, configFile: false, logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: ['utif'], exclude: ['@pptx-editor.dev/core'] },
    plugins: [{ name: 'presentation-fixture',
      resolveId(id) { if (id === '/presentation-fixture.ts') return id; },
      load(id) { if (id === '/presentation-fixture.ts') return entry; },
      configureServer(server) {
        server.middlewares.use((req,res,next)=>{
          if (req.url !== '/presentation-fixture') return next();
          res.setHeader('Content-Type','text/html');
          res.end('<html><body style="margin:0"><div id="root" style="width:800px;height:600px"></div><script type="module" src="/presentation-fixture.ts"></script></body></html>');
        });
      },
    }], server: { port: 0, strictPort: false },
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch(process.env.WEBKIT_EXECUTABLE_PATH ? { executablePath: process.env.WEBKIT_EXECUTABLE_PATH } : {});
    const page = await browser.newPage();
    const requests = [];
    page.on('request',request=>requests.push(request.url()));
    await page.goto(`${server.resolvedUrls.local[0]}presentation-fixture`);
    await page.waitForFunction(()=>window.editor);
    assert.ok(!requests.some(url=>url.includes('/tiff.ts')));
    await page.evaluate(async base64=>window.editor.load(Uint8Array.from(atob(base64),c=>c.charCodeAt(0))),base64);
    await page.waitForFunction(()=>document.querySelector('.pptx-surface__stage image'));
    const pixel = await page.evaluate(async()=>{
      const image=new Image();image.src=document.querySelector('.pptx-surface__stage image').getAttribute('href');await image.decode();
      const canvas=document.createElement('canvas');canvas.width=canvas.height=2;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return [...ctx.getImageData(0,0,1,1).data];
    });
    assert.deepEqual(pixel,[220,30,40,255]);
    assert.ok(requests.some(url=>url.includes('/tiff.ts')));
    const saved = await page.evaluate(()=>Array.from(window.editor.save()));
    const reopened = await JSZip.loadAsync(Uint8Array.from(saved));
    assert.equal(await reopened.file('ppt/media/photo.tiff').async('base64'), await zip.file('ppt/media/photo.tiff').async('base64'));
  } finally { await browser?.close(); await server.close(); }
});
