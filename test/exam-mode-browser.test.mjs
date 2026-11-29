import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.TEMP = process.env.TMP = 'F:/AI/tmp';
const { chromium } = createRequire(import.meta.url)(process.env.DAGUAN_PLAYWRIGHT_MODULE || 'playwright');
const SESSION_ID = '972f2c8d-3599-48e0-9f5b-4de82190236b';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/5nR5WQAAAABJRU5ErkJggg==';
const questions = [
  { id: '99005001', no: 1, kind: 'choice', score: 5, stem: '图片选择题 ![题图](assets/stem.png)', source: '李林第一套', options: ['A', 'B', 'C', 'D'].map(label => ({ label, content_md: `见题图 ${label} 项` })), answer: 'C', explanation: '![解析](assets/solution.png)' },
  { id: '99005011', no: 11, kind: 'fill', score: 5, stem: '填空题 $x^2$', options: [], answer: '答案与过程见下方原书解析。', explanation: '![解析](assets/solution.png)' },
  { id: '99006017', no: 17, kind: 'essay', score: 10, stem: '需要过程 ![题图](assets/stem.png)', options: [], answer: '', explanation: '' },
];

function session(expired = false) {
  const startedAt = Date.now() - 60_000;
  return { id: SESSION_ID, paperId: 'mock:9900501', title: '模拟卷 / 数三 / 李林第一套', bankId: 'bank', status: expired ? 'submitted' : 'active',
    startedAt, deadline: expired ? Date.now() - 1000 : Date.now() + 10 * 60_000, submittedAt: expired ? Date.now() - 1000 : null, durationMinutes: 180,
    revision: 1, currentIndex: 0, view: 'all', profileId: 'vision-profile', questions,
    answers: Object.fromEntries(questions.map(q => [q.id, { choice: [], text: '', flagged: false, attachmentIds: [], updatedAt: Date.now() }])),
    attachments: [], grading: { status: 'idle', results: {} } };
}

