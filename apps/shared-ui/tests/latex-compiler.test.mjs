import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { installBinaryLatexBridge } from "./support/latex-host.mjs";

globalThis.window = { crypto: globalThis.crypto };
// Node strips types but does not lower constructor parameter properties.
// Execute the real adapter through TypeScript, with the SDK's official IPC mock.
const adapter = new URL("../src/lib/latex/tauri-compiler.ts", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (url !== adapter) return next(url, context);
    return { shortCircuit: true, format: "module", source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText };
  },
});
const { TauriLatexCompiler } = await import(adapter);
hook.deregister();

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function frame(pdf = [], synctex = []) {
  const metadata = new TextEncoder().encode(JSON.stringify({ diagnostics: [], ms: 1 }));
  const bytes = new Uint8Array(12 + metadata.length + pdf.length + synctex.length);
  new DataView(bytes.buffer).setUint32(0, metadata.length, true);
  const header = new DataView(bytes.buffer);
  header.setUint32(4, pdf.length, true);header.setUint32(8, synctex.length, true);
  bytes.set(metadata, 12);bytes.set(pdf, 12 + metadata.length);bytes.set(synctex, 12 + metadata.length + pdf.length);
  return bytes.buffer;
}

test('binary test bridge releases response readers on success and error', async t => {
  const original=window.__TAURI_INTERNALS__;
  t.after(()=>{window.__TAURI_INTERNALS__=original;});
  window.__TAURI_INTERNALS__={invoke(){},unregisterCallback(){}};
  const packet=(kind,value)=>{const body=new TextEncoder().encode(JSON.stringify(value)),bytes=new Uint8Array(5+body.length);bytes[0]=kind;new DataView(bytes.buffer).setUint32(1,body.length,true);bytes.set(body,5);return bytes;};
  const success=new Response(packet(2,{installed:true}));let cancelled=false;
  const failed=new Response(new ReadableStream({start(controller){controller.enqueue(packet(3,'Download failed'));},cancel(){cancelled=true;}}));
  const responses=[success,failed];t.mock.method(globalThis,'fetch',async()=>responses.shift());
  installBinaryLatexBridge('http://compiler.test');
  assert.deepEqual(await window.__TAURI_INTERNALS__.invoke('latex_status',{}),{installed:true});
  assert.equal(success.body.locked,false,'EOF must release the native response reader');
  await assert.rejects(window.__TAURI_INTERNALS__.invoke('latex_status',{}),/Download failed/);
  assert.equal(cancelled,true,'errors must cancel unread response bytes');
  assert.equal(failed.body.locked,false);
});

test("two compiler windows correlate install, compile and abort by request id", async t => {
  t.after(clearMocks);
  const calls = [], pending = [], entered = deferred();
  let installed = false;
  mockIPC((command, args) => {
    calls.push({ command, args });
    if (command === "latex_status") return { installed, sandboxed: true, reason: null };
    if (command === "latex_install") { installed = true; return; }
    if (command === "latex_missing_blobs") return [];
    if (command === "latex_cancel") return;
    if (command === "latex_compile") {
      const result = deferred();
      pending.push({ args, result });
      if (pending.length === 2) entered.resolve();
      return result.promise;
    }
    throw new Error(`Unexpected command ${command}`);
  }, { shouldMockEvents: true });
  const progressA = [], progressB = [];
  const a = new TauriLatexCompiler(undefined, undefined, progress => progressA.push(progress?.bytes ?? null));
  const b = new TauriLatexCompiler(undefined, undefined, progress => progressB.push(progress?.bytes ?? null));
  const abortA = new AbortController(), abortB = new AbortController();
  const project = { mainFile: "main.tex", files: new Map([["main.tex", "source"]]) };
  const first = a.compile(project, abortA.signal);
  const second = b.compile(project, abortB.signal);
  await entered.promise;
  const callA = pending.find(call => call.args.project.id === a.projectId);
  const callB = pending.find(call => call.args.project.id === b.projectId);
  assert.equal(typeof callA.args.requestId, "string");
  assert.notEqual(callA.args.requestId, callB.args.requestId);
  await emit("latex-install-progress", { requestId: callA.args.requestId, phase: "support", bytes: 3, total: 10 });
  await emit("latex-install-progress", { requestId: callB.args.requestId, phase: "support", bytes: 7, total: 10 });
  assert.deepEqual(progressA, [3]);
  assert.deepEqual(progressB, [7]);
  assert.ok(calls.filter(call => call.command === "latex_install").every(call =>
    [callA.args.requestId, callB.args.requestId].includes(call.args.requestId)));
  abortA.abort();
  await emit("latex-install-progress", { requestId: callA.args.requestId, phase: "support", bytes: 9, total: 10 });
  assert.deepEqual(progressA, [3], "cancelled package progress is ignored");
  assert.deepEqual(calls.filter(call => call.command === "latex_cancel").map(call => call.args.requestId), [callA.args.requestId]);
  const rejected = assert.rejects(first, { name: "AbortError" });
  const response = frame([1,2,3],[4,5]);
  for (const call of pending) call.result.resolve(response);
  await rejected;
  const result = await second;
  assert.deepEqual(progressA, [3, null]);
  assert.deepEqual(progressB, [7, null]);
  await emit("latex-install-progress", { requestId: callB.args.requestId, phase: "support", bytes: 10, total: 10 });
  assert.deepEqual(progressB, [7, null], "completed compile removes its progress listener");
  assert.equal(result.ms, 1);
  assert.deepEqual([...result.pdf],[1,2,3]);assert.deepEqual([...result.synctex],[4,5]);
  assert.equal(result.pdf.buffer,response,'PDF bytes borrow the owned IPC buffer');
  assert.equal(result.synctex.buffer,response,'SyncTeX bytes share that buffer without another copy');
});

