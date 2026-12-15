// Copyright (c) Ray Zhang. Console view model: routes, status wording, filters and web-submitted commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/admin/model.ts';
import { normalizeAccent, normalizeTheme, onAccent } from '../src/admin/theme.ts';
import { commandSchema } from '../src/contracts/protocol.ts';

const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
function device(patch: Partial<M.Device> = {}): M.Device {
  return { id, name: 'Lab-PC', platform: 'windows', version: '0.1.0', epoch: 1, last_seen: 1, revoked: 0, capabilities: ['command.run'], online: true, ...patch };
}

test('hash routes round-trip and fall back to the device list', () => {
  for (const route of [{ page: 'devices' }, { page: 'device', id }, { page: 'operations' }, { page: 'operation', id }, { page: 'stats' }, { page: 'downloads' }, { page: 'mcp' }, { page: 'settings' }, { page: 'desk', id: null }, { page: 'desk', id }] as M.Route[]) {
    assert.deepEqual(M.parseRoute(M.routeHash(route)), route);
  }
  assert.deepEqual(M.parseRoute(`#/devices/${id.toUpperCase()}`), { page: 'device', id });
  for (const hash of ['', '#', '#/unknown', '#/devices/not-a-uuid', '#/downloads/x']) assert.deepEqual(M.parseRoute(hash), { page: 'devices' });
  assert.equal(M.navSection({ page: 'operation', id }), 'operations');
});

test('device chat links open a new Desk conversation for the exact node', () => {
  const target: M.Route = { page: 'desk', id: null, deviceId: id };
  assert.equal(M.routeHash(target), `#/desk?device=${id}`);
  assert.deepEqual(M.parseRoute(M.routeHash(target)), target);
  assert.deepEqual(M.parseRoute(`#/desk?device=${id.toUpperCase()}`), target);
  assert.deepEqual(M.parseRoute('#/desk?device=invalid'), { page: 'devices' });
  assert.deepEqual(M.parseRoute(`#/desk/${id}?legacy=1`), { page: 'desk', id });
});

test('pairing alone is not online: devices wait for a real capability report', () => {
  assert.equal(M.deviceState(device({ capabilities: [], online: true })), 'waiting');
  assert.equal(M.deviceState(device()), 'online');
  assert.equal(M.deviceState(device({ online: false })), 'offline');
  assert.equal(M.deviceState(device({ revoked: 1 })), 'revoked');
  const list = [device(), device({ id: 'b', name: 'Spare', online: false }), device({ id: 'c', name: 'New', capabilities: [] })];
  assert.deepEqual(M.filterDevices(list, 'offline', '').map(d => d.name), ['Spare']);
  assert.deepEqual(M.filterDevices(list, 'all', 'lab').map(d => d.name), ['Lab-PC']);
  assert.deepEqual(M.filterDevices(list, 'waiting', ' NEW ').map(d => d.name), ['New']);
});

test('device labels distinguish exact duplicate names, expanding a colliding ID prefix', () => {
  const primary = device();
  const second = device({ id: 'abcd1234-d9cb-469f-a165-70867728950e', online: false });
  const near = device({ id: '0f8fad5b-f9cb-469f-a165-70867728950e', revoked: 1 });
  const differentName = device({ id: '0f8fad5b-b9cb-469f-a165-70867728950e', name: 'lab-pc' });
  assert.equal(M.deviceDisplayLabel(primary, [primary, differentName]), 'Lab-PC');
  assert.equal(M.deviceDisplayLabel(primary, [primary, second]), 'Lab-PC · 0f8fad5b');
  assert.deepEqual([primary, second, near, differentName].map(node => M.deviceDisplayLabel(node, [primary, second, near, differentName])), [
    'Lab-PC · 0f8fad5b-d',
    'Lab-PC · abcd1234',
    'Lab-PC · 0f8fad5b-f',
    'lab-pc',
  ]);
});

test('device aliases keep original search, duplicate IDs and independent management filters', () => {
  const first = M.displayDevice(device({ alias: '实验台', pinned: 1, disabled: 1 }));
  const second = M.displayDevice(device({ id: 'second', name: '实验台', online: false }));
  const removed = device({ id: 'old', revoked: 1, removed: 1 });
  const list = [first, second, removed];
  assert.equal(M.deviceDisplayLabel(first, list), '实验台 · 0f8fad5b');
  assert.deepEqual(M.filterDevices(list, 'all', 'Lab-PC'), [first]);
  assert.deepEqual(M.filterDevices(list, 'all', '实验台'), [first, second]);
  for (const key of ['online', 'disabled', 'pinned'] as const) assert.deepEqual(M.filterDevices(list, key, ''), [first]);
  assert.deepEqual(M.filterDevices(list, 'revoked', ''), []);
  assert.deepEqual(M.filterDevices(list, 'removed', ''), [removed]);
});

