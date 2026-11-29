import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CxyonlyClient } from "../local-server/cxyonly-client.mjs";
import { syncOfficialQuestionBank } from "../local-server/official-question-bank.mjs";

const readJson = async (directory, name) => JSON.parse(await fs.readFile(path.join(directory, name), "utf8"));
const writeJson = async (directory, name, value) => fs.writeFile(path.join(directory, name), JSON.stringify(value));
const response = (value, status = 200) => Response.json(value, { status });
const page = items => ({ code: 0, data: { items, total: items.length, total_pages: 1, page: 1 } });

function makeQuestion(id, properties = {}) {
  return { id, category_id: null, category_ids: [], content_hash: `fixture-${id}`,
    document: { question_type: "essay", stem_md: `题干 ${id}`, answer: { reference_answer_md: "答案" } }, ...properties };
}

async function makeFixture(t) {
  const root = path.resolve(process.platform === "win32" ? "F:/AI/tmp" : os.tmpdir());
  const directory = await fs.mkdtemp(path.join(root, "daguan-catalog-test-"));
  assert.equal(path.dirname(directory), root);
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await Promise.all(["lecture-video-mappings.json", "paradiyu-linear-video.json"].map(file =>
    writeJson(directory, file, { questions: {} })));
  return directory;
}

test("authenticated catalog uses both directories when categories and the retired list return 404", async t => {
  const directory = await makeFixture(t);
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  const visited = new Set();
  globalThis.fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer fixture-credential");
    assert.equal(options.redirect, "error");
    const { pathname } = new URL(url);
    visited.add(pathname);
    if (pathname === "/api/questions") return response(page([makeQuestion(101, { category_id: 321 })]));
    if (pathname === "/api/categories" || pathname === "/api/question-lists/linear-algebra-selected-20261018") {
      return response({}, 404);
    }
    if (pathname === "/api/question-lists/complete/directory") {
      return response({ data: { roots: [{ category_id: 223, label: "高等数学", children: [{ category_id: 321, label: "函数极限与连续" }] }] } });
    }
    if (pathname === "/api/question-lists/mock/directory") {
      return response({ data: { roots: [{ category_id: 2500, label: "模拟卷", children: [{ category_id: 2503, label: "数学三" }] }] } });
    }
    if (pathname === "/api/question-lists/mock/items") return response(page([]));
    assert.fail(`unexpected request: ${pathname}`);
  };
  const result = await syncOfficialQuestionBank({ targetDir: directory, authToken: "fixture-credential" });
  assert.equal(result.total, 1);
  assert.equal(result.unresolvedCategories, 0);
  assert.equal(visited.size, 6);
  const categories = await readJson(directory, "categories.json");
  assert.equal(categories.find(category => category.id === 2500).children[0].name, "数三");
  assert.equal((await readJson(directory, "category_questions.json"))[321][0], 101);
});

test("offline catalog preserves list order, retires revisions and indexes official skills", async t => {
  const targetDir = await makeFixture(t);
  const snapshotDir = path.join(targetDir, "snapshot");
  await fs.mkdir(snapshotDir);
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  globalThis.fetch = () => assert.fail("offline build attempted a network request");

  const order = Array.from({ length: 22 }, (_, index) => index + 101);
  const mock = {
    id: "mock", name: "模拟卷", definition_kind: "explicit",
    directory: { roots: [{ category_id: 2500, label: "模拟卷", children: [{
      category_id: 2503, label: "数三", children: [{ category_id: 2666, label: "张八卷一" }],
    }] }] },
    items: [199, ...order.slice(1)].map((question_id, position) => ({ question_id, position })),
  };
  const sourceQuestions = [...order, 199].map(id => makeQuestion(id, { category_id: 2666, category_ids: [2666] }));
  sourceQuestions.push(makeQuestion(200, { source: "2027 张宇四套卷 数三 第 2 套", subject: "线性代数" }));
  sourceQuestions.push(makeQuestion(201, { source: "900 高等数学 第四章 7" }));
  sourceQuestions.push(makeQuestion(202, { document: { answer: { pending: true } } }));
  const rawLists = { lists: [
    mock,
    {
      id: "curated", name: "臻选大观", definition_kind: "explicit", rules: { source: "fixture" },
      items: [{ question_id: 200, position: 2 }, { question_id: 201, position: 1 }, { question_id: 202, position: 3 }],
    },
  ] };
  const rawConcepts = { subjects: [{ name: "高等数学", chapters: [{ name: "极限", skills: [
    { skill_id: "limits", name: "函数极限", exams: ["数三"], outline_note: "考纲批注" },
  ] }] }], question_concepts: { 200: ["limits"], 202: ["limits"] },
  exam_truth: [{ question_id: 201, exam_type: "数学三", year: 2026, question_number: 1, skill_ids: ["limits"] }] };
  await Promise.all([
    writeJson(snapshotDir, "questions.json", sourceQuestions),
    writeJson(snapshotDir, "official-lists-bundle.json", rawLists),
    writeJson(snapshotDir, "concepts-bundle.json", rawConcepts),
    writeJson(targetDir, "official-mock-orders.json", { version: 1, orders: { 2666: order }, equivalents: { 101: 199 } }),
  ]);
  const result = await syncOfficialQuestionBank({ targetDir, snapshotDir });
  assert.equal(result.total, 25);
  assert.equal(result.skippedPending, 1);
  assert.equal(result.unresolvedCategories, 0);
  const stored = await readJson(targetDir, "category_questions.json");
  assert.deepEqual(stored[2666], [199, ...order.slice(1)]);
  const categories = await readJson(targetDir, "categories.json");
  const math3 = categories.find(category => category.id === 2500).children[0];
  assert.deepEqual(stored[math3.children.find(category => category.name === "修订归档").id], [101]);
  const lists = await readJson(targetDir, "official_lists.json");
  const curated = lists.lists.find(list => list.id === "curated");
  assert.deepEqual(curated.questionIds, [201, 200]);
  assert.deepEqual(curated.filters, { source: "fixture" });
  const knowledge = await readJson(targetDir, "knowledge_concepts.json");
  assert.equal(knowledge.source, "official");
  assert.deepEqual(knowledge.concepts[0], { id: "limits", name: "函数极限", subject: "高等数学", chapter: "极限",
    exams: ["数三"], notes: "考纲批注", aliases: [] });
  assert.deepEqual(knowledge.conceptQuestions.limits, [200, 201]);
  assert.deepEqual(knowledge.examQuestions[0], { questionId: 201, exam: "数三", year: 2026, number: 1, verified: true, conceptIds: ["limits"] });
});

