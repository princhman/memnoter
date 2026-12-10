import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";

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
function frame() {
  const metadata = new TextEncoder().encode(JSON.stringify({ diagnostics: [], ms: 1 }));
  const bytes = new Uint8Array(12 + metadata.length);
  new DataView(bytes.buffer).setUint32(0, metadata.length, true);
  bytes.set(metadata, 12);
  return bytes.buffer;
}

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
  const a = new TauriLatexCompiler(), b = new TauriLatexCompiler();
  const abortA = new AbortController(), abortB = new AbortController();
  const project = { mainFile: "main.tex", files: new Map([["main.tex", "source"]]) };
  const first = a.compile(project, abortA.signal);
  const second = b.compile(project, abortB.signal);
  await entered.promise;
  const callA = pending.find(call => call.args.project.id === a.projectId);
  const callB = pending.find(call => call.args.project.id === b.projectId);
  assert.equal(typeof callA.args.requestId, "string");
  assert.notEqual(callA.args.requestId, callB.args.requestId);
  assert.ok(calls.filter(call => call.command === "latex_install").every(call =>
    [callA.args.requestId, callB.args.requestId].includes(call.args.requestId)));
  abortA.abort();
  assert.deepEqual(calls.filter(call => call.command === "latex_cancel").map(call => call.args.requestId), [callA.args.requestId]);
  const rejected = assert.rejects(first, { name: "AbortError" });
  for (const call of pending) call.result.resolve(frame());
  await rejected;
  assert.equal((await second).ms, 1);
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
