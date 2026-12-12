// Cached DrawingML charts, ECMA-376 Part 1 §21.2. No workbook reads or chart-part writes.
import type { ChartRenderer } from '@pptx-editor.dev/core/layout';
import { resolveColor, schemeColor, type Rgba } from '@pptx-editor.dev/core/cascade';
import type { Element } from '@pptx-editor.dev/core/store';
import { attr, cache, child, descendants, elements, formatNumber, number, textOf, value } from './chart-xml';
import { chartShapes, grid, ink } from './chart-shapes';

const supported = new Set(['barChart', 'lineChart', 'areaChart', 'pieChart', 'doughnutChart', 'scatterChart', 'bubbleChart', 'radarChart']);
const rgb = (r: number, g: number, b: number): Rgba => ({ r, g, b, a: 1 });
const fallback = [rgb(79,129,189), rgb(192,80,77), rgb(155,187,89), rgb(128,100,162), rgb(75,172,198), rgb(247,150,70)];

export const renderChart: ChartRenderer = input => {
  const { chart, frame } = input;
  const { items, rect, path, label } = chartShapes(input);
  const root = child(chart.chartSpace, 'c:chart');
  const plot = child(root, 'c:plotArea');
  const groups = elements(plot).filter(node => node.local.endsWith('Chart'));
  const width = frame.xfrm.cx, height = frame.xfrm.cy;
  const logarithmic = descendants(plot,'logBase').length > 0;
  const combination = groups.length > 1;
  if (!groups.length || combination || logarithmic || groups.some(node => !supported.has(node.local))) {
    if (frame.fallbackPicture) return [{ ...frame.fallbackPicture, xfrm: { ...frame.xfrm, x: 0, y: 0, rot: 0 } }];
    rect(0, 0, width, height, rgb(245,245,245));
    label(`${logarithmic ? 'Logarithmic ' : ''}${combination ? 'Combination ' : ''}${groups.map(node => node.local.replace(/Chart$/, '')).join(' / ') || 'Unsupported'} chart`, 0, 0, width, height);
    return items;
  }
  const colors = (node: Element | undefined, index: number) => {
    const sp = child(node, 'c:spPr');
    const fill = child(sp, 'a:solidFill') ?? child(child(sp, 'a:ln'), 'a:solidFill');
    return resolveColor(elements(fill)[0], chart.colors)
      ?? schemeColor(`accent${index % 6 + 1}`, chart.colors) ?? fallback[index % 6] ?? ink;
  };
  const title = descendants(child(root, 'c:title'), 't').map(textOf).join('')
    || cache(child(child(root, 'c:title'), 'c:tx'))[0] || '';
  const legend = child(root, 'c:legend');
  const legendPosition = value(legend, 'legendPos', 'r');
  const isRound = groups.every(node => ['pieChart', 'doughnutChart'].includes(node.local));
  const isRadar = groups.every(node => node.local === 'radarChart');
  const series = groups.flatMap(group => elements(group).filter(node => node.local === 'ser').map(node => {
    const values = cache(child(node, 'c:val') ?? child(node, 'c:yVal')).map(v => v === undefined || !Number.isFinite(Number(v)) ? undefined : Number(v));
    return { node, group, values, xs: cache(child(node, 'c:xVal')).map(Number), sizes: cache(child(node, 'c:bubbleSize')).map(Number),
      categories: cache(child(node, 'c:cat')), name: cache(child(node, 'c:tx'))[0] ?? textOf(child(child(node, 'c:tx'), 'c:v')) };
  }));
  const count = Math.max(1, ...series.map(item => item.values.length));
  const defaultSize = Number(attr(descendants(chart.chartSpace, 'defRPr')[0], 'sz')) || 1200;
  const textHeight = defaultSize * 127 * 1.5;
  const legendRight = !!legend && ['r', 'tr', 'l'].includes(legendPosition);
  const legendBottom = !!legend && !legendRight;
  const left = isRound || isRadar ? width * .06 : Math.max(width * .1, textHeight * 2.2);
  const top = title ? Math.max(height * .13, textHeight * 1.5) : height * .06;
  const pw = width - left - width * (legendRight ? .23 : .05);
  const ph = height - top - (isRound ? height * .06 : textHeight * 2) - (legendBottom ? textHeight * 1.5 : 0);
  if (title) label(title, width * .05, 0, width * .9, top, defaultSize * 1.4);
  const numericX = groups.every(group => ['scatterChart','bubbleChart'].includes(group.local));
  const axes = elements(plot).filter(node => node.local === 'valAx');
  const valueAxis = axes.find(node => ['l','r'].includes(value(node,'axPos'))) ?? axes[0];
  const xAxis = axes.find(node => ['b','t'].includes(value(node,'axPos'))) ?? axes[1];
  const catAxis = elements(plot).find(node => node.local === 'catAx');
  const format = attr(child(valueAxis, 'c:numFmt'), 'formatCode') ?? 'General';
  const percent = groups.some(group => value(group, 'grouping') === 'percentStacked');
  const stacked = groups.some(group => ['stacked', 'percentStacked'].includes(value(group, 'grouping')));
  const sums = Array.from({ length: count }, (_, i) => series.reduce((n, s) => n + Math.abs(s.values[i] ?? 0), 0));
  const positives = Array.from({ length: count }, (_, i) => series.reduce((n, s) => n + Math.max(0, s.values[i] ?? 0), 0));
  const negatives = Array.from({ length: count }, (_, i) => series.reduce((n, s) => n + Math.min(0, s.values[i] ?? 0), 0));
  const all = series.flatMap(s => s.values.filter((v): v is number => v !== undefined));
  const rawMax = percent ? 1 : Math.max(0, ...(stacked ? positives : all));
  const rawMin = percent ? (Math.min(...all) < 0 ? -1 : 0) : Math.min(0, ...(stacked ? negatives : all));
  const magnitude = Math.pow(10, Math.floor(Math.log10((rawMax - rawMin || 1) / 5)));
  const step = [1, 2, 5, 10].map(v => v * magnitude).find(v => v >= (rawMax - rawMin || 1) / 5) ?? 1;
  const scaling = child(valueAxis, 'c:scaling');
  const min = number(scaling, 'min', Math.floor(rawMin / step) * step);
  const max = number(scaling, 'max', Math.ceil((rawMax || 1) / step) * step);
  const horizontal = groups[0]?.local === 'barChart' && value(groups[0], 'barDir') === 'bar';
  const reverse = value(child(catAxis, 'c:scaling'), 'orientation') === 'maxMin';
  const fraction = (v: number) => (v - min) / (max - min || 1);
  const valuePoint = (v: number) => horizontal ? left + fraction(v) * pw : top + (1 - fraction(v)) * ph;
  const categoryPoint = (i: number) => {
    const f = (i + .5) / count;
    return horizontal ? top + (reverse ? f : 1-f) * ph : left + (reverse ? 1-f : f) * pw;
  };
  const point = (i: number, v: number) => horizontal ? { x: valuePoint(v), y: categoryPoint(i) } : { x: categoryPoint(i), y: valuePoint(v) };
  if (!isRound && !isRadar) {
    const tickStep = number(valueAxis, 'majorUnit', step);
    const ticks = Math.min(100, Math.floor((max - min) / Math.max(tickStep, Number.EPSILON)));
    for (let i = 0; i <= ticks; i++) {
      const tick = min + tickStep * i, p = valuePoint(tick);
      if (child(valueAxis, 'c:majorGridlines')) path(horizontal ? [{x:p,y:top},{x:p,y:top+ph}] : [{x:left,y:p},{x:left+pw,y:p}], grid, false, 9525);
      if (value(valueAxis, 'delete') !== '1') {
        if (horizontal) label(formatNumber(tick, percent ? '0%' : format), p-textHeight, top+ph, textHeight*2,textHeight,defaultSize);
        else label(formatNumber(tick, percent ? '0%' : format), 0,p-textHeight/2,left-textHeight*.2,textHeight,defaultSize,'r');
      }
    }
    path([{x:left,y:top+ph},{x:left+pw,y:top+ph}], grid, false,9525);
    const cats = series.find(s => s.categories.length)?.categories ?? [];
    if (!numericX && value(catAxis, 'delete') !== '1') for (let i=0;i<count;i++) {
      const p = categoryPoint(i), name = cats[i] ?? String(i+1);
      if (horizontal) label(name,0,p-textHeight/2,left-textHeight*.2,textHeight,defaultSize,'r');
      else label(name,p-pw/count/2,top+ph,pw/count,textHeight,defaultSize);
    }
  }
  const axisTitle = (axis: Element | undefined) => descendants(child(axis,'c:title'),'t').map(textOf).join('');
  const yTitle = axisTitle(valueAxis), xTitle = axisTitle(numericX ? xAxis : catAxis);
  if (xTitle) label(xTitle,left,top+ph+textHeight,pw,textHeight,defaultSize);
  if (yTitle) label(yTitle,0,top-textHeight,left,textHeight,defaultSize);
  const xs = series.flatMap(s => s.xs).filter(Number.isFinite);
  const xmin = number(child(xAxis,'c:scaling'),'min',Math.min(0,...xs));
  const xmax = number(child(xAxis,'c:scaling'),'max',Math.max(1,...xs));
  if (numericX) for (let i=0;i<=5;i++) {
    const x=left+pw*i/5;
    label(formatNumber(xmin+(xmax-xmin)*i/5,attr(child(xAxis,'c:numFmt'),'formatCode')),x-textHeight,top+ph,textHeight*2,textHeight,defaultSize);
  }
  if (isRadar) {
    const center={x:left+pw/2,y:top+ph/2},radius=Math.min(pw,ph)*.45;
    const at=(i:number,r:number)=>({x:center.x+Math.cos(i/count*Math.PI*2-Math.PI/2)*r,y:center.y+Math.sin(i/count*Math.PI*2-Math.PI/2)*r});
    for(let ring=1;ring<=5;ring++) {const points=Array.from({length:count+1},(_,i)=>at(i%count,radius*ring/5));path(points,grid,false,9525);}
    for(let i=0;i<count;i++){const end=at(i,radius);path([center,end],grid,false,9525);const p=at(i,radius+textHeight*.7);label(series[0]?.categories[i]??String(i+1),p.x-textHeight*1.5,p.y-textHeight/2,textHeight*3,textHeight,defaultSize);}
  }
  const positive: number[] = Array(count).fill(0), negative: number[] = Array(count).fill(0);
  const dataLabels: (()=>void)[] = [];
  series.forEach((s, si) => {
    const color = colors(s.node, si), kind = s.group.local;
    const mode = value(s.group, 'grouping');
    const isStacked = ['stacked', 'percentStacked'].includes(mode);
    const labels = child(s.node, 'c:dLbls') ?? child(s.group, 'c:dLbls');
    const showLabels = value(labels, 'showVal') === '1' || value(labels,'showPercent') === '1' || value(labels,'showCatName') === '1';
    const numberCode = attr(child(labels, 'c:numFmt'), 'formatCode') ?? (textOf(descendants(s.node, 'formatCode')[0]) || format);
    const pts: {x:number;y:number}[] = [], bases: {x:number;y:number}[] = [];
    const categorySeries = series.filter(other => other.group === s.group);
    const groupIndex = categorySeries.indexOf(s);
    const total = s.values.reduce<number>((n,v) => n+Math.abs(v ?? 0),0);
    let angle = number(s.group,'firstSliceAng',0) * Math.PI / 180 - Math.PI / 2;
    s.values.forEach((raw, i) => {
      if (raw === undefined) return;
      const val = mode === 'percentStacked' ? raw / (sums[i] || 1) : raw;
      const accum = val >= 0 ? positive : negative;
      const start: number = isStacked ? accum[i] : 0;
      const end = start + val;
      if (isStacked) accum[i] = end;
      let p = point(i,end);
      const pointStyle = elements(s.node).find(node => node.local === 'dPt' && number(node,'idx',-1) === i);
      const pointColor = pointStyle ? colors(pointStyle,i) : color;
      if (kind === 'barChart') {
        const band = (horizontal ? ph : pw) / count;
        const barWidth = band / (1 + number(s.group,'gapWidth',150)/100) / (isStacked ? 1 : categorySeries.length);
        const offset = isStacked ? 0 : (groupIndex-(categorySeries.length-1)/2)*barWidth;
        const a = valuePoint(start), b = valuePoint(end), c = categoryPoint(i)+offset;
        if (horizontal) rect(Math.min(a,b),c-barWidth/2,Math.max(1,Math.abs(b-a)),barWidth,pointColor);
        else rect(c-barWidth/2,Math.min(a,b),barWidth,Math.max(1,Math.abs(b-a)),pointColor);
      } else if (['pieChart','doughnutChart'].includes(kind)) {
        const cx=left+pw/2, cy=top+ph/2, radius=Math.min(pw,ph)*.45;
        const sweep=Math.abs(raw)/(total||1)*Math.PI*2, finish=angle+sweep;
        const inner=kind==='doughnutChart'?radius*number(s.group,'holeSize',50)/100:0;
        const steps=Math.max(2,Math.ceil(sweep*32));
        const ring = Array.from({length:steps+1},(_,k)=>({x:cx+Math.cos(angle+sweep*k/steps)*radius,y:cy+Math.sin(angle+sweep*k/steps)*radius}));
        const inside=inner ? Array.from({length:steps+1},(_,k)=>({x:cx+Math.cos(finish-sweep*k/steps)*inner,y:cy+Math.sin(finish-sweep*k/steps)*inner})) : [{x:cx,y:cy}];
        path([...ring,...inside],colors(pointStyle ?? s.node,i),true);
        p={x:cx+Math.cos(angle+sweep/2)*radius*.72,y:cy+Math.sin(angle+sweep/2)*radius*.72};
        angle=finish;
      } else if (kind === 'scatterChart' || kind === 'bubbleChart') {
        p={x:left+((s.xs[i] ?? i+1)-xmin)/(xmax-xmin||1)*pw,y:valuePoint(raw)};
        const size=kind==='bubbleChart'?Math.sqrt(Math.abs(s.sizes[i] ?? 1)/Math.max(1,...s.sizes.filter(Number.isFinite)))*Math.min(pw,ph)*.13:45000;
        rect(p.x-size/2,p.y-size/2,size,size,pointColor,true);
        pts.push(p);
      } else if (kind==='radarChart') {
        const a=i/count*Math.PI*2-Math.PI/2, r=Math.min(pw,ph)*.45*fraction(raw);
        p={x:left+pw/2+Math.cos(a)*r,y:top+ph/2+Math.sin(a)*r};pts.push(p);
      } else { pts.push(p);bases.push(point(i,start)); }
      if (showLabels) {
        const text = value(labels,'showPercent')==='1'?formatNumber(Math.abs(raw)/(total||1),'0%'):
          value(labels,'showCatName')==='1'?(s.categories[i]??''):formatNumber(raw,numberCode);
        const position=p;
        dataLabels.push(()=>label(text,position.x-textHeight*1.5,position.y-textHeight,textHeight*3,textHeight,defaultSize));
      }
    });
    if (kind==='areaChart') path([...pts,...bases.reverse()],color,true);
    else if (kind==='radarChart' && pts[0]) path([...pts,pts[0]],color,value(s.group,'radarStyle')==='filled');
    else if (kind==='lineChart' || (kind==='scatterChart' && !['marker','none'].includes(value(s.group,'scatterStyle','marker')))) path(pts,color);
    if (kind==='lineChart' && value(child(s.node,'c:marker'),'symbol','none')!=='none') for (const p of pts) rect(p.x-24000,p.y-24000,48000,48000,color,true);
  });
  for (const drawLabel of dataLabels) drawLabel();
  if (legend) {
    const entries = isRound ? (series[0]?.categories ?? []).map((name,i)=>({name:name??String(i+1),color:colors(series[0]?.node,i)})) : series.map((s,i)=>({name:s.name||`Series ${i+1}`,color:colors(s.node,i)}));
    entries.forEach((entry,i)=>{
      const x=legendRight?left+pw+width*.025:left+i*pw/Math.max(1,entries.length);
      const y=legendRight?top+i*textHeight*1.3:height-textHeight*1.4;
      rect(x,y+textHeight*.3,textHeight*.45,textHeight*.45,entry.color);
      label(entry.name,x+textHeight*.65,y,legendRight?width*.18:pw/entries.length-textHeight*.65,textHeight,defaultSize,'l');
    });
  }
  return items;
};
