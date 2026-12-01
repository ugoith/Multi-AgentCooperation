import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listSessions, resolveSession, readAssistantEntries } from '../lib/sessions.mjs';

const line = value => JSON.stringify(value) + '\n';
const timestamp = '2026-11-30T10:00:00.000Z';
const ids = {
  first: '11111111-1111-4111-8111-111111111111',
  second: '22222222-2222-4222-8222-222222222222',
  third: '33333333-3333-4333-8333-333333333333',
};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'duo-sessions-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = { agents: {
    claude: { configHome: path.join(root, '.tclaude') },
    codex: { configHome: path.join(root, '.tcodex') },
  } };
  async function write(relative, contents) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
    return file;
  }
  async function claude(id, { title, topic, project = path.join(root, 'project-a'), model = 'claude-fixture' } = {}) {
    const events = [
      { type: 'system', sessionId: id, cwd: project, timestamp },
      ...(title ? [{ type: 'custom-title', sessionId: id, customTitle: title, timestamp }] : []),
      ...(topic ? [{ type: 'user', sessionId: id, message: { role: 'user', content: topic }, timestamp }] : []),
      { type: 'assistant', sessionId: id, message: { role: 'assistant', model, content: [{ type: 'text', text: 'fixture answer' }] }, timestamp },
    ];
    return write(path.join('.tclaude', 'projects', 'project-a', `${id}.jsonl`), events.map(line).join(''));
  }
  async function codex(id, { title, topic, project = path.join(root, 'project-a'), archived = false, model = 'codex-fixture', effort = 'high' } = {}) {
    const events = [
      { type: 'session_meta', timestamp, payload: { id, session_id: id, cwd: project, source: 'cli' } },
      { type: 'turn_context', timestamp, payload: { model, effort } },
      ...(topic ? [{ type: 'event_msg', timestamp, payload: { type: 'user_message', message: topic } }] : []),
    ];
    const transcriptPath = await write(path.join('.tcodex', archived ? 'archived_sessions' : 'sessions', '2026', '11', '30', `rollout-2026-11-30-${id}.jsonl`), events.map(line).join(''));
    if (title) {
      await fs.appendFile(await writeIndex(), line({ id, thread_name: title, updated_at: timestamp }));
    }
    return transcriptPath;
  }
  async function writeIndex() {
    const file = path.join(config.agents.codex.configHome, 'session_index.jsonl');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.appendFile(file, '');
    return file;
  }
  return { root, config, write, claude, codex };
}

test('Claude registry name remains the title; topic comes from the transcript', async t => {
  const f = await fixture(t);
  const transcriptPath = await f.claude(ids.first, { title: 'Old display title', topic: 'Improve platformer movement' });
  await f.write(`.tclaude/sessions/${ids.first}.json`, line({ sessionId: ids.first, name: 'gamefeel-10', cwd: path.join(f.root, 'project-a'), pid: process.pid, status: 'idle', updatedAt: Date.parse(timestamp) }));
  const { sessions, warnings } = await listSessions(f.config, { agent: 'claude' });
  assert.equal(warnings.length, 0);
  assert.equal(sessions.length, 1);
  const session = sessions[0];
  assert.equal(session.title, 'gamefeel-10');
  assert.equal(session.topic, 'Improve platformer movement');
  assert.equal(session.status, 'idle');
  assert.equal(session.active, true);
  assert.equal(session.model, 'claude-fixture');
  assert.equal(session.transcriptPath, transcriptPath);
  assert.equal((await resolveSession(f.config, 'claude', 'gamefeel-10')).id, ids.first);
  assert.equal((await resolveSession(f.config, 'claude', 'PLATFORMER')).id, ids.first);
  for (const field of ['id', 'key', 'agent', 'title', 'topic', 'project', 'status', 'active', 'updatedAt', 'model', 'effort', 'source', 'transcriptPath']) {
    assert.ok(Object.hasOwn(session, field), `missing ${field}`);
  }
  assert.deepEqual(Object.keys(session).sort(), ['id', 'key', 'agent', 'title', 'topic', 'project', 'status', 'active', 'updatedAt', 'model', 'effort', 'source', 'transcriptPath'].sort());
});

