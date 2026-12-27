import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { memoryProject, LatexSession } from '../src/lib/latex/project.ts';
import { packProject, unpackProject } from '../src/lib/latex/archive.ts';
import { outline } from '../src/lib/latex/source.ts';
import { latexCompletions } from '../src/components/latex-editor/language.ts';
test('completion resolves project references, bibliography, environments, files and symbols', () => {
  const project = memoryProject([['main.tex', '\\label{eq:energy}'], ['chapter.tex', '\\label{sec:method}'], ['sources.bib', '@article{smith2026, title={Study}}'], ['figure.pdf', new Uint8Array()]]);
  const options = source => { const state = EditorState.create({doc:source}); return latexCompletions(project)(new CompletionContext(state, source.length, true)).options.map(option => option.label); };
  assert.deepEqual(options('\\ref{'), ['eq:energy', 'sec:method']);
  assert.deepEqual(options('\\cite{'), ['smith2026']);
  assert.ok(options('\\begin{').includes('equation'));
  assert.ok(options('\\includegraphics{').includes('figure.pdf'));
  assert.ok(options('\\alp').includes('alpha'));
});
test('outline ignores comments and locates numbered and starred sections', () => {
  const source = '% \\section{Hidden}\n\\section{Model}\nText\n\\subsection*{Bounds} % note';
  assert.deepEqual(outline(source), [{title:'Model',level:2,line:2,from:19}, {title:'Bounds',level:3,line:4,from:40}]);
});
const turn = () => new Promise(resolve => setTimeout(resolve, 5));
test('newest snapshot wins despite ignored cancellation; errors retain last good PDF', async () => {
  const jobs = [], states = [], project = memoryProject([['main.tex','First']]);
  const session = new LatexSession(project, {compile(snapshot, signal) { return new Promise(resolve => jobs.push({snapshot,signal,resolve})); }}, state => states.push(state));
  try {
    session.schedule(0); await turn(); project.write('main.tex','Second'); session.schedule(0); await turn();
    assert.equal(jobs[0].signal.aborted,true); assert.equal(jobs[0].snapshot.read('main.tex'),'First');
    jobs[1].resolve({pdf:new Uint8Array([2]),diagnostics:[],ms:1}); await turn();
    jobs[0].resolve({pdf:new Uint8Array([1]),diagnostics:[],ms:1}); await turn();
    assert.deepEqual([...session.state.result.pdf],[2]);
    session.schedule(0); await turn(); jobs[2].resolve({diagnostics:[{severity:'error',file:'main.tex',line:2,message:'Missing brace'}],ms:1}); await turn();
    assert.deepEqual([...session.state.result.pdf],[2]); assert.equal(session.state.compiling,false); assert.equal(session.state.result.diagnostics[0].message,'Missing brace'); assert.ok(states.some(state => state.compiling));
  } finally { session.dispose(); }
});

test('LaTeX support files remain editable after a cold archive round trip', async () => {
  const project = memoryProject([['main.tex', 'Main']]);
  for (const name of ['references.bst', 'layout.def', 'local.cfg']) project.write(name, 'Editable source');
  const loaded = await unpackProject(await packProject(project));
  for (const name of ['references.bst', 'layout.def', 'local.cfg']) {
    assert.equal(loaded.isText(name), true);
    assert.equal(loaded.read(name), 'Editable source');
  }
});

test('writes cannot silently detach a live editor', () => {
  const project = memoryProject([['main.tex','Before']]);
  let text = 'Live edit';
  const release = project.trackText('main.tex', () => text);
  try {
    assert.throws(() => project.write('main.tex', 'Replacement'), /live source/);
    text = 'Later typing';
    assert.equal(project.read('main.tex'), 'Later typing');
  } finally {release?.();}
});

test('saving refuses a missing source reader while its editor is mounted', async () => {
  const project = memoryProject([['main.tex','Before'],['chapter.tex','Chapter']]);
  const release = project.trackText('main.tex', () => 'Live edit');
  try {
    project.remove('main.tex');project.mainFile = 'chapter.tex';
    await assert.rejects(packProject(project, {draft:true}), /source reader/);
  } finally {release?.();}
  assert.ok((await packProject(project)).byteLength > 0);
});

test('compile debounce follows engine cost and continuous typing still makes progress', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const jobs = [], project = memoryProject([['main.tex','Before']]);
  const session = new LatexSession(project, {compile(snapshot, signal) {return new Promise(resolve => jobs.push({source:snapshot.read('main.tex'),signal,resolve}));}}, () => {});
  const settle = async () => {for(let i=0;i<5;i++)await Promise.resolve();};
  try {
    session.schedule(0);t.mock.timers.tick(0);await settle();
    for(let i=0;i<20;i++){project.write('main.tex',`Edit ${i}`);session.schedule();t.mock.timers.tick(100);await settle();}
    assert.equal(jobs.length,1);assert.equal(jobs[0].signal.aborted,false);
    jobs[0].resolve({pdf:new Uint8Array([1]),diagnostics:[],ms:400});await settle();
    assert.deepEqual([...session.state.result.pdf],[1]);assert.equal(jobs.length,2);assert.equal(jobs[1].source,'Edit 19');
    jobs[1].resolve({diagnostics:[],ms:400});await settle();
    project.write('main.tex','Fast');session.schedule();t.mock.timers.tick(24);await settle();assert.equal(jobs.length,2);
    t.mock.timers.tick(1);await settle();assert.equal(jobs[2].source,'Fast');
    jobs[2].resolve({diagnostics:[],ms:8000});await settle();
    project.write('main.tex','Slow');session.schedule();t.mock.timers.tick(149);await settle();assert.equal(jobs.length,3);
    t.mock.timers.tick(1);await settle();assert.equal(jobs[3].source,'Slow');
  } finally {session.dispose();}
});

