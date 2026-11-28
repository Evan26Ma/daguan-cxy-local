import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { unusedHttpPort } from './http-fixture.mjs';
import { serviceFixture } from './runtime-fixture.mjs';

async function tempBundledRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'daguan-catalog-degrade-'));
  t.after(async () => {
    const resolved = path.resolve(root);
    if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith('daguan-catalog-degrade-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  });
  const dataDir = path.join(root, 'web', 'data');
  await fs.mkdir(dataDir, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(dataDir, 'manifest.json'), JSON.stringify({ version: 1, total: 2, shards: {} })),
    fs.writeFile(path.join(dataDir, 'id_index.json'), JSON.stringify({ '1': 'shards/高等数学.json', '2': 'shards/高等数学.json' })),
  ]);
  return root;
}

async function mockOfficialServer(t) {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.url === '/api/auth/login') {
      res.end(JSON.stringify({ token: 'fixture-token' }));
      return;
    }
    if (req.url === '/api/auth/me') {
      res.end(JSON.stringify({ id: 1, username: 'fixture-user' }));
      return;
    }
    if (req.url === '/api/questions/mastery-map') {
      res.end(JSON.stringify({
        data: {
          items: [{ question_id: 1, user_state: { mastery: 'mastered', updated_at: '2026-01-02T00:00:00Z' } }],
        },
      }));
      return;
    }
    if (req.url?.startsWith('/api/user/activity_calendar')) {
      res.end(JSON.stringify({ data: { '2026-01-02': 1 } }));
      return;
    }
    if (req.url === '/api/questions/user/last_study') {
      res.end(JSON.stringify({ has_record: false }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ detail: 'not found' }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

test('题库镜像不可用时同步预览不报错，降级使用本地题库完成官网差异检查', { timeout: 30000 }, async t => {
  const root = await tempBundledRoot(t);
  const closedPort = await unusedHttpPort();
  const officialUrl = await mockOfficialServer(t);
  const { base, output } = await serviceFixture(t, {
    env: {
      DAGUAN_ROOT_DIR: root,
      DAGUAN_BASE_URL: officialUrl,
      DAGUAN_CATALOG_SOURCE: `http://127.0.0.1:${closedPort}/daguan-math`,
    },
  });

  // 未登录时应直接走到官网登录校验，而不是被题库更新失败拦截。
  const unauthed = await fetch(base + '/api/integrations/cxyonly/reconcile/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  }).then(r => r.json());
  assert.equal(unauthed.ok, false);
  assert.match(String(unauthed.error), /尚未配置大观园登录/);
  assert.doesNotMatch(String(unauthed.error), /题库更新失败/);

  // 登录后只读检查正常返回 200，并在 catalog.refreshed.warning 提示镜像失败。
  const login = await fetch(base + '/api/integrations/cxyonly/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '123456' }),
  });
  assert.equal(login.status, 200);

  const previewResponse = await fetch(base + '/api/integrations/cxyonly/reconcile/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.ok, true);
  assert.equal(preview.summary.remoteQuestionCount, 1);
  assert.equal(preview.catalog.refreshed.ok, false);
  assert.match(String(preview.catalog.refreshed.warning), /题库更新失败，本次按本地已有题库继续/);
  assert.doesNotMatch(output(), /UnhandledPromiseRejection/i);
});

test('本地自带题库已就绪且未指定镜像源时，只读检查直接复用本地题库而不阻塞等待旧镜像', { timeout: 20000 }, async t => {
  const root = await tempBundledRoot(t);
  const officialUrl = await mockOfficialServer(t);
  const { base } = await serviceFixture(t, {
    env: {
      DAGUAN_ROOT_DIR: root,
      DAGUAN_BASE_URL: officialUrl,
    },
  });
  await fetch(base + '/api/integrations/cxyonly/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '123456' }),
  });
  const startedAt = Date.now();
  const preview = await fetch(base + '/api/integrations/cxyonly/reconcile/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  }).then(r => r.json());
  assert.equal(preview.ok, true);
  assert.equal(preview.catalog.refreshed.ok, true);
  assert.equal(preview.catalog.refreshed.skipped, 'bundled_ready');
  assert.ok(Date.now() - startedAt < 3000, 'reconcile preview should not block on external mirror');
});

test('手动题库刷新任务在镜像不可达时仍如实报告 failed、底层错误码与重试次数', { timeout: 30000 }, async t => {
  const root = await tempBundledRoot(t);
  const closedPort = await unusedHttpPort();
  const { base } = await serviceFixture(t, {
    env: {
      DAGUAN_ROOT_DIR: root,
      DAGUAN_CATALOG_SOURCE: `http://127.0.0.1:${closedPort}/daguan-math`,
    },
  });
  const started = await fetch(base + '/api/catalog/refresh', { method: 'POST' });
  assert.equal(started.status, 202);
  const task = await started.json();
  let current = task;
  for (let attempt = 0; attempt < 100 && current.status === 'running'; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 100));
    current = await fetch(`${base}/api/catalog/refresh/${task.taskId}`).then(response => response.json());
  }
  assert.equal(current.status, 'failed');
  assert.match(String(current.error), /连接官网题库失败（ECONNREFUSED）/);
  assert.match(String(current.error), /已尝试 3 次/);
});
