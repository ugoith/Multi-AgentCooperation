import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { execute, processIdentity, stopChild } from '../lib/process.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(predicate, timeout = 4000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    if (await predicate()) return;
    await delay(40);
  }
  assert.fail('fixture condition did not arrive within its deadline');
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'duo-process-'));
  const processes = new Set();
  t.after(async () => {
    for (const pid of processes) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  async function write(name, source) { const file = path.join(root, name); await fs.writeFile(file, source); return file; }
  async function tree({ shared = false, rootLifetime = 2200 } = {}) {
    const descendantPid = path.join(root, shared ? 'shared.pid' : 'grandchild.pid');
    const grandchild = await write(shared ? 'gateway.mjs' : 'grandchild.mjs', `
import fs from 'node:fs';
fs.writeFileSync(process.argv[2], String(process.pid));
process.stdout.write('grandchild-ready\\n');
setTimeout(() => process.exit(0), 20000);
setInterval(() => {}, 1000);
`);
    const wrapper = await write('wrapper.mjs', `
import { spawn } from 'node:child_process';
spawn(process.execPath, [${JSON.stringify(grandchild)}, ${JSON.stringify(descendantPid)}], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
process.stdout.write('wrapper-ready\\n');
setTimeout(() => process.exit(0), ${rootLifetime});
`);
    const readPid = async () => {
      let pid;
      await waitFor(async () => { try { pid = Number(await fs.readFile(descendantPid, 'utf8')); return pid > 0; } catch { return false; } });
      processes.add(pid);
      return pid;
    };
    let executable = process.execPath;
    let args = [wrapper];
    if (process.platform === 'win32') {
      const quote = value => "'" + value.replaceAll("'", "''") + "'";
      const nativeWrapper = await write('wrapper.ps1', `
$child = Start-Process -FilePath ${quote(process.execPath)} -ArgumentList @(${quote('"' + grandchild + '"')}, ${quote('"' + descendantPid + '"')}) -NoNewWindow -PassThru
Write-Output 'wrapper-ready'
Start-Sleep -Milliseconds ${rootLifetime}
`);
      executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', nativeWrapper];
    }
    return { executable, args, readPid };
  }
  return { root, write, tree, processes };
}

test('execute preserves cwd, env, input, output callbacks and nonzero exit codes', async t => {
  const f = await fixture(t);
  const file = await f.write('echo.mjs', `
let input = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', value => input += value);
process.stdin.on('end', () => {
 process.stdout.write(JSON.stringify({ input, cwd: process.cwd(), value: process.env.DUO_PROCESS_FIXTURE }));
 process.stderr.write('fixture stderr'); process.exitCode = 7;
});
`);
  const chunks = [];
  const result = await execute(process.execPath, [file], { cwd: f.root, env: { DUO_PROCESS_FIXTURE: '中文' }, input: 'hello 中文', timeout: 5000, onData: item => chunks.push(item) });
  assert.equal(result.code, 7);
  assert.deepEqual(JSON.parse(result.stdout), { input: 'hello 中文', cwd: f.root, value: '中文' });
  assert.equal(result.stderr, 'fixture stderr');
  assert.ok(chunks.some(item => item.channel === 'stdout' && item.pid === result.pid));
  assert.ok(chunks.some(item => item.channel === 'stderr'));
});

test('processIdentity is stable for a live PID and null for invalid or vanished PIDs', async t => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  const first = await processIdentity(child.pid);
  assert.equal(typeof first, 'string');
  assert.ok(first.length > 0);
  assert.equal(await processIdentity(child.pid), first);
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
  assert.equal(await processIdentity(child.pid), null);
  for (const pid of [0, -1, NaN, '123', 1.5]) assert.equal(await processIdentity(pid), null);
});

