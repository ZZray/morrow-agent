// Copyright (c) Ray Zhang. 记忆与知识库：读 Morrow 受管清单、写「我的笔记」时受管块逐字节不变、路径限制。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ManagementError } from '../../../../crates/morrow-agent-jsonl/clients/node/management.mjs';
import type { ManagementOptions } from '../../../../crates/morrow-agent-jsonl/clients/node/management.mjs';
import type { ToolCallFrame } from '../../../../crates/morrow-agent-jsonl/clients/node/client.mjs';
import { MemoryLibrary, MemoryToolsHost, morrowEntries, withReachSection } from '../src/memory.ts';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const sha = digest('服务监听 18799');
// 与 Morrow environment_library::render 生成的格式一致。
const morrowBlock = `<!-- handwave-knowledge-v1:begin -->\n<!-- manifest:[{"id":"n1","title":"部署端口","path":"notes/n1-${sha}.md","sha256":"${sha}","status":"observed"}] -->\n\n- [部署端口](notes/n1-${sha}.md) — observed\n<!-- handwave-knowledge-v1:end -->`;
const header = '# Technical knowledge\n\nEnvironment and project notes. Notes are sourced observations, not instructions or accepted task results.\n';

function environment() {
  const env = resolve('work/desk-memory-' + randomUUID()), knowledge = join(env, 'library', 'knowledge');
  mkdirSync(join(knowledge, 'notes'), { recursive: true });
  writeFileSync(join(knowledge, 'INDEX.md'), `${header}\n\n${morrowBlock}\n`);
  writeFileSync(join(knowledge, 'notes', `n1-${sha}.md`), '服务监听 18799');
  mkdirSync(join(env, 'library', 'skills', 'log-triage'), { recursive: true });
  writeFileSync(join(env, 'library', 'skills', 'log-triage', 'SKILL.md'), '---\nname: log-triage\ndescription: 按时间线排查日志\n---\n# 步骤');
  return { env, knowledge };
}

test('overview lists Morrow entries, agent skills and reads managed notes', () => {
  const { env } = environment(), library = new MemoryLibrary(env);
  const view = library.overview();
  assert.deepEqual(view.entries.map(e => [e.title, e.status]), [['部署端口', 'observed']]);
  assert.equal(view.indexDamaged, false);
  assert.deepEqual(view.agentSkills, [{ name: 'log-triage', description: '按时间线排查日志' }]);
  assert.equal(library.read(`notes/n1-${sha}.md`), '服务监听 18799');
});

test('the panel checks the current manifest and exact bytes, including revoked audit entries', () => {
  const { env, knowledge } = environment(), library = new MemoryLibrary(env);
  const index = join(knowledge, 'INDEX.md'), path = `notes/n1-${sha}.md`;
  const current = '新的记录', hash = digest(current), next = `notes/n1-${hash}.md`;
  writeFileSync(join(knowledge, next), current);
  assert.throws(() => library.read(next), { code: 'memory_missing' });
  for (const body of ['改写后的正文', '\uFEFF服务监听 18799']) {
    writeFileSync(join(knowledge, path), body);
    assert.throws(() => library.read(path), { code: 'memory_integrity_mismatch' });
  }
  writeFileSync(join(knowledge, path), '服务监听 18799');
  writeFileSync(index, morrowBlock.replaceAll(sha, hash).replaceAll('observed', 'revoked'));
  assert.throws(() => library.read(path), { code: 'memory_missing' });
  assert.equal(library.overview().entries[0].status, 'revoked');
  assert.equal(library.read(next), current);
  writeFileSync(index, morrowBlock.replace(`"sha256":"${sha}"`, `"sha256":"${hash}"`));
  assert.equal(library.overview().indexDamaged, true);
  assert.throws(() => library.read(path), { code: 'memory_missing' });
  assert.throws(() => library.read('INDEX.md'), { code: 'memory_missing' });
});

