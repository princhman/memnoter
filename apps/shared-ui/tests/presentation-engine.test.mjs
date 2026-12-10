import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readPptx, binaryPartOf } from '@pptx-editor.dev/core/store';
import { resolveSlide } from '@pptx-editor.dev/core/cascade';
import { layoutSlide, createFixedMeasurer } from '@pptx-editor.dev/core/layout';
import { installPresentationEngine } from '../src/lib/presentation/index.ts';

const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const c = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const rels = entries => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([id,type,target])=>`<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
async function deck(type = 'barChart') {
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
  zip.file('ppt/charts/chart1.xml',chart);
  const opened = readPptx(await zip.generateAsync({ type: 'uint8array' }));
  assert.equal(opened.ok,true);
  return { pkg: opened.pkg, chart };
}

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
