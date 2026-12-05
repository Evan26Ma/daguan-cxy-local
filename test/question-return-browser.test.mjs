import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serviceFixture } from './runtime-fixture.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.DAGUAN_PLAYWRIGHT_MODULE || 'playwright');

async function fixture(t, count = 42) {
  const { base } = await serviceFixture(t);
  const browser = await chromium.launch({ ...(process.env.DAGUAN_CHROMIUM_EXECUTABLE ? { executablePath: process.env.DAGUAN_CHROMIUM_EXECUTABLE } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Asia/Hong_Kong', viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/index.html?ui=new');
  await page.waitForFunction(() => window.StateSync?.hydrated && window.AppState?.categories && document.querySelector('.subject-grid'));
  const ids = await page.evaluate(async count => {
    const ids = Object.keys(AppState.idIndex).filter(id => App.historyLocation(id)).slice(0, count);
    const data = StorageService.getProgress();
    for (const id of ids) {
      data.progress[id] = { mastery: 'learning', error_prone: true, favorite: true, updated_at: new Date().toISOString() };
      StateSync.queueQuestion(id, { mastery: 'learning', error_prone: true, favorite: true });
    }
    data.favorites = ids;
    StorageService.saveProgress(data);
    await StateSync.ensureFlushed();
    await DaguanVisitHistory.merge(ids.map((id, index) => {
      const location = App.historyLocation(id);
      return { question_id: id, category_id: location.top.id, chapter_id: location.leaf.id, visited_at: new Date(Date.now() - index * 1000).toISOString() };
    }));
    return ids;
  }, count);
  return { base, page, ids, errors };
}

async function enterView(page, view) {
  const item = page.locator(`[data-view="${view}"]`);
  const drawerClosed = await page.evaluate(() => innerWidth < 768 && !AppState.ui.navOpen);
  if (drawerClosed) await page.locator('#btn-toggle-nav').click();
  await item.click();
  await page.waitForFunction(view => AppState.currentView === view, view);
}

async function openQuestion(page, button) {
  await button.scrollIntoViewIfNeeded();
  const scrollTop = await page.locator('#app-main').evaluate(el => el.scrollTop);
  await button.click();
  await page.waitForFunction(() => AppState.currentView === 'question' && !!document.querySelector('.question-stem'));
  return scrollTop;
}

async function returnTo(page, name, view, scrollTop) {
  const back = page.getByRole('button', { name, exact: true });
  assert.equal(await back.count(), 1, `题目应提供“${name}”入口`);
  await back.click();
  await page.waitForFunction(view => AppState.currentView === view, view);
  await page.waitForFunction(({ view, scrollTop }) => AppState.currentView === view && Math.abs(document.getElementById('app-main').scrollTop - scrollTop) <= 3, { view, scrollTop });
  assert.equal(await page.locator(`[data-view="${view}"]`).getAttribute('class').then(value => value.includes('active')), true);
}

test('列表返回：易错、收藏、待掌握和历史保留原标签、筛选与滚动位置', { timeout: 60000 }, async t => {
  const { page, ids, errors } = await fixture(t);
  for (const [tab, label] of [['mistakes', '易错题'], ['favorites', '收藏'], ['todo', '待掌握']]) {
    await enterView(page, 'review');
    await page.getByRole('tab', { name: new RegExp(label) }).click();
    await page.waitForFunction(() => document.querySelectorAll('.review-item').length === 42);
    const scrollTop = await openQuestion(page, page.locator('.review-item button').nth(25));
    await returnTo(page, `返回${label}`, 'review', scrollTop);
    assert.equal(await page.evaluate(() => AppState.reviewTab), tab);
    assert.equal(await page.getByRole('tab', { name: new RegExp(label) }).getAttribute('aria-selected'), 'true');
  }
  await enterView(page, 'history');
  await page.locator('[data-history-filter="query"]').fill(ids[0]);
  await page.locator('[data-history-filter="mastery"]').selectOption('learning');
  await page.locator('[data-history-filter="favorite"]').selectOption('yes');
  const scrollTop = await openQuestion(page, page.locator('[data-history-open]').first());
  await returnTo(page, '返回历史', 'history', scrollTop);
  assert.equal(await page.locator('[data-history-filter="query"]').inputValue(), ids[0]);
  assert.equal(await page.locator('[data-history-filter="mastery"]').inputValue(), 'learning');
  assert.equal(await page.locator('[data-history-filter="favorite"]').inputValue(), 'yes');
  assert.deepEqual(errors, []);
});

test('学习记录返回：保留回看日期、展开片段、已加载题目、题干预览与滚动位置', { timeout: 60000 }, async t => {
  const { base, page, ids, errors } = await fixture(t);
  const at = new Date(Date.now() - 2 * 86400000).toISOString();
  const response = await fetch(base + '/api/study-activity/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: ids.slice(0, 35).map(id => ({ event_id: crypto.randomUUID(), question_id: id, at, type: 'study', chapter_name: '返回导航练习' })) }) });
  assert.equal(response.status, 200);
  await enterView(page, 'records');
  await page.locator('.journal-day', { hasText: '35 题' }).click();
  const day = await page.locator('[data-journal-date]').inputValue();
  await page.locator('.journal-log > summary').first().click();
  await page.getByRole('button', { name: '显示更多题目', exact: true }).click();
  assert.equal(await page.locator('.journal-question').count(), 35);
  const row = page.locator('.journal-question').nth(32);
  await row.locator('.journal-preview > summary').click();
  await page.waitForFunction(() => !document.querySelectorAll('.journal-stem')[32].textContent.includes('正在读取'));
  const scrollTop = await openQuestion(page, row.getByRole('button', { name: '回到这题', exact: true }));
  await returnTo(page, '返回学习记录', 'records', scrollTop);
  assert.equal(await page.locator('[data-journal-date]').inputValue(), day);
  assert.equal(await page.locator('.journal-log').first().evaluate(el => el.open), true);
  assert.equal(await page.locator('.journal-question').count(), 35);
  assert.equal(await page.locator('.journal-question').nth(32).locator('.journal-preview').evaluate(el => el.open), true);
  assert.deepEqual(errors, []);
});

test('返回来源页后，在途模式切换完成也不会覆盖列表', { timeout: 30000 }, async t => {
  const { page, errors } = await fixture(t, 3);
  await page.evaluate(() => localStorage.setItem('daguan_new_question_mode_v1', 'multi'));
  await enterView(page, 'history');
  await page.locator('[data-history-open]').first().click();
  await page.waitForSelector('.multi-question-view');
  await page.evaluate(() => {
    const load = DataService.loadQuestionsForChapter;
    DataService.loadQuestionsForChapter = async (...args) => {
      await new Promise(resolve => { window.finishModeSwitch = resolve; });
      return load.apply(DataService, args);
    };
    window.pendingModeSwitch = App.changeQuestionMode('single');
  });
  await page.waitForFunction(() => typeof window.finishModeSwitch === 'function');
  await page.getByRole('button', { name: '返回历史', exact: true }).click();
  await page.waitForSelector('#history-results');
  await page.evaluate(async () => { finishModeSwitch(); await pendingModeSwitch; });
  assert.equal(await page.evaluate(() => AppState.currentView), 'history');
  assert.equal(await page.locator('#history-results').count(), 1, '在途模式切换不得把返回后的列表重新覆盖成题目');
  assert.equal(await page.locator('.question-stem').count(), 0);
  assert.deepEqual(errors, []);
});

test('返回导航兼容连续做题和手机；保存失败留在原题，侧栏离开后不残留旧入口', { timeout: 60000 }, async t => {
  const { page, errors } = await fixture(t, 3);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => localStorage.setItem('daguan_new_question_mode_v1', 'multi'));
  await enterView(page, 'history');
  await page.locator('[data-history-open]').first().click();
  await page.waitForSelector('.multi-question-view');
  assert.equal(await page.getByRole('button', { name: '返回历史', exact: true }).isVisible(), true);
  await page.getByRole('button', { name: '单题做题', exact: true }).click();
  await page.waitForSelector('.question-stem');
  await page.evaluate(() => { window.originalFlush = App.flushAnnotationNow; App.flushAnnotationNow = async () => { throw new Error('返回保存失败测试'); }; });
  await page.getByRole('button', { name: '返回历史', exact: true }).click();
  await page.waitForFunction(() => document.body.textContent.includes('返回保存失败测试'));
  assert.equal(await page.evaluate(() => AppState.currentView), 'question');
  assert.equal(await page.getByRole('button', { name: '返回历史', exact: true }).count(), 1);
  await page.evaluate(() => { App.flushAnnotationNow = window.originalFlush; delete window.originalFlush; });
  await returnTo(page, '返回历史', 'history', 0);
  await page.locator('[data-history-open]').first().click();
  await page.waitForSelector('.question-stem');
  await enterView(page, 'library');
  await page.evaluate(async () => {
    const location = App.historyLocation(Object.keys(AppState.idIndex).find(id => App.historyLocation(id)));
    AppState.currentCategory = location.top;
    await App.showChapter(location.leaf);
  });
  await page.waitForSelector('.question-stem');
  assert.equal(await page.getByRole('button', { name: '返回历史', exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});

test('易错题从列表选中的位置开始，固定顺序且支持键盘和首尾限制', { timeout: 60000 }, async t => {
  const { page, errors } = await fixture(t, 3);
  await enterView(page, 'review');
  await page.getByRole('tab', { name: /易错题/ }).click();
  const rows = page.locator('.review-item [data-review-open]');
  await page.waitForFunction(() => document.querySelectorAll('.review-item [data-review-open]').length === 3);
  const order = await rows.evaluateAll(items => items.map(item => item.dataset.reviewOpen));
  await openQuestion(page, rows.nth(1));
  const active = async id => page.waitForFunction(id => document.querySelector('.question-wrapper')?.dataset.questionId === id, id);
  const previous = page.locator('.question-footer [data-shortcut-hint="up"]');
  const next = page.locator('.question-footer [data-shortcut-hint="down"]');
  await active(order[1]);
  await page.locator('.question-mistake-toggle').click();
  await next.click();
  await active(order[2]);
  await page.keyboard.press('ArrowUp');
  await active(order[1]);
  await previous.click();
  await active(order[0]);
  assert.equal(await previous.isDisabled(), true);
  await next.click();
  await active(order[1]);
  await next.click();
  await active(order[2]);
  assert.equal(await next.isDisabled(), true);
  await page.getByRole('button', { name: '返回易错题', exact: true }).click();
  await page.waitForFunction(id => ![...document.querySelectorAll('.review-item [data-review-open]')].some(item => item.dataset.reviewOpen === id), order[1]);
  assert.deepEqual(errors, []);
});

test('易错题重练五档反馈可更改，显示在列表并从服务端恢复', { timeout: 60000 }, async t => {
  const { base, page, errors } = await fixture(t, 3);
  await enterView(page, 'review');
  await page.getByRole('tab', { name: /易错题/ }).click();
  const rows = page.locator('.review-item [data-review-open]');
  const id = await rows.first().getAttribute('data-review-open');
  const row = page.locator(`[data-review-open="${id}"]`);
  await openQuestion(page, row);
  const feedback = page.getByRole('group', { name: '这题掌握得怎么样？' });
  const buttons = feedback.getByRole('button');
  assert.deepEqual(await buttons.allTextContents(), ['完全不会', '基本不会', '部分会', '基本会', '完全会']);
  assert.equal(await feedback.locator('[aria-pressed="true"]').count(), 0);
  await feedback.getByRole('button', { name: '完全不会', exact: true }).click();
  assert.equal(await feedback.getByRole('status').textContent(), '已标记 · 完全不会');
  await feedback.getByRole('button', { name: '完全会', exact: true }).click();
  assert.equal(await feedback.locator('[aria-pressed="true"]').textContent(), '完全会');
  const originalMastery = await page.evaluate(id => StorageService.getProgress().progress[id].mastery, id);
  await page.locator('.question-footer [data-shortcut-hint="down"]').click();
  await page.waitForFunction(id => document.querySelector('.question-wrapper')?.dataset.questionId !== id && !!document.querySelector('.mistake-review-feedback'), id);
  assert.equal(await feedback.locator('[aria-pressed="true"]').count(), 0);
  await page.getByRole('button', { name: '返回易错题', exact: true }).click();
  await page.locator('.review-item').filter({ has: row }).getByText('重练 · 完全会', { exact: true }).waitFor();
  await page.waitForFunction(async id => {
    const state = await fetch('./api/state', { cache: 'no-store' }).then(response => response.json());
    return state.progress[id]?.mistake_review_rating === 5;
  }, id);
  const snapshot = await fetch(base + '/api/state').then(response => response.json());
  assert.equal(snapshot.progress[id].error_prone, true);
  const normalizeMastery = mastery => mastery === 'learning' ? 'needs_practice' : mastery;
  assert.equal(normalizeMastery(snapshot.progress[id].mastery), normalizeMastery(originalMastery));

  const patchRating = (rating, ratedAt) => fetch(base + '/api/state/questions/' + id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'If-Match': String(snapshot.revision) },
    body: JSON.stringify({ mistake_review_rating: rating, mistake_review_rated_at: ratedAt }),
  });
  assert.equal((await patchRating(6, snapshot.progress[id].mistake_review_rated_at)).status, 400);
  const stale = await patchRating(2, '2000-01-01T00:00:00.000Z');
  assert.equal(stale.status, 200);
  assert.equal((await stale.json()).state.progress[id].mistake_review_rating, 5);

  await page.evaluate(() => { localStorage.removeItem('daguan_local_progress_v1'); });
  await page.reload();
  await page.waitForFunction(() => window.StateSync?.hydrated && !!document.querySelector('.subject-grid'));
  await enterView(page, 'review');
  await page.getByRole('tab', { name: /易错题/ }).click();
  await openQuestion(page, row);
  assert.equal(await feedback.locator('[aria-pressed="true"]').textContent(), '完全会');
  await page.getByRole('button', { name: '返回易错题', exact: true }).click();
  await page.getByRole('tab', { name: /收藏/ }).click();
  await openQuestion(page, row);
  assert.equal(await feedback.count(), 0);
  assert.deepEqual(errors, []);
});

test('易错题随机练习按真题权重无放回抽取 20 题，并保留翻题和五档反馈', { timeout: 60000 }, async t => {
  const { page, errors } = await fixture(t, 25);
  await enterView(page, 'review');
  await page.getByRole('tab', { name: /易错题/ }).click();
  const rows = page.locator('[data-review-open]');
  await page.waitForFunction(() => document.querySelectorAll('[data-review-open]').length === 25);
  const order = await rows.evaluateAll(items => items.map(item => item.dataset.reviewOpen));
  const examId = order[1];
  const [blockedId, missingId] = order.slice(-2);
  await page.evaluate(async ({ examId, blockedId, missingId }) => {
    const original = DataService.getQuestion.bind(DataService);
    DataService.getQuestion = async id => {
      if (String(id) === missingId) return null;
      const question = await original(id);
      return { ...question, category_path: '', source: String(id) === examId ? '2020数一第2题' : '660题' };
    };
    const data = StorageService.getProgress();
    data.progress[blockedId].blocked = true;
    StorageService.saveProgress(data);
    await App.showReview('mistakes');
  }, { examId, blockedId, missingId });
  assert.equal(await rows.count(), 24);
  const start = page.getByRole('button', { name: '随机抽 20 题', exact: true });
  await start.evaluate(button => {
    const original = Math.random;
    Math.random = () => 0.1;
    try { button.click(); } finally { Math.random = original; }
  });
  await page.waitForFunction(() => AppState.currentView === 'question');
  const queue = await page.evaluate(() => AppState.questions.map(question => String(question.id)));
  assert.equal(queue.length, 20);
  assert.equal(new Set(queue).size, 20);
  assert.equal(queue[0], examId, '固定随机值下，真题获得三倍权重而优先抽出');
  assert.ok(queue.every(id => order.includes(id) && id !== blockedId && id !== missingId));
  const feedback = page.getByRole('group', { name: '这题掌握得怎么样？' });
  await feedback.getByRole('button', { name: '部分会', exact: true }).click();
  assert.equal(await feedback.getByRole('status').textContent(), '已标记 · 部分会');
  const next = page.locator('.question-footer [data-shortcut-hint="down"]');
  await next.click();
  await page.waitForFunction(id => document.querySelector('.question-wrapper')?.dataset.questionId === id, queue[1]);
  await page.getByRole('button', { name: '返回易错题', exact: true }).click();
  await start.waitFor();
  assert.deepEqual(errors, []);
});

test('易错题不足 20 道时抽取全部，收藏列表没有易错抽题按钮', { timeout: 45000 }, async t => {
  const { page, ids, errors } = await fixture(t, 3);
  await enterView(page, 'review');
  await page.getByRole('tab', { name: /易错题/ }).click();
  const start = page.getByRole('button', { name: '随机抽 20 题', exact: true });
  await start.click();
  const actual = await page.evaluate(() => AppState.questions.map(question => String(question.id)));
  assert.deepEqual(actual.sort(), ids.sort());
  await page.getByRole('button', { name: '返回易错题', exact: true }).click();
  await page.getByRole('tab', { name: /收藏/ }).click();
  await page.locator('.review-item').first().waitFor();
  assert.equal(await start.count(), 0);
  assert.deepEqual(errors, []);
});