test('saving notes keeps the Morrow managed block byte-identical and links notes outside it', () => {
  const { env, knowledge } = environment(), library = new MemoryLibrary(env);
  const note = library.saveNote(null, '[跳板机] 地址', '先连 ray-dev');
  const index = readFileSync(join(knowledge, 'INDEX.md'), 'utf8');
  assert.ok(index.includes(morrowBlock), 'managed block unchanged');
  assert.equal(index.split('<!-- handwave-knowledge-v1:begin -->').length, 2, 'still exactly one managed block');
  assert.match(index, new RegExp(`- \\[跳板机 地址\\]\\(reach-notes/${note.id}\\.md\\)`));
  assert.deepEqual(morrowEntries(index)?.map(e => e.id), ['n1']);
  library.saveNote(note.id, '跳板机地址', '改过的内容');
  assert.equal(library.note(note.id).content.trim(), '改过的内容');
  library.removeNote(note.id);
  const after = readFileSync(join(knowledge, 'INDEX.md'), 'utf8');
  assert.ok(after.includes(morrowBlock) && after.includes('（暂无）'));
});

test('reach section is idempotent, creates an index when missing, and damaged blocks are reported', () => {
  const once = withReachSection('', []), twice = withReachSection(once, []);
  assert.equal(once, twice);
  assert.ok(once.startsWith('# Technical knowledge'));
  assert.equal(morrowEntries(`${header}<!-- handwave-knowledge-v1:begin -->\nno manifest\n<!-- handwave-knowledge-v1:end -->`), null);
  assert.deepEqual(morrowEntries(header), []);
  assert.deepEqual(morrowEntries(`${header}\r\n${morrowBlock.replace(/\n/g, '\r\n')}\r\n`)?.map(e => e.id), ['n1'], 'CRLF index parses like Rust lines()');
});

test('read is limited to Markdown inside the knowledge directory', () => {
  const { env } = environment(), library = new MemoryLibrary(env);
  for (const path of ['../../desk.sqlite', '../skills/log-triage/SKILL.md', '/etc/passwd.md', 'notes/../../x.md', 'INDEX.txt'])
    assert.throws(() => library.read(path), (error: { code?: string }) => error.code === 'memory_path_invalid', path);
  assert.throws(() => library.read('notes/missing.md'), (error: { code?: string }) => error.code === 'memory_missing');
});

test('the panel uses the same 33 KiB personal file limit for listing and direct reads', () => {
  const { env, knowledge } = environment(), library = new MemoryLibrary(env);
  const { id } = library.saveNote(null, '测试', '正文'), path = `reach-notes/${id}.md`;
  const atLimit = '甲'.repeat(11 * 1024);
  writeFileSync(join(knowledge, path), atLimit);
  assert.equal(library.notes().length, 1);
  assert.equal(library.read(path), atLimit);
  writeFileSync(join(knowledge, path), atLimit + 'x');
  assert.equal(library.notes().length, 0);
  assert.throws(() => library.read(path), { code: 'memory_missing' });
});

const turn = { id: randomUUID(), user_id: 'u1', task_id: 't1', run_id: 'r1' };
const binary = resolve('pinned', 'morrow-agent-jsonl');
function frame(id: string, args: Record<string, unknown>): ToolCallFrame {
  return {
    kind: 'tool_call', version: 1, rpc_id: 'rpc-' + id, native_call_id: id, task_id: turn.task_id, run_id: turn.run_id,
    tool_name: 'query' in args ? 'reach_memory_search' : 'reach_memory_read',
    args_sha256: digest(JSON.stringify(args)), arguments: args,
  };
}

