import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import test from 'node:test';

const wrapper = new URL('../ios-test-with-worker.mjs', import.meta.url);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'memnoter-ios-worker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'scripts'));
  await mkdir(join(root, 'bin'));
  await copyFile(wrapper, join(root, 'scripts/ios-test-with-worker.mjs'));
  await writeFile(join(root, 'bin/pnpm'), `#!/usr/bin/env node
const http=require('node:http'),fs=require('node:fs');
const mode=process.env.WORKER_SCENARIO;
fs.writeFileSync('worker-started','yes');
const server=http.createServer((req,res)=>{
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify(mode==='bad-readiness'?{ok:true}:{devCode:'123456'}));
  if(mode==='bad-readiness')res.on('finish',()=>{server.closeAllConnections();process.exit(42);});
});
server.listen(8787,'127.0.0.1');
const poll=setInterval(()=>{
  if(mode==='worker-crash'&&fs.existsSync('tests-started'))process.exit(42);
},10);
process.on('SIGTERM',()=>{clearInterval(poll);fs.writeFileSync('worker-stopped','yes');server.close(()=>process.exit(0));});
`, { mode: 0o755 });
  await writeFile(join(root, 'tests.mjs'), `import {writeFileSync} from 'node:fs';
writeFileSync('tests-started','yes');
if(process.env.WORKER_SCENARIO==='normal')process.exit(17);
setInterval(()=>{},1000);
process.on('SIGTERM',()=>{writeFileSync('tests-stopped','yes');process.exit(1);});
`);
  return root;
}

async function run(root, scenario, signal) {
  const child = spawn(process.execPath, ['scripts/ios-test-with-worker.mjs', process.execPath, 'tests.mjs'], {
    cwd: root, env: { ...process.env, PATH: join(root, 'bin') + ':' + process.env.PATH,
      RUNNER_TEMP: root, WORKER_SCENARIO: scenario },
    stdio: ['ignore', 'pipe', 'pipe'], signal,
  });
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { output += bytes; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  return { code, output };
}

test('worker readiness precedes tests; test exit status propagates and worker closes', { timeout: 15_000 }, async t => {
  const root = await fixture(t);
  const result = await run(root, 'normal', t.signal);
  assert.equal(result.code, 17, result.output);
  assert.equal(await readFile(join(root, 'tests-started'), 'utf8'), 'yes');
  assert.equal(await readFile(join(root, 'worker-stopped'), 'utf8'), 'yes');
});

test('failed auth readiness never starts XCTest', { timeout: 15_000 }, async t => {
  const root = await fixture(t);
  const result = await run(root, 'bad-readiness', t.signal);
  assert.notEqual(result.code, 0);
  await assert.rejects(access(join(root, 'tests-started')));
});

test('losing the owned worker fails and stops the running test process', { timeout: 15_000 }, async t => {
  const root = await fixture(t);
  const result = await run(root, 'worker-crash', t.signal);
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /Sync worker exited during tests/);
  assert.equal(await readFile(join(root, 'tests-stopped'), 'utf8'), 'yes');
});

test('an existing listener cannot stand in for the owned worker', { timeout: 15_000 }, async t => {
  const root = await fixture(t);
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(8787, '127.0.0.1', resolve); });
  try {
    const result = await run(root, 'normal', t.signal);
    assert.notEqual(result.code, 0);
    assert.match(result.output, /Port 8787 is unavailable/);
    await assert.rejects(access(join(root, 'worker-started')));
    await assert.rejects(access(join(root, 'tests-started')));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
