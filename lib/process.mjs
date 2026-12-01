import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const helperPath = fileURLToPath(new URL('../scripts/process-tree.ps1', import.meta.url));
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const owned = new WeakMap();
const STOP_BOUND_MS = 2500;

/** Creation identity only: never exposes command lines or process environment. */
export async function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperPath, '-Mode', 'Identity', '-RootId', String(pid)], { windowsHide: true, timeout: 5000, maxBuffer: 65536 });
      return JSON.parse(stdout.trim()).creationTime || null;
    }
    if (process.platform === 'linux') {
      const [stat, boot] = await Promise.all([fs.readFile(`/proc/${pid}/stat`, 'utf8'), fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8')]);
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)[19];
      return start ? `${boot.trim()}:${start}` : null;
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'lstart='], { timeout: 2000 });
    return stdout.trim() || null;
  } catch { return null; }
}

function trackWindows(child, startedAt) {
  const tracker = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperPath, '-Mode', 'Watch', '-RootId', String(child.pid), '-StartedAt', startedAt], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, shell: false });
  let finished = false;
  const done = new Promise(resolve => {
    const finish = () => { finished = true; resolve(); };
    tracker.once('error', finish);
    tracker.once('close', finish);
  });
  tracker.stdin.on('error', () => {});
  return {
    send(command) { if (!finished && !tracker.stdin.destroyed) tracker.stdin.write(command + '\n'); },
    async finish(command) {
      if (finished) return;
      this.send(command);
      let timer;
      try { await Promise.race([done, new Promise(resolve => { timer = setTimeout(resolve, STOP_BOUND_MS); })]); }
      finally {
        clearTimeout(timer);
        if (!finished) tracker.kill();
        tracker.stdin.destroy();
      }
    },
  };
}

/** Only execute-owned descendants are eligible for cancellation. */
export async function stopChild(child) {
  const state = owned.get(child);
  if (!state) return;
  if (state.stopping) return state.stopping;
  state.stopping = (async () => {
    if (process.platform === 'win32') {
      await state.tracker?.finish('stop');
    } else {
      // The group persists when the wrapper exits and a grandchild holds its pipes.
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
    }
  })();
  return state.stopping;
}

export function execute(executable, args, { cwd, env, input = '', timeout = 600000, signal, onData, maxBytes = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('已取消'));
    const startedAt = new Date().toISOString();
    const child = spawn(executable, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32', shell: false });
    const state = { tracker: process.platform === 'win32' && child.pid ? trackWindows(child, startedAt) : null, stopping: null };
    owned.set(child, state);
    let stdout = '', stderr = '', size = 0, settled = false, reason = null, deadline, stopDeadline;
    const destroyPipes = () => { child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); };
    const cleanup = () => { clearTimeout(deadline); clearTimeout(stopDeadline); signal?.removeEventListener('abort', abort); };
    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyPipes();
      reason.stdout = stdout;
      reason.stderr = stderr;
      reject(reason);
    };
    const cancel = value => {
      if (settled || reason) return;
      reason = value instanceof Error ? value : new Error(String(value || '已取消'));
      clearTimeout(deadline);
      // Do not depend on close: inherited pipes can stay open indefinitely.
      stopDeadline = setTimeout(fail, STOP_BOUND_MS + 100);
      void stopChild(child).then(fail, fail);
    };
    const abort = () => cancel(signal?.reason || new Error('已取消'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    if (!reason) deadline = setTimeout(() => {
      const error = new Error(`子进程超时（${timeout / 1000}秒）`);
      error.code = 'ETIMEDOUT';
      cancel(error);
    }, timeout);
    child.once('exit', () => state.tracker?.send('root-exited'));
    child.once('error', error => cancel(error));
    for (const [stream, channel] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']]) {
      stream.setEncoding('utf8');
      stream.on('error', error => cancel(error));
      stream.on('data', chunk => {
        if (settled || reason) return;
        size += Buffer.byteLength(chunk);
        if (size > maxBytes) {
          const error = new Error('子进程输出超出限制');
          error.code = 'MAX_OUTPUT';
          cancel(error);
          return;
        }
        if (channel === 'stdout') stdout += chunk; else stderr += chunk;
        try { onData?.({ channel, chunk, pid: child.pid }); } catch (error) { cancel(error); }
      });
    }
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('close', (code, killSignal) => {
      if (settled || reason) return;
      settled = true;
      cleanup();
      void state.tracker?.finish('finish');
      resolve({ code, signal: killSignal, stdout, stderr, pid: child.pid });
    });
  });
}
