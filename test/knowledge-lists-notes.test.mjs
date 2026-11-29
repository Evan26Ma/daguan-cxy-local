import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createNotesListsService } from '../local-server/notes-lists-service.mjs';
import '../web/knowledge-exam-analysis.js';
import '../web/search-core.js';
import '../web/photo-search-notes.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/5nR5WQAAAABJRU5ErkJggg==';

test('personal list import preserves order, deduplicates, and guards concurrent changes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'daguan-notes-lists-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const known = new Set(['11', '22', '33']);
  const service = createNotesListsService({ dataDir: dir, knownIds: async () => known });
  assert.deepEqual(await service.preview('22,11 22\n未知，999、33'), { questionIds: ['22', '11', '33'], invalid: ['未知', '999'], duplicates: 1 });
  await assert.rejects(service.mutate({ action: 'save-list', revision: 0, title: 'a'.repeat(41), questionIds: [] }), { status: 400 });
  await assert.rejects(service.mutate({ action: 'save-list', revision: 0, title: '我的题单', questionIds: ['777'] }), { status: 400 });
  const created = await service.mutate({ action: 'save-list', revision: 0, title: '我的题单', questionIds: [22, 11, 33] });
  const id = created.changedId;
  await assert.rejects(service.mutate({ action: 'delete-list', revision: 0, id }), { status: 409 });
  await service.mutate({ action: 'position', revision: 1, id, questionId: '11' });
  known.delete('11');
  await service.mutate({ action: 'save-list', revision: 2, id, title: '已重排', questionIds: ['33', '11', '22'] });
  const latest = (await service.read()).lists[id];
  assert.deepEqual(latest.questionIds, ['33', '11', '22']);
  assert.equal(latest.lastQuestionId, '11');
  const pin = await service.mutate({ action: 'official', revision: 3, id: 'official:test', pinned: true });
  assert.deepEqual(pin.data.official['official:test'], { joined: true, pinned: true });
  await service.mutate({ action: 'delete-list', revision: 4, id });
  assert.equal((await service.read()).lists[id], undefined);
});

test('note tag CRUD maintains assignments and images enforce raster signatures and limits', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'daguan-notes-images-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const service = createNotesListsService({ dataDir: dir, knownIds: async () => new Set(['11']) });
  const created = await service.mutate({ action: 'save-tag', revision: 0, name: '二次型' });
  const id = created.changedId;
  await service.mutate({ action: 'note-tags', revision: 1, id: '11', tags: [id, 'preset-0'] });
  await service.mutate({ action: 'save-tag', revision: 2, id, name: '标准形' });
  assert.equal((await service.read()).tags[id].name, '标准形');
  await service.mutate({ action: 'delete-tag', revision: 3, id });
  assert.deepEqual((await service.read()).noteTags['11'], ['preset-0']);
  await assert.rejects(service.mutate({ action: 'delete-tag', revision: 4, id: 'preset-0' }), { status: 400 });
  const valid = await service.uploadAttachment('data:image/png;base64,' + png);
  assert.deepEqual(await service.uploadAttachment('data:image/png;base64,' + png), valid);
  const image = await service.readAttachment(valid.name);
  assert.equal(image.mime, 'image/png');
  assert.equal(image.bytes.toString('base64'), png);
  await assert.rejects(service.readAttachment('../state.json'), { status: 404 });
  await assert.rejects(service.uploadAttachment('data:image/svg+xml;base64,' + png), { status: 400 });
  await assert.rejects(service.uploadAttachment('data:image/jpeg;base64,' + png), { status: 400 });
  await assert.rejects(service.uploadAttachment('data:image/png;base64,' + 'A'.repeat(4_200_000)), { status: 413 });
});

test('true exam rows are range-filtered and weak concepts rank by due relevance then years', async () => {
  const bundle = JSON.parse(await fs.readFile(new URL('../web/data/knowledge_concepts.json', import.meta.url), 'utf8'));
  assert.ok(bundle.examQuestions.some(row => row.exam === '数一' && row.year === 2026));
  assert.ok(bundle.concepts.length);
  const sample = { examQuestions: [
    { questionId: 11, exam: '数一', year: 2020, number: 1, conceptIds: ['first'] },
    { questionId: 12, exam: '数一', year: 2021, number: 1, conceptIds: ['first', 'second'] },
    { questionId: 13, exam: '数一', year: 2020, number: 2, conceptIds: ['second'] },
    { questionId: 14, exam: '数一', year: 2020, number: 3, conceptIds: ['third'] },
    { questionId: 15, exam: '数一', year: 2001, number: 3, conceptIds: ['third'] },
    { questionId: 16, exam: '数二', year: 2020, number: 3, conceptIds: ['third'] },
  ] };
  const { groups, mastered, weakIds } = globalThis.DaguanKnowledgeAnalysis.analyze(sample, '数一', 2017, 2026, {
    11: { mastery: 'not_known' }, 12: { mastery: 'needs_practice' }, 13: { mastery: 'mastered' }, 14: { mastery: 'not_known', blocked: true },
  });
  assert.deepEqual(groups.map(group => group.id), ['first', 'second', 'third']);
  assert.equal(mastered, 1);
  assert.deepEqual(weakIds, ['11', '12']);
});

test('photo result ranking uses existing search index and rejects unrelated text', async () => {
  const raw = JSON.parse(await fs.readFile(new URL('../web/data/search_v2.json', import.meta.url), 'utf8'));
  const api = globalThis.DaguanSearch, index = api.createIndex(raw);
  const source = index.byId.get(129);
  const matches = globalThis.DaguanPhotoNotes.rankImages(api, index, source.stem);
  assert.equal(matches[0].doc.id, 129);
  assert.deepEqual(globalThis.DaguanPhotoNotes.rankImages(api, index, '午餐搭配水杯与巧克力曲奇的简单做法。'), []);
});