test("install progress reaches only the compiler that owns its request", async t => {
  t.after(clearMocks);
  const calls = [], entered = deferred();
  mockIPC((command, args) => {
    assert.equal(command, "latex_install");
    const result = deferred();
    calls.push({ args, result });
    if (calls.length === 2) entered.resolve();
    return result.promise;
  }, { shouldMockEvents: true });
  const progressA = [], progressB = [];
  const a = new TauriLatexCompiler(undefined, progress => progressA.push(progress.bytes));
  const b = new TauriLatexCompiler(undefined, progress => progressB.push(progress.bytes));
  const first = a.install(), second = b.install();
  await entered.promise;
  for (let i = 0; i < calls.length; i++) {
    await emit("latex-install-progress", { requestId: calls[i].args?.requestId ?? `legacy-${i}`, phase: "engine", bytes: i + 1, total: 10 });
  }
  assert.deepEqual(progressA, [1]);
  assert.deepEqual(progressB, [2]);
  for (const call of calls) call.result.resolve();
  await Promise.all([first, second]);
});

test('unchanged project assets are neither rehashed nor uploaded on an edit', async t => {
  t.after(clearMocks);
  const known=new Set(),uploads=[],digest=crypto.subtle.digest.bind(crypto.subtle);
  let hashes=0;
  t.mock.method(crypto.subtle,'digest',(...args)=>{hashes++;return digest(...args);});
  mockIPC(async(command,args)=>{
    if(command==='latex_status')return {installed:true,sandboxed:true,reason:null};
    if(command==='latex_missing_blobs')return args.hashes.filter(hash=>!known.has(hash));
    if(command==='latex_put_blob'){const hash=await digest('SHA-256',args);known.add(Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join(''));uploads.push(args.byteLength);return;}
    if(command==='latex_compile')return frame([1]);
    throw new Error(`Unexpected command ${command}`);
  }, { shouldMockEvents: true });
  const compiler=new TauriLatexCompiler(),files=new Map([['main.tex','First'],['figure.png',new Uint8Array(1024*1024)]]),project={mainFile:'main.tex',files};
  await compiler.compile(project,new AbortController().signal);
  files.set('main.tex','Second');
  await compiler.compile(project,new AbortController().signal);
  assert.equal(hashes,3,'hash the changed source, retaining the unchanged asset digest');
  assert.deepEqual(uploads,[5,1024*1024,6]);
});

test('reopening the same source presents cached bytes while native navigation is restored', async t => {
  t.after(clearMocks);
  const pending=deferred(),entered=deferred(),previews=[],requests=[];let calls=0;
  mockIPC((command,args)=>{
    if(command==='latex_status')return {installed:true,sandboxed:true,reason:null};
    if(command==='latex_missing_blobs')return [];
    if(command==='latex_compile'){requests.push(args);if(++calls!==2)return frame([7,8,9]);entered.resolve();return pending.promise;}
    throw new Error(`Unexpected command ${command}`);
  }, { shouldMockEvents: true });
  const project={mainFile:'main.tex',files:new Map([['main.tex','Cached reopen source']])};
  await new TauriLatexCompiler(undefined,undefined,undefined,'reopened-document').compile(project,new AbortController().signal);
  const reopening=new TauriLatexCompiler(result=>previews.push(result),undefined,undefined,'reopened-document').compile(project,new AbortController().signal);
  await entered.promise;
  assert.deepEqual(previews.map(result=>[...result.pdf]),[[7,8,9]],'paint cached bytes before waiting for the native response');
  assert.equal(requests[0].project.id,requests[1].project.id,'reopening retains the native preamble workspace');
  assert.notEqual(requests[0].requestId,requests[1].requestId,'cancellation still belongs to each compile');
  pending.resolve(frame([7,8,9]));const result=await reopening;
  assert.equal(result.pdf,previews[0].pdf,'an identical final packet preserves the active PDF source');
  await new TauriLatexCompiler(undefined,undefined,undefined,'another-document').compile(project,new AbortController().signal);
  assert.notEqual(requests[0].project.id,requests[2].project.id);
});