test('operation filters keep unknown results under attention, not done', () => {
  const op = (execution: string, delivery = 'acknowledged'): M.OperationSummary => ({ id: `${execution}-${delivery}`, node_id: id, request_id: 'r', kind: 'command.run', delivery, execution, cancel_requested: 0, created_at: 1, updated_at: 1 });
  const ops = [op('running', 'claimed'), op('succeeded'), op('unknown'), op('not_observed', 'uncertain'), op('cancelled', 'cancelled')];
  assert.deepEqual(M.filterOperations(ops, 'attention', '', () => '').map(o => o.id), ['unknown-acknowledged', 'not_observed-uncertain']);
  assert.deepEqual(M.filterOperations(ops, 'done', '', () => '').map(o => o.id), ['succeeded-acknowledged', 'cancelled-cancelled']);
  assert.deepEqual(M.filterOperations(ops, 'active', '', () => '').map(o => o.id), ['running-claimed', 'not_observed-uncertain']);
  assert.equal(M.filterOperations(ops, 'all', '运行命令', () => '').length, 5);
  assert.equal(M.filterOperations(ops, 'all', 'lab', () => 'Lab-PC').length, 5);
  const track = M.operationTrack({ delivery: 'claimed', execution: 'not_observed', cancel_requested: 1 });
  assert.deepEqual(track.map(s => s.value), ['已投递', '尚未观察到', '未开始', '已请求取消，等设备回执']);
  assert.equal(M.operationTrack({ delivery: 'acknowledged', execution: 'unknown', cancel_requested: 0 })[3].tone, 'warn');
});

test('web commands pass the real protocol schema and reject invalid input before submit', () => {
  const caps = ['command.run', 'directory.list', 'file.read', 'file.read.artifact', 'file.write', 'desktop.describe', 'ssh.status', 'agent.delegate'];
  assert.deepEqual(M.availableKinds(caps), ['command.run', 'directory.list', 'file.read', 'file.write', 'desktop.describe', 'ssh.status']);
  const samples: [M.WebKind, Record<string, string>][] = [
    ['command.run', { command: 'hostname', cwd: '', timeout: '30' }], ['directory.list', { path: 'C:\\' }], ['file.read', { path: 'C:\\a.txt' }],
    ['file.write', { path: 'C:\\a.txt', content: '你好 Reach' }], ['desktop.describe', {}], ['ssh.status', {}],
  ];
  for (const [kind, fields] of samples) assert.ok(commandSchema.safeParse(M.buildCommand(kind, fields, caps)).success, kind);
  assert.deepEqual(M.buildCommand('command.run', { command: 'hostname', timeout: '30' }, caps), { kind: 'command.run', command: 'hostname', timeoutMs: 30000 });
  assert.equal(M.buildCommand('file.read', { path: 'a' }, caps).resultFormat, 'artifact');
  assert.equal(M.buildCommand('file.read', { path: 'a' }, ['file.read']).resultFormat, undefined, '未声明产物能力时不请求产物格式');
  const written = M.buildCommand('file.write', { path: 'a', content: '你好 Reach' }, caps);
  assert.equal(Buffer.from(String(written.contentBase64), 'base64').toString('utf8'), '你好 Reach');
  assert.throws(() => M.buildCommand('command.run', { command: '  ' }, caps), /请填写命令/);
  assert.throws(() => M.buildCommand('command.run', { command: 'x', timeout: '0' }, caps), /超时/);
  assert.throws(() => M.buildCommand('file.read', { path: 'a', length: '2000000' }, caps), /读取长度/);
  assert.throws(() => M.buildCommand('file.write', { path: 'a', content: 'x'.repeat(1_048_577) }, caps), /1 MiB/);
  assert.equal(M.commandSummary({ kind: 'file.write', path: 'C:\\a.txt', contentBase64: 'AAAA' }), '写入文件 · C:\\a.txt');
});

