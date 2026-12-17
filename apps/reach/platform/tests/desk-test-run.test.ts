// Copyright (c) Ray Zhang. Exercise the real pinning code with inert test bytes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinRuntime } from '../src/settlement.ts';
import { createDeskTestRun } from './desk-test-run.ts';

function sandbox(t: TestContext) {
  const work = mkdtempSync(join(tmpdir(), 'desk-cleanup-test-'));
  const binary = join(work, 'source');
  const keep = process.env.REACH_KEEP_TEST_RUNTIME;
  delete process.env.REACH_KEEP_TEST_RUNTIME;
  t.after(() => {
    if (keep !== undefined) process.env.REACH_KEEP_TEST_RUNTIME = keep;
    else delete process.env.REACH_KEEP_TEST_RUNTIME;
    rmSync(work, { recursive: true });
  });
  writeFileSync(binary, 'fixture');
  return { work, binary, run: () => createDeskTestRun('desk-cloud', binary, work) };
}

test('failed and concurrent Desk tests release only their own pins and keep evidence', t => {
  const { binary, run } = sandbox(t);
  const first = run(), other = run();
  const image = pinRuntime(binary, join(first.root, 'desk'));
  const active = pinRuntime(binary, join(other.root, 'desk'));
  const evidence = ['reach.sqlite', 'provider.jsonl', 'desk/runtime.json', 'desk/other.exe'];
  for (const name of evidence) writeFileSync(join(first.root, name), active.path);
  assert.throws(() => {
    try { throw Error('test failure'); } finally { first.releaseRuntime(); }
  }, /test failure/);
  assert.ok(!existsSync(image.path));
  for (const name of evidence) assert.equal(readFileSync(join(first.root, name), 'utf8'), active.path);
  assert.equal(readFileSync(active.path, 'utf8'), 'fixture');
  assert.equal(readFileSync(binary, 'utf8'), 'fixture');
  const replacement = pinRuntime(binary, join(first.root, 'desk'));
  first.releaseRuntime();
  assert.ok(existsSync(replacement.path));
  other.releaseRuntime();
  assert.ok(!existsSync(active.path));
});

test('child images survive restart until the final child exit is acknowledged', t => {
  const { binary, run } = sandbox(t);
  for (const state of ['process-desk', 'restart-desk'] as const) {
    const f = run(), path = join(f.root, state);
    const image = pinRuntime(binary, path);
    f.releaseRuntime();
    assert.ok(existsSync(image.path));
    assert.deepEqual(pinRuntime(binary, path), image);
    f.releaseRuntime(state);
    assert.ok(!existsSync(image.path));
  }
});

test('retain requested diagnostics, changed images, missing or replaced sources and links', t => {
  const { binary, work, run } = sandbox(t);
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const reason of ['keep', 'changed', 'replaced', 'missing', 'hardlink', 'junction']) {
    writeFileSync(binary, 'fixture');
    process.env.REACH_KEEP_TEST_RUNTIME = reason === 'keep' ? '1' : '0';
    const f = run(), state = join(f.root, 'desk');
    const image = pinRuntime(binary, reason === 'junction' ? join(work, 'outside') : state);
    if (reason === 'junction') symlinkSync(join(work, 'outside'), state, 'junction');
    if (reason === 'hardlink') linkSync(image.path, join(work, 'alias'));
    if (reason === 'changed') writeFileSync(image.path, 'unique result');
    if (reason === 'replaced') writeFileSync(binary, 'new version');
    if (reason === 'missing') rmSync(binary);
    f.releaseRuntime();
    assert.ok(existsSync(image.path), reason);
  }
  assert.equal(warnings.mock.callCount(), 5);
});

test('exit retries a locked copy but leaves a new pin at the same path alone', t => {
  const { work, binary } = sandbox(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    import { createDeskTestRun } from '${new URL('./desk-test-run.ts', import.meta.url).href}';
    import { pinRuntime } from '${new URL('../src/settlement.ts', import.meta.url).href}';
    const [work, binary] = process.argv.slice(1);
    const unlink = fs.unlinkSync;
    fs.unlinkSync = () => { throw Object.assign(Error('busy'), { code: 'EBUSY' }); };
    syncBuiltinESMExports();
    for (const action of ['retry', 'replace', 'active']) {
      const f = createDeskTestRun('desk-cloud', binary, work);
      const state = join(f.root, 'desk');
      const { path } = pinRuntime(binary, state);
      if (action !== 'active') f.releaseRuntime();
      if (action === 'replace') {
        fs.renameSync(path, path + '.old');
        pinRuntime(binary, state);
      }
      console.log(path);
    }
    fs.unlinkSync = unlink;
    syncBuiltinESMExports();
  `, work, binary], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  const paths = child.stdout.trim().split(/\r?\n/);
  assert.deepEqual(paths.map(path => existsSync(path)), [false, true, true]);
  assert.match(child.stderr, /runtime replaced while locked/);
});
