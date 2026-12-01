import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

export const hash = value => createHash('sha256').update(value).digest('hex');
export const uuid = () => randomUUID();
export const duoHome = () => path.resolve(process.env.DUO_HOME || path.join(os.homedir(), '.duo'));
export const canonicalPath = p => { const resolved = path.resolve(p).replaceAll('\\', '/'); return process.platform === 'win32' ? resolved.toLowerCase() : resolved; };
export const projectKey = p => hash(canonicalPath(p)).slice(0, 16);
export async function jsonRead(p, fallback) { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch (e) { if (e.code === 'ENOENT' && arguments.length > 1) return fallback; throw new Error(`读取 ${p} 失败：${e.message}`); } }
export async function atomicJson(p, data, { exclusive = false } = {}) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  const temp = `${p}.${uuid()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (exclusive) { await fs.link(temp, p); }
    else { for (let i = 0; ; i++) { try { await fs.rename(temp, p); break; } catch (e) { if (i >= 5 || !['EPERM','EACCES','EBUSY'].includes(e.code)) throw e; await sleep(50 * (i + 1)); } } }
  } finally { await fs.rm(temp, { force: true }); }
}
export function sleep(ms, signal) { return new Promise((resolve, reject) => { if (signal?.aborted) return reject(signal.reason || new Error('已取消')); const done = () => { signal?.removeEventListener('abort', stop); resolve(); }; const timer = setTimeout(done, ms); const stop = () => { clearTimeout(timer); signal.removeEventListener('abort', stop); reject(signal.reason || new Error('已取消')); }; signal?.addEventListener('abort', stop, { once: true }); }); }
export function inside(root, candidate) { const rel = path.relative(path.resolve(root), path.resolve(candidate)); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); }
export function normalizeModel(model) { return model?.replace(/\[\d+[km]\]$/i, ''); }
