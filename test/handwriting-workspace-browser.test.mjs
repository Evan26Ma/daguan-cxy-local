import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
if (process.platform === 'win32') {
  const tmp = process.env.DAGUAN_TEST_TMP || 'F:/AI/tmp';
  process.env.TMP = process.env.TEMP = tmp;
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(tmp, 'playwright-browsers');
} else {
  process.env.TMP ||= os.tmpdir();
}
const { chromium } = createRequire(import.meta.url)(process.env.DAGUAN_PLAYWRIGHT_MODULE || 'playwright');
const fixtureUrl = 'https://daguan-handwriting.invalid/';

async function fixture(t) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.DAGUAN_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1420, height: 860 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url() === fixtureUrl
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="app-main"></main></body></html>' })
    : route.abort());
  async function load(id) {
    await page.goto(fixtureUrl);
    for (const name of ['design-tokens.css', 'styles-new.css', 'handwriting-workspace.css']) {
      await page.addStyleTag({ path: path.join(webRoot, name) });
    }
    await page.addStyleTag({ content: '#app-main { height: 100vh } .question-stem { min-height: 105px }' });
    await page.addScriptTag({ path: path.join(webRoot, 'handwriting-workspace.js') });
    await page.evaluate(() => {
      const workspace = window.DaguanHandwriting.create({ document, indexedDB, ResizeObserver, MutationObserver, devicePixelRatio: () => devicePixelRatio });
      window.renderQuestion = questionId => {
        document.getElementById('app-main').innerHTML = `
          <div class="question-layout"><div class="question-main"><div class="question-content"><div class="question-wrapper">
            <div class="question-meta-row"><div class="question-source">线代 · 回归题</div><div class="question-actions"></div></div>
            <div class="question-stem">设矩阵具有两个相同的特征值。</div>
            <div class="question-options"><button class="option-item" type="button">A. 矩阵一定可对角化</button></div>
          </div></div></div></div>`;
        const root = document.querySelector('.question-layout');
        root.querySelector('.option-item').addEventListener('click', () => { window.answered = true; });
        workspace.mount({ root, questionId });
      };
    });
    await page.evaluate(questionId => window.renderQuestion(questionId), id);
  }
  await load('question-a');
  return { page, errors, load };
}

function canvasHasInk(canvas) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 3; index < data.length; index += 4) if (data[index]) return true;
  return false;
}

async function drawWithMouse(page, canvas, y = 30) {
  const bounds = await canvas.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + 26, bounds.y + y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 108, bounds.y + y, { steps: 7 });
  await page.mouse.up();
}

async function drawWithPointer(canvas, pointerType) {
  await canvas.evaluate((element, type) => {
    const { x, y } = element.getBoundingClientRect();
    for (const [event, offset] of [['pointerdown', 24], ['pointermove', 57], ['pointerup', 98]]) {
      element.dispatchEvent(new PointerEvent(event, { pointerId: 19, pointerType: type, clientX: x + offset,
        clientY: y + 62, pressure: 0.55, isPrimary: true, button: 0, bubbles: true, cancelable: true }));
    }
  }, pointerType);
}

async function waitForSaved(page, questionId, surface, count) {
  await page.waitForFunction(({ questionId, surface, count }) => new Promise(resolve => {
    const request = indexedDB.open('daguan_handwriting_v1', 1);
    request.onsuccess = () => {
      const db = request.result;
      const query = db.transaction('workspaces').objectStore('workspaces').get(JSON.stringify([questionId, surface]));
      query.onsuccess = () => {
        db.close();
        resolve(query.result?.strokes.length === count);
      };
    };
  }), { questionId, surface, count });
}

