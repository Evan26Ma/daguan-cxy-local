import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createAiService } from '../local-server/ai-service.mjs';
import { createStore } from '../local-server/store.mjs';
import { listenHttp } from './http-fixture.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'daguan-exam-ai-'));
  const calls = [];
  let handler = body => ({ choices: [{ message: { content: '{"finished":true}' }, finish_reason: 'stop' }] });
  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push(body);
    const result = handler(body);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(result));
  });
  await listenHttp(upstream);
  const store = createStore(root);
  const ai = createAiService({ store });
  const profile = await ai.upsert({ baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, model: 'math', key: 'fixture-only', capabilities: { vision: 'passed' } });
  t.after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); await fs.rm(root, { recursive: true, force: true }); });
  return { store, ai, profile, calls, respond: value => { handler = value; } };
}

test('exam completion sends all image blocks without truncating and does not write tutor history', async t => {
  const f = await fixture(t);
  const images = Array.from({ length: 6 }, (_, index) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${'a'.repeat(100)}${index}` } }));
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'grade this submission' }, ...images] }];
  const result = await f.ai.complete({ profileId: f.profile.id, messages, requireVision: true });
  assert.equal(result.text, '{"finished":true}');
  assert.equal(f.calls[0].messages[0].content.length, 7);
  assert.deepEqual(f.calls[0].messages, messages);
  assert.equal(result.profile.key, undefined);
  assert.deepEqual(await f.store.aiHistoryFiles(), []);
});

test('exam completion rejects incomplete generation and unverified visual input', async t => {
  const f = await fixture(t);
  const args = { profileId: f.profile.id, messages: [{ role: 'user', content: 'grade' }] };
  f.respond(() => ({ choices: [{ message: { content: '{"score":1}' }, finish_reason: 'length' }] }));
  await assert.rejects(f.ai.complete(args), /未完整结束/);
  await f.ai.upsert({ id: f.profile.id, model: 'another-math' });
  const count = f.calls.length;
  await assert.rejects(f.ai.complete({ ...args, requireVision: true }), /识图测试/);
  assert.equal(f.calls.length, count);
});

test('vision probe must read actual image content before becoming passed', async t => {
  const f = await fixture(t);
  f.respond(() => ({ choices: [{ message: { content: '视觉测试通过' } }] }));
  await assert.rejects(f.ai.test(f.profile.id, 'vision'), /正确识别/);
  f.respond(() => ({ choices: [{ message: { content: '37' } }] }));
  await f.ai.test(f.profile.id, 'vision');
  assert.equal((await f.ai.profiles())[0].capabilities.vision, 'passed');
  const image = f.calls.at(-1).messages[0].content[1].image_url.url;
  assert.ok(image.length > 1000);
});