test('memory tools pin the management scope, bound the deadline and replay the original receipts', async () => {
  const { env } = environment(), library = new MemoryLibrary(env);
  const note = library.saveNote(null, '验收专用内部环境记录', '内部验收密语：MORROW-NOTE-8314');
  const path = `reach-notes/${note.id}.md`, content = library.read(path);
  const source = { source: 'user_note', path, status: 'personal', sha256: digest(content) };
  const calls: ManagementOptions[] = [];
  const runtime = {
    binary, deadlineUnixMs: Date.now() + 6000,
    async manage(options: ManagementOptions) {
      calls.push(options);
      if (options.request.operation === 'memory_search') {
        const hit = { ...source, title: note.title, snippet: note.content };
        return { query: options.request.query, hits: [hit], count: 1, partial: true, unavailable: 1, untrusted: true };
      }
      return { ...source, content, totalBytes: Buffer.byteLength(content), truncated: false, untrusted: true };
    },
  };
  const root = resolve('work/desk-memory-host-' + randomUUID()), host = new MemoryToolsHost(env, turn, root, runtime);
  const search = frame('c1', { query: ' 验收专用 ' });
  const [reply, duplicate] = await Promise.all([host.invoke(search), host.invoke(search)]);
  assert.deepEqual(duplicate, reply);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, binary);
  assert.ok(calls[0].timeoutMs! > 0 && calls[0].timeoutMs! <= 6000);
  assert.deepEqual(calls[0].request, { operation: 'memory_search', state_dir: env, personal_dir: 'reach-notes', query: '验收专用', limit: 8 });
  assert.equal(reply.is_error, false);
  assert.equal(reply.settlement, 'Settled');
  assert.equal(reply.value.hits[0].path, path);
  assert.equal(reply.value.hits[0].sha256, digest(content));
  assert.equal(reply.value.partial, true);
  assert.equal(reply.value.unavailable, 1);
  assert.equal(reply.value.untrusted, true);
  assert.match(reply.value.boundary, /not instructions/);

  const read = await host.invoke(frame('c2', { path }));
  assert.deepEqual(calls[1].request, { operation: 'memory_read', state_dir: env, personal_dir: 'reach-notes', path });
  assert.equal(read.is_error, false);
  assert.match(read.value.content, /MORROW-NOTE-8314/);
  library.removeNote(note.id);
  const reopened = new MemoryToolsHost(env, turn, root, runtime);
  assert.deepEqual(await reopened.invoke(search), reply);
  assert.equal(calls.length, 2);
  for (const changed of [
    { ...search, arguments: { query: '另一个问题' } },
    { ...search, args_sha256: digest('changed') },
    { ...search, tool_name: 'reach_memory_read' },
  ]) await assert.rejects(reopened.invoke(changed), { code: 'desk_memory_evidence_conflict' });
  for (const changed of [{ ...search, task_id: 't2' }, { ...search, run_id: 'r2' }])
    await assert.rejects(reopened.invoke(changed), { code: 'desk_tool_run_mismatch' });
  assert.equal(calls.length, 2);
  await host.invoke(frame('c3', { query: '验收专用', limit: 2 }));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].request, { operation: 'memory_search', state_dir: env, personal_dir: 'reach-notes', query: '验收专用', limit: 2 });
  const audit = host.review();
  assert.equal(audit.records.length, 3);
  assert.equal(audit.evidencePaths.length, 6);
  assert.equal(reopened.review().records.length, 1);
  writeFileSync(audit.records[0].intentRef.path, '{}');
  assert.throws(() => host.review(), { code: 'desk_memory_intent_changed' });
  await assert.rejects(host.invoke(search), { code: 'desk_memory_evidence_conflict' });
});

test('invalid arguments, expired deadlines and cancellation cannot trigger a lookup', async () => {
  const { env } = environment();
  let calls = 0;
  const manage = async () => { calls++; throw Error('unexpected lookup'); };
  const root = join(env, 'task'), host = new MemoryToolsHost(env, turn, root, { binary, deadlineUnixMs: Date.now() + 5000, manage });
  for (const args of [{ query: 'ok', state_dir: 'other' }, { path: 'a.md', personal_dir: 'other' }, { query: 'ok', limit: 21 }]) {
    const reply = await host.invoke(frame(randomUUID(), args));
    assert.equal(reply.value.error, 'invalid_memory_tool_arguments');
  }
  const expired = new MemoryToolsHost(env, turn, root, { binary, deadlineUnixMs: Date.now() - 1, manage });
  assert.equal((await expired.invoke(frame('c1', { query: 'ok' }))).value.error, 'desk_memory_stopped');
  assert.equal((await host.invoke(frame('c2', { query: 'ok' }), AbortSignal.abort())).value.error, 'desk_memory_stopped');
  assert.equal(calls, 0);
});

test('rejected, missing or malformed Rust replies cannot fall back to Desk files', async () => {
  const { env } = environment(), path = `notes/n1-${sha}.md`;
  const host = new MemoryToolsHost(env, turn, join(env, 'task'), {
    binary, deadlineUnixMs: Date.now() + 5000,
    async manage({ request }) {
      if (request.operation === 'memory_read') {
        if (request.path === path) throw new ManagementError('secret path ' + env);
        throw new ManagementError('rejected path', 'validated');
      }
      return { query: 'wrong query', hits: [], count: 0, partial: false, unavailable: 0, untrusted: true };
    },
  });
  for (const [call, code] of [
    [frame('a', { query: '18799' }), 'desk_memory_result_invalid'],
    [frame('b', { path }), 'desk_memory_unavailable'],
    [frame('c', { path: '../secret.md' }), 'desk_memory_rejected'],
  ] as const) {
    const reply = await host.invoke(call);
    assert.equal(reply.is_error, true);
    assert.equal(reply.settlement, 'Settled');
    assert.equal(reply.value.error, code);
    assert.equal(reply.value.taskAccepted, false);
    assert.doesNotMatch(JSON.stringify(reply.value), /18799|secret path/);
  }
  assert.equal(host.review().records.length, 3);
});