test('heartbeat shows requested and effective separately', () => {
  const view = M.heartbeatView(device({ effectiveHeartbeatSeconds: 60, effectiveConfigVersion: 2, lastHeartbeatAt: 5, desiredConfig: { requestId: id, targetVersion: 3, heartbeatIntervalSeconds: 300, status: 'rejected', createdAt: 1, settledAt: 2, receipt: { error: 'interval rejected' } } }));
  assert.equal(view.effectiveSeconds, 60); assert.equal(view.requested?.seconds, 300); assert.equal(view.requested?.label, '设备未采用'); assert.equal(view.requested?.error, 'interval rejected');
  assert.equal(M.heartbeatView(device()).requested, null);
  assert.equal(M.parseHeartbeatSeconds(' 120 '), 120);
  for (const bad of ['29', '3601', '1.5', 'abc']) assert.throws(() => M.parseHeartbeatSeconds(bad));
});

test('time wording, notifications merge and pairing command', () => {
  const now = new Date(2026, 10, 24, 15, 0).getTime();
  assert.equal(M.formatTime(new Date(2026, 10, 24, 9, 5).getTime(), now), '今天 09:05');
  assert.equal(M.formatTime(new Date(2026, 10, 23, 23, 0).getTime(), now), '昨天 23:00');
  assert.equal(M.formatTime(new Date(2026, 2, 3, 8, 0).getTime(), now), '3月3日 08:00');
  assert.equal(M.formatTime(new Date(2025, 2, 3, 8, 0).getTime(), now), '2025年3月3日 08:00');
  assert.equal(M.formatTime(null, now), '尚无记录');
  const event = (sequence: number, patch: Partial<M.DeviceEvent> = {}): M.DeviceEvent => ({ sequence, nodeId: id, nodeName: 'Lab-PC', epoch: 1, kind: 'first_online', offlineSince: null, at: now, read: false, ...patch });
  assert.deepEqual(M.mergeEvents([event(2), event(1)], [event(2, { read: true }), event(3)]).map(e => [e.sequence, e.read]), [[1, false], [2, true], [3, false]]);
  assert.equal(M.mergeEvents([], [event(1), event(2), event(3)], 2).length, 2);
  assert.equal(M.eventTitle(event(1)), 'Lab-PC 首次上线');
  assert.equal(M.eventTitle(event(1, { epoch: 2 })), 'Lab-PC 重新配对后上线');
  assert.match(M.eventDetail(event(1, { kind: 'reconnected', offlineSince: now - 600_000 }), now), /离线约 10 分钟/);
  assert.equal(M.serverBase('https://nmrkit.ciqtek.com/reach/#/devices'), 'https://nmrkit.ciqtek.com/reach');
  assert.equal(M.serverBase('http://127.0.0.1:18910/'), 'http://127.0.0.1:18910');
  assert.equal(M.pairCommand('https://nmrkit.ciqtek.com/reach', 'ABCD-1234', false), 'ryreach pair ABCD-1234 --server https://nmrkit.ciqtek.com/reach');
});

test('appearance preferences only accept known values', () => {
  assert.equal(normalizeAccent('#ABCDEF'), '#abcdef');
  for (const bad of ['red', '#abc', 'url(x)', null]) assert.equal(normalizeAccent(bad), null);
  assert.equal(onAccent('#f6d454'), '#1f1f22'); assert.equal(onAccent('#2a2a8a'), '#ffffff');
  assert.equal(normalizeTheme('dark'), 'dark'); assert.equal(normalizeTheme('light'), 'light'); assert.equal(normalizeTheme('neon'), 'system');
});

test('an original command maps back into the web form for a new operation', () => {
  const caps = ['command.run', 'file.write', 'file.read', 'file.read.artifact'];
  for (const [kind, fields] of [['command.run', { command: 'hostname', cwd: 'C:\\', timeout: '30' }], ['file.write', { path: 'a.txt', content: '你好' }], ['file.read', { path: 'a', length: '100' }]] as [M.WebKind, Record<string, string>][]) {
    const built = M.buildCommand(kind, fields, caps);
    const back = M.commandToFields(built)!;
    assert.equal(back.kind, kind);
    assert.deepEqual(M.buildCommand(back.kind, back.fields, caps), built, kind);
  }
  assert.equal(M.commandToFields({ kind: 'agent.delegate' }), null, '网页表单不覆盖的命令不提供模板');
  assert.equal(M.commandToFields({ kind: 'file.write', path: 'a', contentBase64: '/w==' }), null, '非 UTF-8 内容不能放回文本框');
  assert.equal(M.percent(2 / 3), '66.7%'); assert.equal(M.percent(null), '—');
  assert.equal(M.formatMs(850), '850 毫秒'); assert.equal(M.formatMs(2500), '2.5 秒'); assert.equal(M.shortDate('2026-11-05'), '11/5');
});