test('instant previews keep progressing during typing and newer edits preempt settlement', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const jobs=[], project=memoryProject([['main.tex','Before']]);
  const compiler={instantPreview:true,compile(snapshot,signal,instantReady){return new Promise(resolve=>jobs.push({source:snapshot.read('main.tex'),signal,instantReady,resolve}));}};
  const session=new LatexSession(project,compiler,()=>{});
  const settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
  try {
    session.schedule(0);t.mock.timers.tick(0);await settle();
    for(let i=0;i<20;i++){project.write('main.tex',`Edit ${i}`);session.schedule();t.mock.timers.tick(8);await settle();}
    assert.equal(jobs.length,1,'continuous typing must let the resident finish a preview');
    assert.equal(jobs[0].signal.aborted,false);
    jobs[0].instantReady({pdf:new Uint8Array([10]),diagnostics:[],ms:5,instant:true});await settle();
    assert.equal(jobs.length,2,'the latest source starts as soon as the preview arrives, before pdfTeX settles');
    assert.equal(jobs[1].source,'Edit 19');assert.equal(jobs[0].signal.aborted,true);
    assert.deepEqual([...session.state.result.pdf],[10],'starting settlement work must retain the freshly delivered preview');
    jobs[1].instantReady({pdf:new Uint8Array([20]),diagnostics:[],ms:5,instant:true});jobs[1].resolve({pdf:new Uint8Array([2]),diagnostics:[],ms:20});await settle();
    jobs[0].resolve({pdf:new Uint8Array([1]),diagnostics:[],ms:400});await settle();
    assert.deepEqual([...session.state.result.pdf],[2],'stale settlement never replaces newer output');
  } finally {session.dispose();}
});

test('an exact document error restores the last settled page after a speculative candidate', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const jobs=[],project=memoryProject([['main.tex','Good source']]);
  const compiler={instantPreview:true,compile(snapshot,signal,preview){return new Promise(resolve=>jobs.push({signal,preview,resolve}));}};
  const session=new LatexSession(project,compiler,()=>{}),settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
  try {
    session.schedule(0);t.mock.timers.tick(0);await settle();jobs[0].resolve({pdf:new Uint8Array([5]),diagnostics:[],ms:10});await settle();
    assert.deepEqual([...session.state.downloadablePdf], [5]);
    project.write('main.tex','Half typed source');session.schedule(0);
    assert.equal(session.state.downloadablePdf, undefined, 'invalidate even before the debounce timer fires');
    t.mock.timers.tick(0);await settle();
    jobs[1].preview({pdf:new Uint8Array([9]),diagnostics:[],ms:2,instant:true});
    jobs[1].resolve({diagnostics:[{severity:'error',file:'main.tex',line:1,message:'Missing closing brace'}],ms:20});await settle();
    assert.deepEqual([...session.state.result.pdf],[5],'a pdfTeX error cannot leave an unconfirmed candidate on screen');
    assert.equal(session.state.result.diagnostics[0].message,'Missing closing brace');
    assert.equal(session.state.downloadablePdf, undefined, 'retained preview is not downloadable after errors');
    project.write('main.tex','Fixed source');session.schedule(0);t.mock.timers.tick(0);await settle();
    jobs[2].preview({pdf:new Uint8Array([7]),diagnostics:[],ms:2,instant:true});
    assert.deepEqual([...session.state.result.pdf],[7],'the first correction must still admit the fast preview');
    jobs[2].resolve({pdf:new Uint8Array([8]),diagnostics:[],ms:10});await settle();
    assert.deepEqual([...session.state.result.pdf],[8]);
    assert.deepEqual([...session.state.downloadablePdf], [8]);
    project.write('main.tex', 'Editing'); session.schedule(0); t.mock.timers.tick(0); await settle();
    project.write('main.tex', 'Still editing'); session.schedule();
    jobs[3].resolve({pdf:new Uint8Array([10]),diagnostics:[],ms:10}); await settle();
    assert.equal(session.state.downloadablePdf, undefined, 'an older compile finishing during debounce cannot re-enable download');
  } finally {session.dispose();}
});

test('an exact error cannot cancel the resident before its error response admits the queued correction', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const jobs=[],project=memoryProject([['main.tex','Good']]),compiler={instantPreview:true,compile(snapshot,signal,preview){return new Promise(resolve=>jobs.push({signal,preview,resolve}));}};
  const session=new LatexSession(project,compiler,()=>{}),settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
  try {
    session.schedule(0);t.mock.timers.tick(0);await settle();jobs[0].resolve({pdf:new Uint8Array([1]),diagnostics:[],ms:10});await settle();
    project.write('main.tex','Incomplete command');session.schedule(0);t.mock.timers.tick(0);await settle();
    project.write('main.tex','Corrected command');session.schedule();t.mock.timers.tick(8);await settle();
    const error={diagnostics:[{severity:'error',file:'main.tex',line:1,message:'Incomplete command'}],ms:10};
    jobs[1].preview(error);await settle();
    assert.equal(jobs.length,2,'early exact diagnostics must not restart a resident that is still checking that buffer');
    assert.equal(jobs[1].signal.aborted,false);
    jobs[1].preview({...error,instant:true});await settle();
    assert.equal(jobs.length,3,'a resident document-error response admits the very first correction');
    jobs[1].resolve(error);jobs[2].resolve({pdf:new Uint8Array([2]),diagnostics:[],ms:10});await settle();
    assert.deepEqual([...session.state.result.pdf],[2]);
  } finally {session.dispose();}
});
