// Copyright (c) Ray Zhang. Local Reach MCP PIN authorization regression tests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { ApiError, loadConfig, saveConfig } from '../src/controller/client.ts';
import { serveMcp } from '../src/controller/mcp.ts';
import { openPinAuthorization } from '../src/controller/pin-authorization.ts';

const fixturePin = '67439186';
const unopenedOrigin = 'https://reach.example.invalid/reach';

function postPin(url: string, pin: string, origin: string | null = new URL(url).origin) {
  return fetch(url, {
    method: 'POST',
    headers: origin === null ? {} : { origin },
    body: new URLSearchParams({ pin }),
    signal: AbortSignal.timeout(2000),
  });
}

test('PIN authorization page accepts only the original loopback URL and same-origin form', { timeout: 8000 }, async () => {
  let pageUrl = '';
  const inputs: string[] = [];
  const authorization = await openPinAuthorization({
    server: unopenedOrigin,
    submitPin: async pin => { inputs.push(pin); },
    openBrowser: async url => { pageUrl = url; },
  });
  try {
    const local = new URL(pageUrl);
    assert.equal(local.hostname, '127.0.0.1');
    assert.equal(local.protocol, 'http:');
    assert.ok(local.port);
    assert.equal(local.search, '');
    assert.equal(local.hash, '');

    const page = await fetch(pageUrl);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /reach\.example\.invalid/);
    assert.match(html, /name="pin"/);
    assert.match(html, /type="password"/);
    assert.doesNotMatch(html, new RegExp(fixturePin));
    assert.match(page.headers.get('cache-control') ?? '', /no-store/);
    assert.match(page.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(page.headers.get('referrer-policy'), 'same-origin');

    const wrongPath = await postPin(new URL('/expired-link', local).href, fixturePin);
    assert.equal(wrongPath.status, 404);
    await wrongPath.arrayBuffer();
    for (const origin of ['https://unrelated.example.invalid', null]) {
      const rejected = await postPin(pageUrl, fixturePin, origin);
      assert.equal(rejected.status, 403);
      await rejected.arrayBuffer();
    }
    assert.deepEqual(inputs, []);

    const success = await postPin(pageUrl, fixturePin);
    assert.equal(success.status, 200);
    assert.doesNotMatch(await success.text(), new RegExp(fixturePin));
    assert.equal(await authorization.completed, true);
    assert.deepEqual(inputs, [fixturePin]);
    await assert.rejects(fetch(pageUrl, { signal: AbortSignal.timeout(2000) }));
  } finally { authorization.close(); }
});

test('an invalid PIN leaves the authorization page usable without echoing the submitted value', { timeout: 8000 }, async () => {
  const wrongPin = '98572146';
  let pageUrl = '';
  const authorization = await openPinAuthorization({
    server: unopenedOrigin,
    submitPin: async pin => {
      if (pin !== fixturePin) throw new ApiError(401, 'invalid_pin');
    },
    openBrowser: async url => { pageUrl = url; },
  });
  try {
    const rejected = await postPin(pageUrl, wrongPin);
    assert.equal(rejected.status, 401);
    const retry = await rejected.text();
    assert.match(retry, /name="pin"/);
    assert.doesNotMatch(retry, new RegExp(wrongPin));

    const success = await postPin(pageUrl, fixturePin);
    assert.equal(success.status, 200);
    await success.arrayBuffer();
    assert.equal(await authorization.completed, true);
  } finally { authorization.close(); }
});

test('authorization expiry and browser launch failure both close the private listener', { timeout: 8000 }, async () => {
  let expiredUrl = '';
  const expired = await openPinAuthorization({
    server: unopenedOrigin,
    submitPin: async () => assert.fail('expired PIN must not be submitted'),
    openBrowser: async url => { expiredUrl = url; },
    timeoutMs: 40,
  });
  try {
    assert.equal(await expired.completed, false);
    await assert.rejects(fetch(expiredUrl, { signal: AbortSignal.timeout(2000) }));
  } finally { expired.close(); }

  let launchFailureUrl = '';
  await assert.rejects(openPinAuthorization({
    server: unopenedOrigin,
    submitPin: async () => assert.fail('failed launch must not accept a PIN'),
    openBrowser: async url => {
      launchFailureUrl = url;
      throw new Error('fixture launcher unavailable');
    },
  }));
  assert.ok(launchFailureUrl);
  await assert.rejects(fetch(launchFailureUrl, { signal: AbortSignal.timeout(2000) }));
});

test('closing a page stops new PIN submissions and lets the accepted submission settle', { timeout: 8000 }, async () => {
  let pageUrl = '';
  let submissions = 0;
  let signalStarted!: () => void;
  let finishVerification!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const upstream = new Promise<void>(resolve => { finishVerification = resolve; });
  const authorization = await openPinAuthorization({
    server: unopenedOrigin,
    submitPin: async () => {
      submissions++;
      signalStarted();
      await upstream;
    },
    openBrowser: async url => { pageUrl = url; },
  });
  const accepted = postPin(pageUrl, fixturePin);
  try {
    await Promise.race([started, accepted.then(() => assert.fail('PIN did not reach the verifier'))]);
    authorization.close();
    const late = await postPin(pageUrl, fixturePin);
    assert.equal(late.status, 410);
    await late.arrayBuffer();
    assert.equal(submissions, 1);

    finishVerification();
    const result = await accepted;
    assert.equal(result.status, 200);
    await result.arrayBuffer();
    assert.equal(await authorization.completed, true);
  } finally {
    finishVerification();
    authorization.close();
    await accepted.catch(() => {});
  }
});