test('model setting state separates saved, tested, enabled and running', () => {
  const base: M.ModelSettingView = { purpose: 'desk', saved: null, test: null, enabled: null, running: null, restartRequired: false };
  const saved = { endpoint: 'https://m.example/v1', model: 'm', providerId: null, providerName: null, tokenConfigured: true, generation: 2, source: 'web', savedAt: 1 };
  const enabled = { endpoint: saved.endpoint, model: 'm', generation: 2, enabledAt: 1 };
  const running = { generation: 2, source: 'settings' as const, endpoint: saved.endpoint, model: 'm' };
  assert.equal(M.modelSettingState(base).label, '未配置');
  assert.equal(M.modelSettingState({ ...base, saved }).label, '已保存，待测试');
  const passed = { generation: 2, ok: true, at: 1, message: 'ok', latencyMs: 5 };
  assert.equal(M.modelSettingState({ ...base, saved, test: { ...passed, ok: false } }).tone, 'bad');
  assert.equal(M.modelSettingState({ ...base, saved, test: { ...passed, generation: 1 } }).label, '已保存，待测试', '旧版本的测试结果不算数');
  assert.equal(M.canEnableModel({ ...base, saved, test: passed }), true);
  assert.equal(M.canEnableModel({ ...base, saved, test: passed, enabled }), false, '当前版本已启用');
  assert.equal(M.modelSettingState({ ...base, saved, test: passed, enabled, restartRequired: true }).label, '已启用，未在运行');
  assert.equal(M.modelSettingState({ ...base, saved, test: passed, enabled, running }).label, '运行中');
  assert.equal(M.modelSettingState({ ...base, saved: { ...saved, generation: 3 }, test: passed, enabled, running }).label, '有修改，待测试');
  assert.equal(M.modelSettingState({ ...base, saved, enabled, running: { ...running, generation: null, error: 'bad' } }).tone, 'bad');
});

test('token counts are abbreviated for context and output limits', () => {
  assert.equal(M.formatTokens(1_000_000), '1M');
  assert.equal(M.formatTokens(131072), '128K');
  assert.equal(M.formatTokens(8192), '8K');
  assert.equal(M.formatTokens(1_500_000), '1.5M');
  assert.equal(M.formatTokens(512), '512');
});

test('operation kinds map to their own icons with a safe fallback', () => {
  assert.equal(M.kindIcon('command.run'), 'terminal');
  assert.equal(M.kindIcon('directory.list'), 'folder');
  assert.equal(M.kindIcon('file.read'), 'file');
  assert.equal(M.kindIcon('file.write'), 'file-edit');
  assert.equal(M.kindIcon('desktop.describe'), 'screen');
  assert.equal(M.kindIcon('ssh.status'), 'lock');
  assert.equal(M.kindIcon('agent.delegate'), 'sparkle');
  assert.equal(M.kindIcon('something.new'), 'terminal');
});

test('desk route keeps the conversation id and ignores malformed ids', () => {
  assert.deepEqual(M.parseRoute('#/desk'), { page: 'desk', id: null });
  assert.deepEqual(M.parseRoute('#/desk/3F2A0B1C-0000-4000-8000-000000000001'), { page: 'desk', id: '3f2a0b1c-0000-4000-8000-000000000001' });
  assert.deepEqual(M.parseRoute('#/desk/not-an-id'), { page: 'desk', id: null });
  assert.equal(M.navSection({ page: 'desk', id: null }), 'desk');
});

test('post-install configuration, pairing, and archive extraction commands include exact server URL and dev flag', () => {
  assert.equal(M.isDevelopmentServer('http://127.0.0.1:18921'), true);
  assert.equal(M.isDevelopmentServer('http://localhost:18921'), true);
  assert.equal(M.isDevelopmentServer('http://[::1]:18921'), true);
  assert.equal(M.isDevelopmentServer('https://nmrkit.ciqtek.com/reach'), false);
  assert.equal(M.isDevelopmentServer('not-a-url'), false);

  assert.equal(M.configServerCommand('https://nmrkit.ciqtek.com/reach', false), 'ryreach config set server-url https://nmrkit.ciqtek.com/reach');
  assert.equal(M.configServerCommand('http://127.0.0.1:18921', true, './ryreach'), './ryreach config set server-url http://127.0.0.1:18921 --development');
  assert.equal(M.pairCommand('https://nmrkit.ciqtek.com/reach', '482910', false), 'ryreach pair 482910 --server https://nmrkit.ciqtek.com/reach');
  assert.equal(M.pairCommand('http://127.0.0.1:18921', '<配对码>', true, './ryreach'), './ryreach pair <配对码> --server http://127.0.0.1:18921 --development');
  assert.equal(M.archiveExtractCommand('reach-worker-arm64.tar.gz'), 'tar -xzf reach-worker-arm64.tar.gz');
  assert.equal(M.archiveExtractCommand('reach-worker-x64.tgz'), 'tar -xzf reach-worker-x64.tgz');
  assert.equal(M.archiveExtractCommand('reach-worker-x64.zip'), 'unzip reach-worker-x64.zip');
  assert.equal(M.archiveExtractCommand('Reach-Setup.exe'), null);
});