test('exact full ID and stable key take precedence over title/topic matches', async t => {
  const f = await fixture(t);
  await f.claude(ids.first, { title: 'Selected session', topic: 'Movement' });
  const original = (await listSessions(f.config, { agent: 'claude' })).sessions[0];
  assert.match(original.key, /^claude-[a-f0-9]+$/);
  await f.claude(ids.second, { title: ids.first, topic: original.key });
  assert.equal((await resolveSession(f.config, 'claude', ids.first)).id, ids.first);
  assert.equal((await resolveSession(f.config, 'claude', original.key)).id, ids.first);
  assert.equal((await listSessions(f.config, { agent: 'claude', query: 'Selected' })).sessions[0].key, original.key);
});

test('case-insensitive topic/title search rejects ambiguous and missing targets with actionable errors', async t => {
  const f = await fixture(t);
  await f.claude(ids.first, { title: 'Movement review', topic: 'Landing physics' });
  await f.claude(ids.second, { title: 'Other review', topic: 'Movement tuning' });
  await assert.rejects(resolveSession(f.config, 'claude', 'MOVEMENT'), error => {
    assert.match(error.message, /不唯一|多个|ambig/i);
    assert.match(error.message, /Movement review/);
    assert.match(error.message, /Other review/);
    assert.match(error.message, /claude-/);
    return true;
  });
  await assert.rejects(resolveSession(f.config, 'claude', 'No such topic'), /duo sessions/);
  assert.equal((await resolveSession(f.config, 'claude', 'LANDING')).id, ids.first);
});

test('duplicate original names remain ambiguous', async t => {
  const f = await fixture(t);
  await f.claude(ids.first, { title: 'shared-name', topic: 'First topic' });
  await f.claude(ids.second, { title: 'shared-name', topic: 'Second topic' });
  await assert.rejects(resolveSession(f.config, 'claude', 'shared-name'), /不唯一|多个|ambig/i);
});

test('title search must remain ambiguous across case variants', async t => {
  const f = await fixture(t);
  await f.claude(ids.first, { title: 'gamefeel-10', topic: 'First topic' });
  await f.claude(ids.second, { title: 'GAMEFEEL-10', topic: 'Second topic' });
  await assert.rejects(resolveSession(f.config, 'claude', 'gamefeel-10'), /不唯一|多个|ambig/i);
});

test('agent, project, query, active and limit filters compose', async t => {
  const f = await fixture(t);
  const project = path.join(f.root, 'project-a');
  await f.claude(ids.first, { title: 'Movement active', topic: 'Jump design', project });
  await f.claude(ids.second, { title: 'Movement closed', topic: 'Jump design', project: path.join(f.root, 'project-b') });
  await f.codex(ids.third, { title: 'Movement Codex', topic: 'Jump design', project });
  await f.write(`.tclaude/sessions/${ids.first}.json`, line({ sessionId: ids.first, name: 'Movement active', cwd: project, pid: process.pid, status: 'busy' }));
  const filtered = await listSessions(f.config, { agent: 'claude', project: path.join(project, '.'), query: 'JUMP', active: true, limit: 1 });
  assert.deepEqual(filtered.sessions.map(s => s.id), [ids.first]);
  assert.equal(filtered.sessions[0].status, 'busy');
  assert.equal((await listSessions(f.config, { agent: 'codex', active: true })).sessions.length, 0);
  assert.equal((await listSessions(f.config, { query: 'movement', limit: 2 })).sessions.length, 2);
  await assert.rejects(listSessions(f.config, { agent: 'other' }), /agent/);
});

test('Codex recursively discovers archived rollouts and index titles without guessing runtime state', async t => {
  const f = await fixture(t);
  const transcriptPath = await f.codex(ids.first, { title: 'Original Thread Title', topic: 'Inspect collision shapes', archived: true });
  await f.write(`.tcodex/thread-writer-locks/${ids.first}.lock`, '');
  const { sessions } = await listSessions(f.config, { agent: 'codex' });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].title, 'Original Thread Title');
  assert.equal(sessions[0].topic, 'Inspect collision shapes');
  assert.equal(sessions[0].model, 'codex-fixture');
  assert.equal(sessions[0].effort, 'high');
  assert.equal(sessions[0].status, 'unknown');
  assert.notEqual(sessions[0].active, true);
  assert.equal(sessions[0].transcriptPath, transcriptPath);
  assert.ok(sessions[0].source);
  assert.match(sessions[0].key, /^codex-[a-f0-9]+$/);
});

