import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../local-server/store.mjs';
import { CxyonlyClient } from '../local-server/cxyonly-client.mjs';
import { serviceFixture } from './runtime-fixture.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function tempStore(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'daguan-qr-test-'));
  t.after(async () => {
    const resolved = path.resolve(root);
    if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith('daguan-qr-test-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  });
  return createStore(root);
}

test('微信扫码登录：抓取官方二维码转为 data URL、保管 poll_token 并在扫码后自动换取 Token', async t => {
  const store = await tempStore(t);
  let qrState = 'pending';
  const seenPollHeaders = [];

  const mockFetch = async (url, options = {}) => {
    const href = String(url);
    if (href.endsWith('/api/auth/wechat-qr/sessions') && options.method === 'POST') {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          session_id: 'sess_abc_123',
          poll_token: 'secret_poll_token',
          qr_image_url: 'https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=demo',
          expires_at: new Date(Date.now() + 120_000).toISOString(),
          poll_interval_ms: 1200,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (href.startsWith('https://mp.weixin.qq.com/cgi-bin/showqrcode')) {
      return new Response(TINY_PNG, { status: 200, headers: { 'Content-Type': 'image/jpg' } });
    }
    if (href.endsWith('/api/auth/wechat-qr/sessions/sess_abc_123') && (!options.method || options.method === 'GET')) {
      seenPollHeaders.push(options.headers?.['X-WeChat-QR-Poll-Token']);
      return new Response(JSON.stringify({
        code: 0,
        data: { status: qrState, expires_at: new Date(Date.now() + 100_000).toISOString() },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (href.endsWith('/api/auth/wechat-qr/sessions/sess_abc_123/consume') && options.method === 'POST') {
      seenPollHeaders.push(options.headers?.['X-WeChat-QR-Poll-Token']);
      return new Response(JSON.stringify({
        code: 0,
        data: { access_token: 'wx-bearer-token', csrf_token: 'wx-csrf', user: { id: 42, username: 'wx_user', role: 'student' } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (href.endsWith('/api/auth/me')) {
      assert.equal(options.headers?.Authorization, 'Bearer wx-bearer-token');
      return new Response(JSON.stringify({
        code: 0,
        data: { id: 42, username: 'wx_user', token: 'must-redact' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error(`unexpected URL: ${href}`);
  };

  const client = new CxyonlyClient({ store, fetchImpl: mockFetch });
  const created = await client.createQrSession();
  assert.equal(created.sessionId, 'sess_abc_123');
  assert.equal(created.pollToken, undefined, 'poll_token must never leak to caller');
  assert.match(created.qrImageDataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(created.pollIntervalMs, 1200);

  const pending = await client.pollQrSession('sess_abc_123');
  assert.equal(pending.status, 'pending');

  qrState = 'scanned';
  const done = await client.pollQrSession('sess_abc_123');
  assert.equal(done.status, 'authenticated');
  assert.equal(done.profile.username, 'wx_user');
  assert.equal(done.profile.token, undefined);
  assert.deepEqual(seenPollHeaders, ['secret_poll_token', 'secret_poll_token', 'secret_poll_token']);

  const saved = await store.readIntegration();
  assert.equal(saved.token, 'wx-bearer-token');
  assert.equal((await client.pollQrSession('sess_abc_123')).status, 'expired');
});

test('微信扫码登录拒绝不受信任的外部二维码图片地址', async t => {
  const store = await tempStore(t);
  const client = new CxyonlyClient({
    store,
    fetchImpl: async () => new Response(JSON.stringify({
      code: 0,
      data: {
        session_id: 'sess_bad',
        poll_token: 'tok',
        qr_image_url: 'https://evil.invalid/qr.png',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    }), { status: 200 }),
  });
  await assert.rejects(() => client.createQrSession(), /不受信任的二维码图片来源/);
});

test('HTTP 路由支持创建扫码会话、轮询扫码登录并完成状态查询', { timeout: 25000 }, async t => {
  let scanned = false;
  const upstream = http.createServer((req, res) => {
    if (req.url === '/qr.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.url === '/api/auth/wechat-qr/sessions' && req.method === 'POST') {
      const origin = `http://127.0.0.1:${upstream.address().port}`;
      res.end(JSON.stringify({
        code: 0,
        data: {
          session_id: 'http_qr_1',
          poll_token: 'poll_1',
          qr_image_url: `${origin}/qr.png`,
          expires_at: new Date(Date.now() + 90_000).toISOString(),
          poll_interval_ms: 800,
        },
      }));
      return;
    }
    if (req.url === '/api/auth/wechat-qr/sessions/http_qr_1' && req.method === 'GET') {
      res.end(JSON.stringify({ code: 0, data: { status: scanned ? 'scanned' : 'pending' } }));
      return;
    }
    if (req.url === '/api/auth/wechat-qr/sessions/http_qr_1/consume' && req.method === 'POST') {
      res.end(JSON.stringify({ code: 0, data: { access_token: 'qr-http-token', user: { id: 8, username: 'wx_http', role: 'user' } } }));
      return;
    }
    if (req.url === '/api/auth/me') {
      res.end(JSON.stringify({ code: 0, data: { id: 8, username: 'wx_http' } }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(() => resolve())));

  const { base } = await serviceFixture(t, {
    env: { DAGUAN_BASE_URL: `http://127.0.0.1:${upstream.address().port}` },
  });

  const session = await fetch(`${base}/api/integrations/cxyonly/qr/session`, { method: 'POST', body: '{}' }).then((r) => r.json());
  assert.equal(session.ok, true);
  assert.match(session.qrImageDataUrl, /^data:image\/png;base64,/);

  const firstPoll = await fetch(`${base}/api/integrations/cxyonly/qr/session/${session.sessionId}`).then((r) => r.json());
  assert.equal(firstPoll.status, 'pending');

  scanned = true;
  const secondPoll = await fetch(`${base}/api/integrations/cxyonly/qr/session/${session.sessionId}`).then((r) => r.json());
  assert.equal(secondPoll.status, 'authenticated');
  assert.equal(secondPoll.profile.username, 'wx_http');

  const status = await fetch(`${base}/api/integrations/cxyonly/status`).then((r) => r.json());
  assert.equal(status.authenticated, true);
  assert.equal(status.profile.username, 'wx_http');
});

test('新版与旧版界面均在一级导航、顶栏与首页突出展示官网同步与微信扫码入口', () => {
  const newHtml = fsSync.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const newApp = fsSync.readFileSync(new URL('../web/app-new.js', import.meta.url), 'utf8');
  const legacyHtml = fsSync.readFileSync(new URL('../web/legacy.html', import.meta.url), 'utf8');
  const legacyApp = fsSync.readFileSync(new URL('../web/app-legacy.js', import.meta.url), 'utf8');

  assert.match(newHtml, /id="btn-topbar-sync"/);
  assert.match(newHtml, /class="nav-item" data-view="sync"/);
  assert.match(newApp, /renderSyncCenter\(\)/);
  assert.match(newApp, /id="sync-qr-image"/);
  assert.match(newApp, /扫码登录大观园官网/);

  assert.match(legacyHtml, /id="btn-topbar-online-sync"/);
  assert.match(legacyHtml, /id="nav-sync"[^>]*>[\s\S]*官网同步/);
  assert.match(legacyHtml, /id="setup-qr-image"/);
  assert.match(legacyApp, /id="legacy-qr-image"/);
});
