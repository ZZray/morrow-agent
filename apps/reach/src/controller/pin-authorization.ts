// Copyright (c) Ray Zhang. Local, interactive Reach Controller PIN authorization.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError } from './client.ts';

interface PinAuthorizationOptions {
  server: string;
  submitPin: (pin: string) => Promise<void>;
  openBrowser?: (url: string) => Promise<void>;
  timeoutMs?: number;
}

function openDefaultBrowser(url: string): Promise<void> {
  const [program, ...args] = process.platform === 'win32'
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  return new Promise((resolve, reject) => {
    execFile(program, args, { windowsHide: true, timeout: 10_000 }, error => {
      if (error) reject(new Error('Could not open the Reach authorization page in the default browser'));
      else resolve();
    });
  });
}

function sendPage(response: ServerResponse, status: number, serverLabel: string, message = '', formVisible = true) {
  const authorized = status === 200 && !formVisible;
  const heading = authorized ? '授权完成' : '授权 Reach MCP';
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    Connection: 'close',
  });
  response.end(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title>
<style>
  /* Reach console login tokens and proportions. This loopback page is self-contained. */
  :root {
    color-scheme: light;
    font: 14.5px/1.5 Outfit, "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif;
    --accent: #f6d454; --accent-ring: color-mix(in srgb, var(--accent) 55%, transparent);
    --backdrop: #a9adb5; --canvas: #eceeed; --glow: color-mix(in srgb, var(--accent) 42%, #fdfbf3);
    --solid: #fbfbf9; --well: rgba(31, 31, 34, 0.05);
    --text: #1f1f22; --text-2: #55555c; --ink: #232326; --ink-text: #f3f3f0;
    --rose-bg: #fadede; --rose-text: #b8403f; --green-bg: #e3f3da;
    --shadow: 0 30px 80px rgba(40, 44, 56, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.4);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      color-scheme: dark;
      --backdrop: #0a0a0b; --canvas: #18181b; --glow: color-mix(in srgb, var(--accent) 16%, #141416);
      --solid: #1d1d21; --well: rgba(255, 255, 255, 0.06);
      --text: #f1f1ee; --text-2: #c2c2c8; --ink: #ecebe6; --ink-text: #1f1f22;
      --rose-bg: rgba(228, 104, 108, 0.16); --rose-text: #f19a9d; --green-bg: rgba(108, 191, 90, 0.16);
      --shadow: 0 30px 80px rgba(0, 0, 0, 0.6), inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
  }
  * { box-sizing: border-box; }
  body { display: grid; place-items: center; min-height: 100vh; min-height: 100dvh; margin: 0; padding: 24px; background: var(--backdrop); color: var(--text); }
  main {
    display: grid; gap: 18px; width: min(440px, 100%); padding: 36px clamp(20px, 7.7vw, 34px) 30px; border-radius: 36px; box-shadow: var(--shadow);
    background: radial-gradient(75% 80% at 100% 100%, var(--glow) 0%, transparent 72%), radial-gradient(50% 55% at 100% 0%, color-mix(in srgb, var(--glow) 50%, transparent) 0%, transparent 72%), var(--canvas);
  }
  .brand { display: flex; align-items: center; gap: 10px; height: clamp(42px, 3.4vw, 48px); font-size: clamp(18px, 1.6vw, 22px); font-weight: 500; letter-spacing: -0.01em; }
  .brand svg { flex: none; width: 28px; height: 28px; }
  h1 { margin: 0; font-size: clamp(28px, 7vw, 34px); font-weight: 300; line-height: 1.22; letter-spacing: -0.02em; }
  .site, footer { margin: 0; color: var(--text-2); font-size: 12px; overflow-wrap: anywhere; }
  .site { font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace; }
  footer { text-align: center; }
  form, .field { display: grid; gap: 14px; }
  .field { gap: 6px; color: var(--text-2); font-size: 12.5px; }
  input, button { width: 100%; min-width: 0; border: 0; font: inherit; }
  input { height: 56px; padding: 10px 16px 10px calc(16px + 0.5em); border-radius: 16px; background: var(--well); color: var(--text); text-align: center; font-size: clamp(18px, 5vw, 26px); letter-spacing: 0.5em; font-variant-numeric: tabular-nums; }
  input::placeholder { color: var(--text-2); }
  input:focus { background: var(--solid); outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
  button { height: 44px; border-radius: 999px; background: var(--ink); color: var(--ink-text); font-size: 13px; font-weight: 500; cursor: pointer; }
  button:hover { background: color-mix(in srgb, var(--ink) 86%, #fff); }
  button:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
  .notice { margin: 0; padding: 11px 18px; border-radius: 18px; background: var(--rose-bg); color: var(--rose-text); font-size: 13px; }
  .notice.ok { background: var(--green-bg); color: var(--text-2); }
</style>
<main aria-labelledby="heading">
  <div class="brand">
    <!-- Reach mark from assets/brand/reach.svg. -->
    <svg viewBox="0 0 256 256" aria-hidden="true">
      <defs><linearGradient id="reach-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#F3F6FA"/></linearGradient></defs>
      <rect x="1.5" y="1.5" width="253" height="253" rx="56" fill="url(#reach-tile)" stroke="#DCE2EB" stroke-width="3"/>
      <g fill="none" stroke-linecap="butt">
        <path d="M78,50 V206" stroke="#1F3A6B" stroke-width="36"/>
        <path d="M96,68 H134 A40,40 0 0 1 134,148 H96" stroke="#2F6BDB" stroke-width="36"/>
        <path d="M126,150 L164,188" stroke="#22AC38" stroke-width="36"/>
      </g>
      <rect x="168" y="172" width="38" height="38" fill="#FF8D35"/>
    </svg>
    <span>Reach</span>
  </div>
  <h1 id="heading">${heading}</h1>
  <p class="site" id="site">${serverLabel}</p>
  ${message ? `<p class="notice${authorized ? ' ok' : ''}" id="notice" role="${authorized ? 'status' : 'alert'}">${message}</p>` : ''}
  ${formVisible ? `<form method="post" autocomplete="off">
    <label class="field" for="pin">站点 PIN
      <input id="pin" name="pin" type="password" inputmode="numeric" placeholder="••••" pattern="[0-9]{4,12}" minlength="4" maxlength="12" aria-describedby="site${message ? ' notice' : ''}"${status === 400 || status === 401 ? ' aria-invalid="true"' : ''} required autofocus>
    </label>
    <button type="submit">授权</button>
  </form>
  <footer>连续输错 3 次会锁定 1 小时。</footer>` : ''}
</main>
</html>`);
}

export async function openPinAuthorization(options: PinAuthorizationOptions): Promise<{ completed: Promise<boolean>; close: () => void }> {
  const path = '/authorize/' + randomBytes(24).toString('hex');
  const serverLabel = options.server.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  let settle!: (authorized: boolean) => void;
  const completed = new Promise<boolean>(resolve => { settle = resolve; });
  let host: string;
  let origin: string;
  let expiry: NodeJS.Timeout;
  let closed = false;
  let expired = false;
  let submitting = false;

  function finish(authorized: boolean) {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    server.close();
    settle(authorized);
  }

  function close() {
    expired = true;
    // A PIN received before expiry is already being verified. Let that reply
    // settle the session while refusing any further submissions.
    if (!submitting) finish(false);
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.host !== host || (request.method === 'POST' && request.headers.origin !== origin)) {
      response.writeHead(403, { Connection: 'close' }).end();
      return;
    }
    if (request.url !== path || (request.method !== 'GET' && request.method !== 'POST')) {
      response.writeHead(404, { Connection: 'close' }).end();
      return;
    }
    if (closed || expired) {
      sendPage(response, 410, serverLabel, '本次授权已结束。请重新发起 Reach 请求。', false);
      return;
    }
    if (request.method === 'GET') {
      sendPage(response, 200, serverLabel);
      return;
    }
    if (request.headers['content-type']?.split(';', 1)[0] !== 'application/x-www-form-urlencoded') {
      response.writeHead(415, { Connection: 'close' }).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 512) {
        response.writeHead(413, { Connection: 'close' }).end();
        return;
      }
      chunks.push(chunk);
    }
    const pins = new URLSearchParams(Buffer.concat(chunks).toString('utf8')).getAll('pin');
    if (pins.length !== 1 || !/^[0-9]{4,12}$/.test(pins[0])) {
      sendPage(response, 400, serverLabel, '请输入 4 到 12 位数字。');
      return;
    }
    if (closed || expired || submitting) {
      sendPage(response, closed || expired ? 410 : 409, serverLabel,
        closed || expired ? '本次授权已结束。请重新发起 Reach 请求。' : '正在验证 PIN，请等待前一次提交的结果。', false);
      return;
    }
    submitting = true;
    try {
      await options.submitPin(pins[0]);
      sendPage(response, 200, serverLabel, '可以关闭此页面，返回原来的 Reach 请求。', false);
      finish(true);
    } catch (error) {
      if (expired) {
        sendPage(response, 410, serverLabel, '本次授权已结束。请重新发起 Reach 请求。', false);
      } else if (error instanceof ApiError && error.code === 'pin_locked') {
        sendPage(response, 429, serverLabel, '站点已锁定 PIN 登录。请等待解锁后重新发起请求。', false);
        finish(false);
      } else if (error instanceof ApiError && error.code === 'invalid_pin') {
        sendPage(response, 401, serverLabel, 'PIN 不正确，请核对后重试。');
      } else {
        sendPage(response, 502, serverLabel, '授权未完成。请检查站点和连接后重试。');
      }
    } finally {
      submitting = false;
      if (expired) finish(false);
    }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) response.writeHead(400, { Connection: 'close' }).end();
    });
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Reach authorization page has no loopback address');
  }
  host = `127.0.0.1:${address.port}`;
  origin = `http://${host}`;
  expiry = setTimeout(close, options.timeoutMs ?? 5 * 60_000);
  server.once('error', () => finish(false));
  try {
    await (options.openBrowser ?? openDefaultBrowser)(origin + path);
  } catch (error) {
    finish(false);
    throw error;
  }
  return { completed, close };
}