test('Reach MCP opens one authorization page, then uses the new token without replaying requests', { timeout: 12000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'reach-mcp-pin-test-'));
  const oldToken = 'expired-session-token-for-tests-only';
  const newToken = 'authorized-session-token-for-tests-only';
  const nodeId = randomUUID();
  const arrivals: { method: string | undefined; url: string | undefined; authenticated: boolean }[] = [];
  const runtime = { nodeId, online: true, effectiveHeartbeatSeconds: 60 };
  const reach = createServer(async (request, response) => {
    const authenticated = request.headers.authorization === `Bearer ${newToken}`;
    arrivals.push({ method: request.method, url: request.url, authenticated });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/v1/auth/pin' && request.method === 'POST') {
      const chunks: Uint8Array[] = [];
      for await (const chunk of request) chunks.push(chunk);
      if (Buffer.concat(chunks).toString() === JSON.stringify({ pin: fixturePin })) {
        response.end(JSON.stringify({ token: newToken }));
      } else {
        response.writeHead(401).end(JSON.stringify({ error: { code: 'invalid_pin' } }));
      }
    } else if (!authenticated) {
      response.writeHead(401).end(JSON.stringify({ error: { code: 'authentication_required' } }));
    } else {
      response.end(JSON.stringify(runtime));
    }
  });
  reach.listen(0, '127.0.0.1');
  await once(reach, 'listening');
  const address = reach.address();
  assert.ok(address && typeof address !== 'string');
  const server = `http://127.0.0.1:${address.port}`;
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  const opened: string[] = [];
  let mcp: Promise<void> | undefined;
  let sequence = 0;
  async function call(name: string, args: object) {
    const id = ++sequence;
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    const next = await replies.next();
    assert.ok(!next.done);
    const reply = JSON.parse(next.value);
    assert.equal(reply.id, id);
    return reply.result;
  }
  try {
    saveConfig({ server, token: oldToken, development: true }, directory);
    mcp = serveMcp({
      directory,
      openBrowser: async url => { opened.push(url); },
      authorizationTimeoutMs: 5000,
    }, input, output);

    const expired = await call('reach_node_runtime', { nodeId });
    assert.equal(expired.isError, true);
    assert.equal(expired.structuredContent.code, 'authorization_required');
    assert.equal(expired.structuredContent.browserOpened, true);
    assert.equal(opened.length, 1);

    const mutation = await call('reach_submit', {
      requestId: randomUUID(),
      nodeId,
      command: { kind: 'command.run', command: 'fixture-only', timeoutMs: 1000 },
    });
    assert.equal(mutation.isError, true);
    assert.equal(mutation.structuredContent.code, 'authorization_required');
    assert.equal(opened.length, 1);

    const approved = await postPin(opened[0], fixturePin);
    assert.equal(approved.status, 200);
    await approved.arrayBuffer();
    assert.equal(loadConfig(directory).token, newToken);
    assert.equal(arrivals.filter(receipt => receipt.authenticated).length, 0);

    const read = await call('reach_node_runtime', { nodeId });
    assert.notEqual(read.isError, true);
    assert.deepEqual(JSON.parse(read.content[0].text), runtime);
    const authenticated = arrivals.filter(receipt => receipt.authenticated);
    assert.deepEqual(authenticated, [{ method: 'GET', url: `/api/v1/nodes/${nodeId}/runtime`, authenticated: true }]);
    assert.equal(opened.length, 1);

    await t.test('a changed session file cannot redirect the active MCP or its pending PIN page', async () => {
      saveConfig({ server, token: oldToken, development: true }, directory);
      const expiredAgain = await call('reach_node_runtime', { nodeId });
      assert.equal(expiredAgain.structuredContent.code, 'authorization_required');
      assert.equal(opened.length, 2);
      const originalRequests = arrivals.length;
      let replacementRequests = 0;
      const replacement = createServer((_, response) => {
        replacementRequests++;
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
      replacement.listen(0, '127.0.0.1');
      await once(replacement, 'listening');
      try {
        const address = replacement.address();
        assert.ok(address && typeof address !== 'string');
        const replacementConfig = { server: `http://127.0.0.1:${address.port}`, token: newToken, development: true };
        saveConfig(replacementConfig, directory);

        const redirected = await call('reach_node_runtime', { nodeId });
        assert.equal(redirected.isError, true);
        assert.match(redirected.content[0].text, /different server/);

        const stalePage = await postPin(opened[1], fixturePin);
        assert.equal(stalePage.status, 502);
        await stalePage.arrayBuffer();
        assert.deepEqual(loadConfig(directory), replacementConfig);
        assert.equal(arrivals.length, originalRequests);
        assert.equal(replacementRequests, 0);
        assert.equal(opened.length, 2);
      } finally {
        const closed = once(replacement, 'close');
        replacement.close();
        replacement.closeAllConnections();
        await closed;
      }
    });
  } finally {
    input.end();
    await mcp;
    lines.close();
    output.destroy();
    const closed = once(reach, 'close');
    reach.close();
    reach.closeAllConnections();
    await closed;
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('reach-mcp-pin-test-'));
    rmSync(directory, { recursive: true, force: true });
  }
});