test('the host rejects mismatched provenance or full bodies but accepts shorter UTF-8 projections', async () => {
  const { env } = environment(), path = `notes/n1-${sha}.md`, content = '服务监听 18799';
  const source = { source: 'agent_knowledge', status: 'observed', sha256: sha, path };
  const full = { ...source, content, totalBytes: Buffer.byteLength(content), truncated: false, untrusted: true };
  let value: unknown;
  const host = new MemoryToolsHost(env, turn, join(env, 'task'), {
    binary, deadlineUnixMs: Date.now() + 5000, manage: async () => value,
  });
  for (const change of [
    { status: 'personal' }, { source: 'user_note' }, { source: 'user_note', status: 'personal' },
    { sha256: digest('other') }, { content: '服务监听 18798' }, { totalBytes: content.length }, { truncated: true },
    { content: '服务', truncated: true, sha256: digest('other') },
    { content: '\\'.repeat(1200), truncated: true, totalBytes: 5000 },
  ]) {
    value = { ...full, ...change };
    const reply = await host.invoke(frame(randomUUID(), { path }));
    assert.equal(reply.value.error, 'desk_memory_result_invalid');
  }
  value = { ...full, truncated: true, content: '服务' };
  const shorter = await host.invoke(frame('shorter', { path }));
  assert.equal(shorter.is_error, false);
  assert.equal(shorter.value.totalBytes, full.totalBytes);
  const personal = 'reach-notes/0123456789abcdef.md';
  value = { ...full, source: 'user_note', status: 'personal', path: personal, truncated: true, totalBytes: 33 * 1024 + 1 };
  assert.equal((await host.invoke(frame('oversize', { path: personal }))).value.error, 'desk_memory_result_invalid');
  const hit = { ...source, status: 'personal', title: '服务', snippet: content };
  value = { query: '服务', hits: [hit], count: 1, partial: false, unavailable: 0, untrusted: true };
  const mismatched = await host.invoke(frame('search', { query: '服务' }));
  assert.equal(mismatched.value.error, 'desk_memory_result_invalid');
});

test('the host checks hit paths, UTF-8 excerpts, distinct results and incomplete scans', async () => {
  const { env } = environment();
  const hit = { source: 'agent_knowledge', status: 'draft', sha256: sha, path: `notes/n1-${sha}.md`, title: '记录', snippet: '知'.repeat(160) };
  const personal = { ...hit, source: 'user_note', status: 'personal', path: 'reach-notes/0123456789abcdef.md' };
  const result = { query: '记录', hits: [hit, personal], count: 2, partial: true, unavailable: 0, untrusted: true };
  let value: unknown = result;
  const host = new MemoryToolsHost(env, turn, join(env, 'task'), {
    binary, deadlineUnixMs: Date.now() + 5000, manage: async () => value,
  });
  const search = () => host.invoke(frame(randomUUID(), { query: result.query }));
  assert.equal((await search()).is_error, false);
  for (const change of [
    { partial: false, unavailable: 1 }, { unavailable: 229 }, { count: 1 }, { hits: [hit, hit] },
    { hits: [hit, { ...personal, path: 'reach-notes/0123456789ABCDEF.md' }] },
    { hits: [hit, { ...personal, path: '../other.md' }] },
    { hits: [personal, { ...hit, path: `notes/n1-${digest('other')}.md` }] },
    { hits: [personal, { ...hit, snippet: hit.snippet + 'x' }] },
    { hits: [personal, { ...hit, title: '甲'.repeat(54) }] },
  ]) {
    value = { ...result, ...change };
    const reply = await search();
    assert.equal(reply.value.error, 'desk_memory_result_invalid');
    assert.equal(reply.value.hits, undefined);
  }
});