test('missing title, topic, model and effort stay unknown instead of inheriting config defaults', async t => {
  const f = await fixture(t);
  f.config.agents.codex.model = 'configured-but-not-observed';
  f.config.agents.codex.effort = 'max';
  await f.write(`.tcodex/sessions/rollout-${ids.first}.jsonl`, line({ type: 'session_meta', timestamp, payload: { id: ids.first } }));
  const session = (await listSessions(f.config, { agent: 'codex' })).sessions[0];
  for (const field of ['title', 'topic', 'model', 'effort', 'project']) assert.equal(session[field], null, field);
  assert.equal(session.status, 'unknown');
  assert.notEqual(session.active, true);
});

test('duplicate rollout copies produce one stable session', async t => {
  const f = await fixture(t);
  const original = await f.codex(ids.first, { title: 'Single logical thread', topic: 'Test deduplication' });
  const before = (await listSessions(f.config, { agent: 'codex' })).sessions[0];
  await f.write(`.tcodex/archived_sessions/rollout-${ids.first}.jsonl`, await fs.readFile(original));
  const after = (await listSessions(f.config, { agent: 'codex' })).sessions;
  assert.equal(after.length, 1);
  assert.equal(after[0].key, before.key);
  assert.equal(after[0].title, 'Single logical thread');
});

test('Claude CLI discovery uses prefixArgs, agents --json and CLAUDE_CONFIG_DIR', async t => {
  const f = await fixture(t);
  await f.claude(ids.first, { title: 'Transcript name', topic: 'CLI fixture' });
  const fake = await f.write('fake-discovery.mjs', `
import assert from 'node:assert/strict';
assert.deepEqual(process.argv.slice(2), ['fixture-prefix', 'agents', '--json']);
assert.equal(process.env.CLAUDE_CONFIG_DIR, ${JSON.stringify(f.config.agents.claude.configHome)});
process.stdout.write(JSON.stringify([{ sessionId: ${JSON.stringify(ids.first)}, name: 'gamefeel-10', status: 'idle', cwd: ${JSON.stringify(path.join(f.root, 'project-a'))} }]));
`);
  Object.assign(f.config.agents.claude, { executable: process.execPath, prefixArgs: [fake, 'fixture-prefix'] });
  const result = await listSessions(f.config, { agent: 'claude', active: true });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].title, 'gamefeel-10');
  assert.equal(result.sessions[0].active, true);
  assert.equal(result.sessions[0].topic, 'CLI fixture');
});

test('a failing fake CLI leaves transcript discovery available with a warning', async t => {
  const f = await fixture(t);
  await f.claude(ids.first, { title: 'Offline session', topic: 'Fallback discovery' });
  const fake = await f.write('fake-failure.mjs', 'process.exitCode = 7;\n');
  Object.assign(f.config.agents.claude, { executable: process.execPath, prefixArgs: [fake] });
  const result = await listSessions(f.config, { agent: 'claude' });
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].title, 'Offline session');
  assert.ok(result.warnings.length > 0);
});

test('Claude entries expose only assistant text chunks with timestamp, model and raw byte offsets', async t => {
  const f = await fixture(t);
  const events = [
    { type: 'user', timestamp, message: { role: 'user', content: 'USER_MARKER' } },
    { type: 'assistant', timestamp, message: { role: 'assistant', model: 'claude-fixture', content: [{ type: 'thinking', thinking: 'HIDDEN_MARKER' }, { type: 'tool_use', name: 'Read', input: { text: 'TOOL_MARKER' } }] } },
    { type: 'user', timestamp, message: { role: 'user', content: [{ type: 'tool_result', content: 'RESULT_MARKER' }] } },
    { type: 'assistant', timestamp, message: { role: 'assistant', model: 'claude-fixture', content: [{ type: 'text', text: '你好 😀' }] } },
    { type: 'assistant', timestamp, message: { role: 'assistant', model: 'claude-fixture', content: [{ type: 'text', text: 'Second chunk' }] } },
  ];
  const raw = events.map(line);
  const transcriptPath = await f.write('claude-chunks.jsonl', raw.join(''));
  const result = await readAssistantEntries({ agent: 'claude', transcriptPath });
  assert.deepEqual(result.entries, [
    { text: '你好 😀', timestamp, model: 'claude-fixture', offset: Buffer.byteLength(raw.slice(0, 4).join('')) },
    { text: 'Second chunk', timestamp, model: 'claude-fixture', offset: Buffer.byteLength(raw.join('')) },
  ]);
  assert.equal(result.offset, Buffer.byteLength(raw.join('')));
  assert.deepEqual(await readAssistantEntries({ agent: 'claude', transcriptPath }, { offset: result.offset }), { entries: [], offset: result.offset });
});