function json(res, body) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
async function fixture(t) {
  let current = session();
  const stateWrites = [];
  const patches = [];
  const requests = [];
  const attachments = [];
  const server = (await import('node:http')).createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: req.method, url: url.pathname });
    if (req.url.startsWith('/api/state')) { stateWrites.push(req.url); }
    if (url.pathname === '/api/exams/papers' || url.pathname.startsWith('/api/exams/papers/')) return json(res, { papers: [{ id: 'mock:9900501', title: current.title, questionCount: 22, categoryId: 9900501 }], paper: { id: 'mock:9900501', title: current.title, durationMinutes: 180, questions }, serverTime: Date.now() });
    if (url.pathname === '/api/exams/sessions' && req.method === 'GET') return json(res, { sessions: [current], serverTime: Date.now() });
    if (url.pathname === '/api/exams/sessions' && req.method === 'POST') return json(res, { session: current, serverTime: Date.now() });
    if (url.pathname === '/api/ai/profiles') return json(res, { profiles: [{ id: 'vision-profile', name: '测试模型', model: 'vision-test', baseUrl: 'http://127.0.0.1:3000/v1', capabilities: { vision: 'passed' } }] });
    if (url.pathname === `/api/exams/sessions/${SESSION_ID}/attachments` && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body); const id = '00000000-0000-4000-8000-000000000001';
      attachments.push({ id, questionId: data.questionId, name: data.name });
      current.revision++;
      current.answers[data.questionId].attachmentIds.push(id);
      current.attachments.push({ id, questionId: data.questionId, name: data.name, mime: 'image/png', url: `/api/exams/sessions/${SESSION_ID}/attachments/${id}` });
      return json(res, { attachment: current.attachments.at(-1), session: current, serverTime: Date.now() });
    }
    if (url.pathname.startsWith(`/api/exams/sessions/${SESSION_ID}/attachments/`)) { const raw = Buffer.from(png.split(',')[1], 'base64'); res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(raw); }
    if (url.pathname.startsWith('/assets/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.from(png.split(',')[1], 'base64')); }
    if (url.pathname === `/api/exams/sessions/${SESSION_ID}` && req.method === 'GET') return json(res, { session: current, serverTime: Date.now() });
    if (url.pathname === `/api/exams/sessions/${SESSION_ID}` && req.method === 'PATCH') {
      let body = ''; for await (const chunk of req) body += chunk;
      const data = JSON.parse(body); patches.push(data);
      if (current.status !== 'active' || Date.now() >= current.deadline) { current.status = 'submitted'; res.writeHead(410, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { current } })); }
      if (data.expectedRevision !== current.revision) { res.writeHead(409, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { current } })); }
      current.revision++; Object.assign(current.answers, data.answers); current.currentIndex = data.currentIndex; current.view = data.view;
      return json(res, { session: current, serverTime: Date.now() });
    }
    if (url.pathname === `/api/exams/sessions/${SESSION_ID}/submit` && req.method === 'POST') {
      current.status = 'submitted'; current.submittedAt = Date.now(); current.revision++;
      current.grading = { status: 'completed', completed: 3, total: 3, results: Object.fromEntries(questions.map(q => [q.id, { status: 'needs_review', score: q.score, feedback: 'AI 参考推导与评分。', referenceAnswer: '独立参考解答', basis: 'ai-reference', needsReview: true }])) };
      return json(res, { session: current, serverTime: Date.now() });
    }
    if (url.pathname.endsWith('/grade') && req.method === 'POST') { current.grading.status = 'running'; return json(res, { session: current, serverTime: Date.now() }); }
    if (url.pathname.endsWith('/scores') && req.method === 'PATCH') {
      let body = ''; for await (const chunk of req) body += chunk;
      const data = JSON.parse(body); const result = current.grading.results[data.questionId]; result.aiScore ??= result.score; result.score = result.manualScore = data.score; result.manualComment = data.comment;
      return json(res, { session: current, serverTime: Date.now() });
    }
    if (url.pathname.endsWith('/cancel-grading') && req.method === 'POST') { current.grading.status = 'cancelled'; return json(res, { session: current, serverTime: Date.now() }); }
    res.writeHead(404); res.end('fixture not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, current: () => current, patches, attachments, stateWrites, requests,
    expire() { current.status = 'submitted'; current.submittedAt = Date.now() - 1; current.deadline = Date.now() - 1; current.revision++; current.grading = { status: 'idle', results: {} }; },
    async screenshot(page, name) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.screenshot({ path: path.join(ROOT, '..', 'tmp', 'daguan-exam-review', name), fullPage: true });
    },
    async page() {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
      page.on('pageerror', error => console.log('PAGEERROR', error.message));
      page.on('console', message => { if (message.type() === 'error') console.log('CONSOLE', message.text()); });
      await page.route('**/api/access/status', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ previewMode: false, unlocked: true }) }));
      await page.route('**/api/**', route => { const url = new URL(route.request().url()); return route.continue({ url: `${base}${url.pathname}${url.search}` }); });
      await page.addInitScript(() => {
        const fetch = window.fetch.bind(window);
        window.fetch = (url, options) => fetch(new URL(url, location.href).href, options);
      });
      return page;
    },
    async install(page) {
      await page.goto(base + '/blank');
      await page.addScriptTag({ path: path.join(ROOT, 'web/vendor/marked.min.js') });
      await page.addScriptTag({ path: path.join(ROOT, 'web/vendor/katex.min.js') });
      await page.addScriptTag({ path: path.join(ROOT, 'web/vendor/purify.min.js') });
      await page.addScriptTag({ path: path.join(ROOT, 'web/safe-render.js') });
      await page.addStyleTag({ path: path.join(ROOT, 'web/exam-mode.css') });
      await page.addScriptTag({ path: path.join(ROOT, 'web/exam-mode.js') });
      await page.evaluate(() => { window.exam = window.DaguanExam.create({ fetch: window.fetch.bind(window), renderMarkdown: value => window.DaguanSafeRender.create().markdown(value), confirm: () => true }); });
    },
  };
}