test('multi-platform download helpers detect client OS, classify legacy assets and pick recommendations', () => {
  assert.deepEqual(M.detectClientPlatform('Mozilla/5.0 (Macintosh; ARM64 Mac OS X 14_0)', 'MacIntel'), { os: 'macos', arch: 'arm64' });
  assert.deepEqual(M.detectClientPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32'), { os: 'windows', arch: 'x64' });
  assert.deepEqual(M.detectClientPlatform('Mozilla/5.0 (X11; Linux aarch64)', 'Linux aarch64'), { os: 'linux', arch: 'arm64' });
  assert.equal(M.assetOs({ name: 'Reach-Setup.exe' }), 'windows');
  assert.equal(M.assetOs({ name: 'Reach-0.2.0.dmg' }), 'macos');
  assert.equal(M.assetOs({ name: 'reach-0.2.0-linux.tar.gz' }), 'linux');
  assert.equal(M.assetOs({ os: 'macos', name: 'reach-cli.tar.gz' }), 'macos');
  assert.equal(M.assetFormat({ name: 'reach-0.2.0.tar.gz' }), '.tar.gz');
  assert.equal(M.assetFormat({ name: 'Reach-0.2.0.AppImage' }), '.AppImage');
  assert.equal(M.verifyCommand({ name: 'Reach-Setup.exe' }), 'Get-FileHash .\\Reach-Setup.exe -Algorithm SHA256');
  assert.equal(M.verifyCommand({ os: 'macos', name: 'Reach.dmg' }), 'shasum -a 256 Reach.dmg');
  assert.equal(M.verifyCommand({ os: 'linux', name: 'reach.tar.gz' }), 'sha256sum reach.tar.gz');
  const macArm: M.ReleaseAsset = { name: 'reach-worker-arm64.tar.gz', kind: 'node', os: 'macos', arch: 'arm64', bytes: 100, sha256: 'a'.repeat(64), signed: false, sources: [{ kind: 'github', url: 'https://github.com/example/a.tar.gz' }] };
  const macNodeX64: M.ReleaseAsset = { ...macArm, name: 'reach-worker-x64.tar.gz', arch: 'x64' };
  const winAgentX64: M.ReleaseAsset = { ...macArm, name: 'Reach-Setup.exe', kind: 'agent', os: 'windows', arch: 'x64' };
  const winNodeX64: M.ReleaseAsset = { ...macArm, name: 'Reach-Node-Setup.exe', kind: 'node', os: 'windows', arch: 'x64' };
  assert.equal(M.pickRecommendedAsset([macNodeX64, macArm], 'arm64')?.name, 'reach-worker-arm64.tar.gz');
  assert.equal(M.pickRecommendedAsset([winNodeX64, winAgentX64], 'x64')?.name, 'Reach-Setup.exe');
});

test('paginationModel computes totalPages, clamps bounds, and collapses middle ranges', () => {
  assert.deepEqual(M.paginationModel(0, 1, 20), { current: 1, totalPages: 1, items: [1] });
  assert.deepEqual(M.paginationModel(120, 0, 20), { current: 1, totalPages: 6, items: [1, 2, 3, 4, 5, 6] });
  assert.deepEqual(M.paginationModel(120, 99, 20), { current: 6, totalPages: 6, items: [1, 2, 3, 4, 5, 6] });
  assert.deepEqual(M.paginationModel(250, 1, 20), { current: 1, totalPages: 13, items: [1, 2, 'ellipsis', 13] });
  assert.deepEqual(M.paginationModel(250, 6, 20), { current: 6, totalPages: 13, items: [1, 'ellipsis', 5, 6, 7, 'ellipsis', 13] });
  assert.deepEqual(M.paginationModel(250, 12, 20), { current: 12, totalPages: 13, items: [1, 'ellipsis', 11, 12, 13] });
});