test('Codex excludes user, tools and reasoning while allowing paired assistant storage formats', async t => {
  const f = await fixture(t);
  const answer = 'ASSISTANT_MARKER: 测试';
  const raw = [
    { type: 'event_msg', timestamp, payload: { type: 'user_message', message: 'USER_MARKER' } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'USER_MARKER' }] } },
    { type: 'response_item', timestamp, payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'HIDDEN_MARKER' }] } },
    { type: 'response_item', timestamp, payload: { type: 'function_call_output', output: 'TOOL_MARKER' } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'tool', content: [{ type: 'output_text', text: 'TOOL_MARKER' }] } },
    { type: 'event_msg', timestamp, payload: { type: 'agent_message', message: answer } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] } },
  ].map(line).join('');
  const transcriptPath = await f.write('codex-chunks.jsonl', raw);
  const result = await readAssistantEntries({ agent: 'codex', transcriptPath });
  // Both formats may be retained, but no unrelated block can enter the live marker stream.
  assert.ok(result.entries.length >= 1 && result.entries.length <= 2);
  assert.ok(result.entries.every(e => e.text === answer && e.timestamp === timestamp));
  assert.equal(result.offset, Buffer.byteLength(raw));
  assert.ok(result.entries.every(e => Number.isSafeInteger(e.offset) && e.offset <= result.offset));
});

test('Codex assistant analysis channel is hidden thinking, not live result text', async t => {
  const f = await fixture(t);
  const transcriptPath = await f.write('analysis-channel.jsonl', [
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'assistant', channel: 'analysis', content: [{ type: 'output_text', text: 'HIDDEN_MARKER' }] } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'assistant', channel: 'final', content: [{ type: 'output_text', text: 'Visible answer' }] } },
  ].map(line).join(''));
  const result = await readAssistantEntries({ agent: 'codex', transcriptPath });
  assert.deepEqual(result.entries.map(e => e.text), ['Visible answer']);
});

test('incomplete lines and split UTF-8 characters are deferred until a newline arrives', async t => {
  const f = await fixture(t);
  const first = line({ type: 'assistant', timestamp, message: { model: 'claude-fixture', content: [{ type: 'text', text: 'First chunk' }] } });
  const next = Buffer.from(line({ type: 'assistant', timestamp, message: { model: 'claude-fixture', content: [{ type: 'text', text: '你好 😀 complete' }] } }));
  const split = next.indexOf(Buffer.from('好')) + 1;
  const transcriptPath = await f.write('partial-utf8.jsonl', Buffer.concat([Buffer.from(first), next.subarray(0, split)]));
  const session = { agent: 'claude', transcriptPath };
  const initial = await readAssistantEntries(session);
  assert.deepEqual(initial.entries.map(e => e.text), ['First chunk']);
  assert.equal(initial.offset, Buffer.byteLength(first));
  assert.deepEqual(await readAssistantEntries(session, { offset: initial.offset }), { entries: [], offset: initial.offset });
  await fs.appendFile(transcriptPath, next.subarray(split, next.length - 1));
  assert.deepEqual(await readAssistantEntries(session, { offset: initial.offset }), { entries: [], offset: initial.offset });
  await fs.appendFile(transcriptPath, '\n');
  const completed = await readAssistantEntries(session, { offset: initial.offset });
  assert.deepEqual(completed.entries, [{ text: '你好 😀 complete', timestamp, model: 'claude-fixture', offset: Buffer.byteLength(first) + next.length }]);
  assert.equal(completed.offset, Buffer.byteLength(first) + next.length);
});

