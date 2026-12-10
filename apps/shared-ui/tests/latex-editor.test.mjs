import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { memoryProject, LatexSession } from '../src/lib/latex/project.ts';
import { packProject } from '../src/lib/latex/archive.ts';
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

test('continuous typing compiles within two seconds and a pause compiles after 300 ms', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const captured = [], project = memoryProject([['main.tex','Before']]);
  const session = new LatexSession(project, {async compile(snapshot) {captured.push(snapshot.read('main.tex'));return {diagnostics:[],ms:0};}}, () => {});
  try {
    for (let i=0;i<20;i++) {
      project.write('main.tex', `Edit ${i}`);session.schedule();t.mock.timers.tick(100);await Promise.resolve();
    }
    assert.deepEqual(captured, ['Edit 19']);
    project.write('main.tex','Paused');session.schedule();t.mock.timers.tick(299);await Promise.resolve();
    assert.equal(captured.length,1);
    t.mock.timers.tick(1);await Promise.resolve();assert.deepEqual(captured,['Edit 19','Paused']);
  } finally {session.dispose();}
});