test('direct timeout rejects within its bounded cancellation period and stops the child', async t => {
  let pid;
  const start = performance.now();
  await assert.rejects(execute(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"], { timeout: 1200, onData: item => { pid = item.pid; } }), error => {
    assert.equal(error.code, 'ETIMEDOUT');
    assert.match(error.stdout, /ready/);
    return true;
  });
  assert.ok(performance.now() - start < 4500);
  assert.ok(pid);
  await waitFor(() => !alive(pid));
});

test('direct cancellation retains its reason and does not kill an unrelated process', async t => {
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { try { unrelated.kill('SIGKILL'); } catch {} });
  const controller = new AbortController();
  const reason = new Error('fixture cancelled');
  let pid;
  const operation = execute(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"], { timeout: 10000, signal: controller.signal, onData: item => { pid = item.pid; } });
  const rejected = assert.rejects(operation, error => error === reason);
  await waitFor(() => !!pid);
  await delay(1000);
  const start = performance.now();
  controller.abort(reason);
  await rejected;
  assert.ok(performance.now() - start < 3000);
  await waitFor(() => !alive(pid));
  assert.equal(alive(unrelated.pid), true);
});

test('pre-aborted signal prevents spawning', async t => {
  const f = await fixture(t);
  const sentinel = path.join(f.root, 'must-not-exist');
  const controller = new AbortController();
  const reason = new Error('cancel before spawn');
  controller.abort(reason);
  await assert.rejects(execute(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'spawned')`], { signal: controller.signal }), error => error === reason);
  await assert.rejects(fs.access(sentinel), { code: 'ENOENT' });
});

test('wrapper exit with inherited grandchild pipes still times out and stops the recorded grandchild', async t => {
  const f = await fixture(t);
  const { executable, args, readPid } = await f.tree();
  const start = performance.now();
  const operation = execute(executable, args, { timeout: 4000 });
  const rejected = assert.rejects(operation, error => error.code === 'ETIMEDOUT' && /grandchild-ready/.test(error.stdout));
  const pid = await readPid();
  await rejected;
  assert.ok(performance.now() - start < 6500);
  await waitFor(() => !alive(pid));
});

test('cancel after wrapper exit settles even though a grandchild holds stderr/stdout', async t => {
  const f = await fixture(t);
  const { executable, args, readPid } = await f.tree();
  const controller = new AbortController();
  const operation = execute(executable, args, { timeout: 10000, signal: controller.signal });
  const rejected = assert.rejects(operation, /cancel inherited pipes/);
  const pid = await readPid();
  await delay(2700);
  const start = performance.now();
  controller.abort(new Error('cancel inherited pipes'));
  await rejected;
  assert.ok(performance.now() - start < 3000);
  await waitFor(() => !alive(pid));
});

test('Windows excludes an agent/node gateway branch even when it holds inherited pipes', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t);
  const { executable, args, readPid } = await f.tree({ shared: true });
  const start = performance.now();
  const operation = execute(executable, args, { timeout: 4000 });
  const rejected = assert.rejects(operation, error => error.code === 'ETIMEDOUT');
  const pid = await readPid();
  await rejected;
  assert.ok(performance.now() - start < 6500);
  assert.equal(alive(pid), true, 'shared gateway must survive cancellation');
});

test('output overflow rejects with captured output and a bounded stop', async () => {
  const start = performance.now();
  await assert.rejects(execute(process.execPath, ['-e', "process.stdout.write('start');setTimeout(()=>process.stdout.write('x'.repeat(1000)),100);setInterval(()=>{},1000)"], { timeout: 10000, maxBytes: 100 }), error => error.code === 'MAX_OUTPUT' && error.stdout === 'start');
  assert.ok(performance.now() - start < 3500);
});

test('spawn errors reject and stopChild ignores an unowned ChildProcess', async t => {
  const f = await fixture(t);
  await assert.rejects(execute(path.join(f.root, 'missing-executable'), [], { timeout: 1000 }), { code: 'ENOENT' });
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  await stopChild(child);
  assert.equal(alive(child.pid), true);
});