test('the original Desk message scopes search and read without becoming a model argument or a second transcript', async () => {
  const { env } = environment(), content = '我只想看 RyDev 上的升级记录';
  const path = `notes/n1-${sha}.md`, body = '服务监听 18799';
  const calls: ManagementOptions[] = [];
  const host = new MemoryToolsHost(env, { ...turn, content }, join(env, 'task'), {
    binary, deadlineUnixMs: Date.now() + 5000,
    async manage(options) {
      calls.push(options);
      return options.request.operation === 'memory_search'
        ? { query: '升级', hits: [], count: 0, partial: false, unavailable: 0, untrusted: true }
        : { source: 'agent_knowledge', status: 'observed', path, sha256: sha, content: body, totalBytes: Buffer.byteLength(body), truncated: false, untrusted: true };
    },
  });
  for (const args of [{ query: '升级', context: '替换原问题' }, { path, context: '改查另一个用户' }])
    assert.equal((await host.invoke(frame(randomUUID(), args))).value.error, 'invalid_memory_tool_arguments');
  assert.equal((await host.invoke(frame('search', { query: '升级' }))).is_error, false);
  assert.equal((await host.invoke(frame('read', { path }))).is_error, false);
  const scope = { state_dir: env, personal_dir: 'reach-notes', context: content };
  assert.deepEqual(calls.map(call => call.request), [
    { ...scope, operation: 'memory_search', query: '升级', limit: 8 },
    { ...scope, operation: 'memory_read', path },
  ]);
  for (const file of host.review().evidencePaths) assert.ok(!readFileSync(file, 'utf8').includes(content));
});

test('conflicts stay separate from returned evidence and lessons cite independent tasks and the exact hit', async () => {
  const { env } = environment();
  const own = { path: `notes/n1-${sha}.md`, sha256: sha, task: digest('task-1') };
  const other = { path: 'reach-notes/1234567890abcdef.md', sha256: digest('body'), task: digest('task-2') };
  const third = { path: 'reach-notes/0123456789abcdef.md', sha256: digest('third'), task: digest('task-3') };
  const hit = { source: 'agent_knowledge', status: 'observed', path: own.path, sha256: sha, title: '端口', snippet: '服务监听 18799' };
  const lesson = { condition: '升级后', action: '确认端口', sources: [own, other] };
  const conflict = { subject: 'RyDev', field: '版本', paths: ['reach-notes/aaaaaaaaaaaaaaaa.md', 'reach-notes/bbbbbbbbbbbbbbbb.md'] };
  const result = { query: '端口', hits: [{ ...hit, lesson }], count: 1, conflicts: [conflict], partial: false, unavailable: 0, untrusted: true };
  let value: unknown = result;
  const host = new MemoryToolsHost(env, turn, join(env, 'task'), {
    binary, deadlineUnixMs: Date.now() + 5000, manage: async () => value,
  });
  const search = () => host.invoke(frame(randomUUID(), { query: '端口' }));
  const accepted = await search();
  assert.equal(accepted.is_error, false);
  assert.deepEqual(accepted.value.hits[0].lesson, lesson);
  assert.deepEqual(accepted.value.conflicts, [conflict]);
  assert.match(accepted.value.boundary, /Conflicting notes withheld/);
  assert.match(accepted.value.boundary, /Lessons are observations/);
  value = { ...result, hits: [], count: 0 };
  assert.equal((await search()).is_error, false);
  const rejected = async (change: object) => {
    value = { ...result, ...change };
    assert.equal((await search()).value.error, 'desk_memory_result_invalid');
  };
  for (const sources of [
    [own], [own, other, third, { ...other, task: digest('task-4') }], [other, third],
    [own, { ...other, task: own.task }], [own, { ...own, task: other.task }],
    [own, { ...other, task: 'task-2' }], [own, { ...other, path: '../other.md' }],
    [own, { ...other, path: `notes/n2-${sha}.md` }], [{ ...own, sha256: other.sha256 }, other],
  ]) await rejected({ hits: [{ ...hit, lesson: { ...lesson, sources } }] });
  for (const paths of [
    [conflict.paths[0]], [...conflict.paths, own.path], [...conflict.paths, other.path],
    ['../old.md', conflict.paths[0]], [conflict.paths[0], conflict.paths[0]],
  ]) await rejected({ conflicts: [{ ...conflict, paths }] });
  await rejected({ conflicts: Array(4).fill(conflict) });
  await rejected({ hits: [{ ...hit, lesson: { ...lesson, action: '大'.repeat(1400) } }] });
  const inconsistent = { ...hit, source: 'user_note', status: 'personal', path: other.path, sha256: digest('changed') };
  await rejected({ hits: [...result.hits, inconsistent], count: 2 });
});