test('圈画支持高 DPI、撤销清空、笔模式防误画和恢复题目选项', { timeout: 30000 }, async t => {
  const { page, errors, load } = await fixture(t);
  const bar = page.locator('.daguan-sketch-bar');
  const canvas = page.locator('[data-ink-surface=sketch]');
  await page.getByRole('button', { name: '圈画', exact: true }).click();
  await page.waitForFunction(() => {
    const element = document.querySelector('[data-ink-surface=sketch]');
    return element.width === element.clientWidth * 2 && element.height === element.clientHeight * 2;
  });
  await drawWithMouse(page, canvas);
  await waitForSaved(page, 'question-a', 'sketch', 1);
  assert.equal(await canvas.evaluate(canvasHasInk), true);

  await bar.getByRole('button', { name: '清空当前页' }).click();
  assert.equal(await canvas.evaluate(canvasHasInk), false);
  await bar.getByRole('button', { name: '撤销清空' }).click();
  assert.equal(await canvas.evaluate(canvasHasInk), true);
  await bar.getByRole('button', { name: '重做' }).click();
  assert.equal(await canvas.evaluate(canvasHasInk), false);

  await bar.getByRole('combobox').selectOption('pen');
  assert.match(await canvas.evaluate(element => getComputedStyle(element).touchAction), /pan-y/);
  await drawWithMouse(page, canvas);
  await drawWithPointer(canvas, 'touch');
  assert.equal(await canvas.evaluate(canvasHasInk), false);
  await drawWithPointer(canvas, 'pen');
  assert.equal(await canvas.evaluate(canvasHasInk), true);
  await waitForSaved(page, 'question-a', 'sketch', 1);

  await bar.getByRole('combobox').selectOption('move');
  await drawWithPointer(canvas, 'touch');
  await waitForSaved(page, 'question-a', 'sketch', 1);
  await bar.getByRole('button', { name: '完成' }).click();
  await page.locator('.option-item').click();
  assert.equal(await page.evaluate(() => window.answered), true);
  assert.equal(await canvas.evaluate(element => getComputedStyle(element).pointerEvents), 'none');
  assert.equal(await canvas.evaluate(canvasHasInk), true);

  await page.evaluate(() => window.renderQuestion('question-b'));
  assert.equal(await canvas.evaluate(canvasHasInk), false);
  await load('question-a');
  await page.waitForFunction(canvasHasInk, await canvas.elementHandle());
  assert.deepEqual(errors, []);
});

test('多页草稿保持页码、底纹、延展空间和各页笔迹，窄屏使用底部抽屉', { timeout: 30000 }, async t => {
  const { page, errors, load } = await fixture(t);
  const panel = page.locator('.daguan-focus-paper');
  const canvas = panel.locator('[data-ink-surface=paper]');
  const surface = panel.locator('.daguan-paper-surface');
  const pattern = panel.getByRole('combobox', { name: '草稿纸底纹' });
  const extend = panel.getByRole('button', { name: '向下延展草稿空间' });
  await page.getByRole('button', { name: '草稿纸', exact: true }).click();
  await pattern.selectOption('lines');
  assert.equal(await surface.getAttribute('data-ink-pattern'), 'lines');
  const initialHeight = await surface.evaluate(element => element.clientHeight);
  await drawWithMouse(page, canvas);
  await waitForSaved(page, 'question-a', 'page-first', 1);
  await panel.getByRole('button', { name: '橡皮' }).click();
  await drawWithMouse(page, canvas);
  assert.equal(await canvas.evaluate(canvasHasInk), false);
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  assert.equal(await canvas.evaluate(canvasHasInk), true);
  await extend.click();
  assert.ok(await surface.evaluate(element => element.clientHeight) > initialHeight);
  assert.equal(await canvas.evaluate(canvasHasInk), true);
  await panel.getByRole('button', { name: '新建页' }).click();
  assert.equal(await panel.locator('output').textContent(), '2 / 2 页');
  assert.equal(await canvas.evaluate(canvasHasInk), false);
  await pattern.selectOption('blank');

  await load('question-a');
  await page.getByRole('button', { name: '草稿纸', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-ink-pattern=blank]'));
  assert.equal(await panel.locator('output').textContent(), '2 / 2 页');
  assert.equal(await canvas.evaluate(canvasHasInk), false);
  await panel.getByRole('button', { name: '上一页' }).click();
  await page.waitForFunction(canvasHasInk, await canvas.elementHandle());
  assert.equal(await surface.getAttribute('data-ink-pattern'), 'lines');
  assert.ok(await surface.evaluate(element => element.clientHeight) > initialHeight);

  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await panel.boundingBox();
  assert.equal(await panel.evaluate(element => getComputedStyle(element).position), 'fixed');
  assert.equal(bounds.width, 390);
  assert.ok(bounds.y > 270);
  await panel.getByRole('button', { name: '关闭草稿纸' }).click();
  assert.equal(await panel.isVisible(), false);
  assert.deepEqual(errors, []);
});
