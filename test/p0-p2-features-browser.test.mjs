import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = process.env.DAGUAN_TEST_TMP || (process.platform === 'win32' ? 'F:/AI/tmp' : os.tmpdir());
process.env.TEMP = process.env.TMP = temp;
if (process.platform === 'win32') process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join('F:/AI/tmp', 'playwright-browsers');
const { chromium } = createRequire(import.meta.url)(process.env.DAGUAN_PLAYWRIGHT_MODULE || 'playwright');
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/5nR5WQAAAABJRU5ErkJggg==', 'base64');

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

async function fixture(t, { withAI = false } = {}) {
  await fs.mkdir(temp, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(temp, 'daguan-p0-p2-browser-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const requests = [];
  let modelPort;
  if (withAI) {
    const shard = JSON.parse(await fs.readFile(path.join(root, 'web', 'data', 'shards', '线性代数.json'), 'utf8'));
    const transcription = shard.find(item => String(item.id) === '129').stem;
    const mock = http.createServer(async (req, res) => {
      let input = '';
      for await (const chunk of req) input += chunk;
      const body = JSON.parse(input);
      requests.push(body);
      const last = body.messages.at(-1)?.content;
      const prompt = Array.isArray(last) ? last[0].text : last;
      const content = prompt.includes('两位数字') ? '37' : prompt.includes('请转录') ? transcription : '逐步计算得到 $x=2$。';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    });
    modelPort = await listen(mock);
    t.after(async () => { mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); });
  }
  const url = 'http://127.0.0.1:' + port;
  const service = spawn(process.execPath, ['local-server/server.mjs'], { cwd: root,
    env: { ...process.env, PORT: String(port), DAGUAN_ROOT_DIR: root, DAGUAN_WEB_ROOT: path.join(root, 'web'),
      DAGUAN_DATA_DIR: dataDir, DAGUAN_OPEN_BROWSER: '0', DAGUAN_AUTO_UPDATE_BANK: '0', DAGUAN_PREVIEW_MODE: '0', DAGUAN_PREVIEW_KEY: '' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  service.stdout.on('data', chunk => { logs += chunk; });
  service.stderr.on('data', chunk => { logs += chunk; });
  t.after(async () => {
    if (service.exitCode === null) {
      const exited = once(service, 'exit');
      service.kill();
      await exited;
    }
  });
  for (let i = 0; i < 80; i++) {
    if (await fetch(url + '/api/health').then(response => response.ok).catch(() => false)) break;
    if (i === 79 || service.exitCode !== null) throw new Error('隔离服务启动失败：' + logs);
    await new Promise(resolve => setTimeout(resolve, 125));
  }
  const api = async (pathname, method = 'GET', body) => {
    const response = await fetch(url + pathname, { method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    assert.ok(response.ok, pathname + ': ' + JSON.stringify(result));
    return result;
  };
  if (modelPort) {
    const { profile } = await api('/api/ai/profiles', 'POST', { name: '仅测试识图', baseUrl: 'http://127.0.0.1:' + modelPort,
      model: 'mock', active: true, streaming: false });
    await api('/api/ai/profiles/' + profile.id + '/test', 'POST', { kind: 'vision' });
  }
  const browser = await chromium.launch({ headless: true,
    ...(process.env.DAGUAN_CHROMIUM_EXECUTABLE ? { executablePath: process.env.DAGUAN_CHROMIUM_EXECUTABLE } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1350, height: 950 } });
  return { page, url, api, requests, async open() {
    await page.goto(url + '/index.html?ui=new');
    await page.waitForFunction(() => window.AppState && Object.keys(window.AppState.idIndex || {}).length > 0);
  } };
}

test('real service retest, outline, exam analysis, lists, photo search and annotation excerpt', { timeout: 90_000 }, async t => {
  const { page, api, open, requests } = await fixture(t, { withAI: true });
  const current = await api('/api/state');
  const past = new Date(Date.now() - 3 * 86_400_000).toISOString();
  await api('/api/state', 'PUT', { ...current, progress: { 129: { mastery: 'not_known', mastery_updated_at: past, updated_at: past } } });
  await open();
  await page.locator('[data-view="review"]').click();
  await page.locator('[data-retest-open="129"]').first().waitFor();
  await page.locator('[data-retest-start]').click();
  await page.locator('.question-wrapper[data-question-id="129"]').waitFor();
  await page.locator('.question-mastery-choice[data-mastery-choice="needs_practice"]').click();
  await page.waitForFunction(async () => (await (await fetch('./api/retest')).json()).completed.some(row => row.id === '129' && row.count === 1));

  await page.locator('[data-view="knowledge"]').click();
  await page.locator('.knowledge-chapter').first().waitFor();
  await page.locator('[data-view="exam-analysis"]').click();
  await page.getByRole('button', { name: '历年怎么考' }).click();
  await page.locator('.knowledge-table table').first().waitFor();
  assert.match(await page.locator('.knowledge-table caption').first().textContent(), /跨年考点矩阵/);
  await page.locator('[data-view="lists"]').click();
  await page.locator('.learning-list-row').first().waitFor();
  await page.getByRole('button', { name: '加入题单', exact: true }).first().click();
  await page.getByRole('button', { name: '置顶', exact: true }).first().click();
  await page.getByRole('button', { name: '取消置顶', exact: true }).first().waitFor();
  await page.getByRole('button', { name: '个人题单', exact: true }).click();
  await page.getByRole('button', { name: '新建个人题单' }).click();
  await page.locator('[data-list-title]').fill('分步复习');
  await page.locator('[data-list-import]').fill('129,130 129\n131');
  await page.getByRole('button', { name: '预览并加入' }).click();
  await page.locator('[data-list-order-id="131"]').waitFor();
  await page.locator('[data-list-order-id="131"]').getByRole('button', { name: '上移' }).click();
  await page.getByRole('button', { name: '保存题单' }).click();
  await page.getByRole('heading', { name: '分步复习' }).waitFor();
  const { data } = await api('/api/notes-lists');
  assert.deepEqual(Object.values(data.lists)[0].questionIds, ['129', '131', '130']);
  await page.getByRole('button', { name: '开始刷题' }).click();
  await page.locator('.question-wrapper[data-question-id="129"]').waitFor();

  await page.locator('[data-ink-action="paper"]').click();
  await page.getByRole('button', { name: '清空当前页' }).waitFor();
  await page.locator('[data-ink-action="paper"]').click();
  await page.locator('.question-actions').getByRole('button', { name: '批注' }).click();
  await page.locator('[data-note-tools] input[type=file]').setInputFiles({ name: 'note.png', mimeType: 'image/png', buffer: image });
  await page.waitForFunction(() => document.querySelector('#annotation-textarea')?.value.includes('?width=60'));
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await page.locator('#annotation-preview img.note-width-60').waitFor();

  await page.locator('.question-actions').getByRole('button', { name: 'AI辅助' }).click();
  await page.locator('#ai-input').fill('试一下详解');
  await page.locator('#ai-input').press('Enter');
  await page.getByRole('button', { name: '摘录到本题笔记' }).click();
  await page.getByRole('button', { name: '已摘录' }).waitFor();
  const saved = await api('/api/state');
  assert.match(saved.annotations['129'].markdown, /AI 摘录.*\n\n逐步计算/s);
  assert.match(saved.annotations['129'].markdown, /\?width=60/);

  await page.getByRole('button', { name: '图片搜题', exact: true }).click();
  const photo = page.locator('.photo-search-dialog');
  await photo.locator('input[type=file]').first().setInputFiles({ name: 'question.png', mimeType: 'image/png', buffer: image });
  await photo.getByRole('button', { name: '在题库查找' }).click();
  await photo.locator('[data-photo-action="open"][data-id="129"]').waitFor();
  await photo.getByRole('button', { name: '让 AI 直接解答此图' }).click();
  await photo.locator('[data-photo-follow]').waitFor();
  await photo.getByRole('textbox', { name: '继续追问' }).fill('为什么？');
  await photo.getByRole('button', { name: '发送' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-photo-conversation] article').length === 2);
  assert.ok(requests.some(body => body.messages.at(-1)?.content?.[1]?.image_url));
  await photo.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  await page.locator('.question-wrapper[data-question-id="131"]').waitFor();
  await page.getByRole('button', { name: '返回题单', exact: true }).click();
  await page.getByRole('button', { name: '继续刷题', exact: true }).click();
  await page.locator('.question-wrapper[data-question-id="131"]').waitFor();
});

test('real custom 22-question exam and blank A4 preview work even without popups', { timeout: 60_000 }, async t => {
  const { page, api, open } = await fixture(t);
  await page.addInitScript(() => { window.open = () => null; });
  await open();
  await page.locator('[data-view="tools"]').click();
  await page.locator('#paper-toggle-btn').click();
  await page.locator('[data-paper-preset="standard"]').click();
  await page.locator('[data-paper-generate]').click();
  await page.locator('[data-paper-action="exam"]').waitFor();
  await page.locator('#paper-panel [data-paper-print-mode]').selectOption('blank');
  await page.locator('#paper-panel [data-paper-blank-height]').fill('70');
  await page.locator('[data-paper-action="print"]').click();
  const iframe = page.frameLocator('iframe[title="试卷打印预览"]');
  await iframe.locator('.print-work-area').first().waitFor();
  assert.equal(await iframe.locator('.q').count(), 22);
  assert.equal(await iframe.locator('.print-work-area').count(), 6);
  assert.match(await iframe.locator('style').first().textContent(), /70mm/);
  await page.locator('[data-preview-close]').click();

  await page.locator('[data-paper-action="exam"]').click();
  await page.locator('[data-exam-action="start"]').click();
  await page.locator('.exam-questions').or(page.locator('[data-exam-action="submit"]')).first().waitFor();
  const { sessions } = await api('/api/exams/sessions');
  assert.equal(sessions[0].questionCount, 22);
  const { session } = await api('/api/exams/sessions/' + sessions[0].id);
  assert.equal(session.questions.filter(question => question.kind === 'essay').length, 6);
  assert.ok(session.questions.every(question => !Object.hasOwn(question, 'answer')));
});