test('entry byte offsets include blank lines and malformed complete records', async t => {
  const f = await fixture(t);
  const prefix = '\n\n{broken json}\r\n';
  const answer = line({ type: 'assistant', timestamp, message: { content: [{ type: 'text', text: '中文 answer' }] } });
  const raw = prefix + answer;
  const transcriptPath = await f.write('blank-lines.jsonl', raw);
  const result = await readAssistantEntries({ agent: 'claude', transcriptPath });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].offset, Buffer.byteLength(raw));
  assert.equal(result.offset, Buffer.byteLength(raw));
});

test('a read-window boundary defers a partial assistant line and resumes from its byte start', async t => {
  const f = await fixture(t);
  const user = line({ type: 'user', message: { content: 'x'.repeat(4 * 1024 * 1024 - 512) } });
  const assistant = line({ type: 'assistant', timestamp, message: { model: 'claude-fixture', content: [{ type: 'text', text: '中文'.repeat(200) }] } });
  const transcriptPath = await f.write('window-boundary.jsonl', user + assistant);
  const session = { agent: 'claude', transcriptPath };
  const first = await readAssistantEntries(session);
  // Implementations may return the full file in one call or stop at a bounded window.
  const second = await readAssistantEntries(session, { offset: first.offset });
  const entries = [...first.entries, ...second.entries];
  assert.deepEqual(entries.map(e => e.text), ['中文'.repeat(200)]);
  assert.equal(entries[0].offset, Buffer.byteLength(user + assistant));
  assert.equal(second.offset, Buffer.byteLength(user + assistant));
});

test('large discovery samples retain the header identity and latest tail model/effort', async t => {
  const f = await fixture(t);
  const header = [
    { type: 'session_meta', timestamp, payload: { id: ids.first, cwd: path.join(f.root, 'project-a'), source: 'cli' } },
    { type: 'event_msg', timestamp, payload: { type: 'user_message', message: 'Initial discovery topic' } },
    { type: 'turn_context', timestamp, payload: { model: 'old-model', effort: 'low' } },
  ].map(line).join('');
  const transcriptPath = await f.write(`.tcodex/sessions/rollout-${ids.first}.jsonl`, header);
  const fd = await fs.open(transcriptPath, 'r+');
  try {
    // A sparse middle keeps this fixture cheap while making a whole-file read unnecessary.
    const end = 16 * 1024 * 1024;
    await fd.truncate(end);
    await fd.write(Buffer.from('\n' + line({ type: 'turn_context', timestamp: '2026-12-01T10:00:00.000Z', payload: { model: 'latest-model', effort: 'max' } })), 0, undefined, end);
  } finally {
    await fd.close();
  }
  const session = (await listSessions(f.config, { agent: 'codex' })).sessions[0];
  assert.equal(session.id, ids.first);
  assert.equal(session.topic, 'Initial discovery topic');
  assert.equal(session.model, 'latest-model');
  assert.equal(session.effort, 'max');
  assert.equal(session.updatedAt, '2026-12-01T10:00:00.000Z');
});

test('transcript truncation cannot accept a late result using a stale cursor', async t => {
  const f = await fixture(t);
  const transcriptPath = await f.write('truncated.jsonl', line({ type: 'assistant', timestamp, message: { content: [{ type: 'text', text: 'Original answer long enough for a stale cursor' }] } }));
  const session = { agent: 'claude', transcriptPath };
  const initial = await readAssistantEntries(session);
  await fs.writeFile(transcriptPath, '');
  await assert.rejects(readAssistantEntries(session, { offset: initial.offset }), /截断|truncat/i);
  await assert.rejects(readAssistantEntries({ agent: 'claude' }), /transcriptPath/);
});

test('discovery and entry reading leave transcript bytes unchanged', async t => {
  const f = await fixture(t);
  const transcriptPath = await f.claude(ids.first, { title: 'Read-only fixture', topic: 'Public topic' });
  const before = await fs.readFile(transcriptPath);
  await listSessions(f.config, { agent: 'claude' });
  await resolveSession(f.config, 'claude', ids.first);
  await readAssistantEntries({ agent: 'claude', transcriptPath });
  assert.deepEqual(await fs.readFile(transcriptPath), before);
});