test("WeChat QR proxies a supported image and persists only a verified login", async () => {
  let stored = null;
  let lastState = 0;
  const client = new CxyonlyClient({
    store: { readIntegration: async () => stored, writeIntegration: async value => { stored = value; } },
    fetchImpl: async (url, options) => {
      const { pathname } = new URL(url);
      if (pathname === "/api/auth/wechat-qr/sessions") {
        assert.equal(options.method, "POST");
        return response({ data: { session_id: "remote-session", qr_image_url: "/qr.png", poll_token: "fixture-poll", expires_at: new Date(Date.now() + 60_000).toISOString() } });
      }
      if (pathname === "/qr.png") return new Response(Buffer.from("fake_png"), { headers: { "Content-Type": "image/png" } });
      if (pathname === "/api/auth/wechat-qr/sessions/remote-session") {
        assert.equal(options.headers["X-WeChat-QR-Poll-Token"], "fixture-poll");
        return response({ data: { status: lastState++ === 0 ? "pending" : "scanned" } });
      }
      if (pathname === "/api/auth/wechat-qr/sessions/remote-session/consume") {
        assert.equal(options.method, "POST");
        assert.equal(options.headers["X-WeChat-QR-Poll-Token"], "fixture-poll");
        return response({ data: { access_token: "fixture-token", csrf_token: "fixture-csrf" } });
      }
      if (pathname === "/api/auth/me") {
        assert.equal(options.headers.Authorization, "Bearer fixture-token");
        return response({ user: { name: "fixture", token: "redact-me" } });
      }
      assert.fail(`unexpected request: ${pathname}`);
    },
  });
  const created = await client.createQrSession();
  assert.match(created.qrImageDataUrl, /^data:image\/png;base64,/);
  assert.equal(created.sessionId, "remote-session");
  assert.equal(Object.hasOwn(created, "pollToken"), false);
  assert.equal(stored, null);
  assert.equal((await client.pollQrSession(created.sessionId)).status, "pending");
  const complete = await client.pollQrSession(created.sessionId);
  assert.deepEqual(complete, { status: "authenticated", profile: { name: "fixture" } });
  assert.equal(stored.token, "fixture-token");
  assert.equal(client.csrfToken, "fixture-csrf");
  assert.equal((await client.pollQrSession(created.sessionId)).status, "expired");
});

test("WeChat QR rejects an off-origin image before requesting it", async () => {
  const client = new CxyonlyClient({
    fetchImpl: async url => {
      assert.equal(new URL(url).pathname, "/api/auth/wechat-qr/sessions");
      return response({ data: { session_id: "remote-session", qr_image_url: "https://untrusted.example/qr.png", poll_token: "fixture-poll", expires_at: new Date(Date.now() + 60_000).toISOString() } });
    },
  });
  await assert.rejects(client.createQrSession(), /不受信任的二维码图片来源/);
});