test('模拟考试双视图、选择填空回填、原题隐藏及提交后估分', async t => {
  const f = await fixture(t);
  const page = await f.page(); await f.install(page);
  await page.evaluate(() => exam.open());
  await page.getByRole('button', { name: '开始模拟考试', exact: true }).click();
  await page.getByRole('button', { name: '开始计时并作答', exact: true }).click();
  await page.locator('[data-exam-question]').first().waitFor();
  assert.equal(await page.locator('[data-exam-question]').count(), 3);
  assert.equal(await page.locator('.exam-stem img').count(), 2);
  assert.equal(await page.locator('.exam-stem img').first().evaluate(img => img.complete && img.naturalWidth > 0), true);
  assert.equal(await page.evaluate(() => document.body.textContent.includes('原书解析')), false);
  await page.locator('[data-exam-action="choice"][data-label="C"]').click();
  await page.locator('[data-exam-text="99005011"]').fill('$x^2+1$');
  await page.waitForTimeout(800);
  assert.ok(f.patches.some(patch => patch.answers['99005001']?.choice.includes('C')));
  await page.getByRole('button', { name: '单题作答', exact: true }).click();
  assert.equal(await page.locator('[data-exam-question]').count(), 1);
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  assert.equal(await page.locator('[data-exam-text]').inputValue(), '$x^2+1$');
  await page.getByRole('button', { name: '标记待检查', exact: true }).click();
  assert.equal(await page.locator('.exam-card.is-flagged').count(), 1);
  await page.reload(); await f.install(page);
  await page.evaluate(() => exam.resume('972f2c8d-3599-48e0-9f5b-4de82190236b'));
  assert.equal(await page.locator('[data-exam-text]').inputValue(), '$x^2+1$');
  await page.getByRole('button', { name: '交卷', exact: true }).click();
  await page.getByRole('heading', { name: 'AI 参考估分', exact: true }).first().waitFor();
  assert.equal(await page.locator('.exam-result-score strong').textContent(), '20');
  await f.screenshot(page, 'desktop-results.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(ROOT, '..', 'tmp', 'daguan-exam-review', 'mobile-results.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
  assert.equal(f.stateWrites.length, 0);
  await page.close();
});

test('手写照片保存后与原题共用考试记录', async t => {
  const f = await fixture(t); const page = await f.page(); await f.install(page);
  await page.evaluate(() => exam.resume('972f2c8d-3599-48e0-9f5b-4de82190236b'));
  await page.locator('[data-exam-photos="99006017"]').setInputFiles({ name: 'answer.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1], 'base64') });
  await page.locator('.exam-photos img[alt="手写作答第 1 张"]').waitFor();
  assert.equal(f.attachments[0].questionId, '99006017');
  assert.equal(await page.locator('.exam-photos img[alt="手写作答第 1 张"]').evaluate(img => img.complete && img.naturalWidth > 0), true);
  await page.close();
});

test('截止时间仍有未同步答案时采用锁卷结果且保留本机副本', async t => {
  const f = await fixture(t); const page = await f.page(); await f.install(page);
  await page.evaluate(() => exam.resume('972f2c8d-3599-48e0-9f5b-4de82190236b'));
  f.expire();
  await page.evaluate(() => {
    const input = document.querySelector('[data-exam-text="99005011"]');
    input.value = '截止前仍未保存';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    exam.getSession().deadline = Date.now() - 1;
  });
  await page.waitForFunction(() => document.querySelector('.exam-results') || document.querySelector('.exam-conflict'), { timeout: 15000 });
  assert.equal(f.current().status, 'submitted');
  assert.equal(await page.locator('.exam-results').count(), 1);
  assert.equal((await page.locator('.exam-results').innerText()).includes('截止前仍未保存'), false);
  assert.notEqual(f.current().answers['99005011'].text, '截止前仍未保存');
  const saved = await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(':submitted:')).map(key => localStorage.getItem(key)).join(''));
  assert.ok(saved.includes('截止前仍未保存'));
  assert.equal(f.stateWrites.length, 0);
  await page.close();
});
