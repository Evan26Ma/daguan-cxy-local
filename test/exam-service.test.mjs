import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createExamService, publicSession } from "../local-server/exam-service.mjs";

const TEMP_ROOT = process.platform === "win32" ? "F:/AI/tmp" : os.tmpdir();
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const status = expected => error => error.status === expected;
let cleanedBytes = 0;

async function sizeOf(folder) {
  let size = 0;
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    size += entry.isDirectory() ? await sizeOf(file) : (await fs.stat(file)).size;
  }
  return size;
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}

function questions({ prefix = "q", pdf = false } = {}) {
  return Array.from({ length: 22 }, (_, index) => {
    const no = index + 1;
    const kind = no <= 10 ? "choice" : no <= 16 ? "fill" : "essay";
    return { id: `${prefix}${no}`, serial: no, type: no <= 10 && !pdf ? "single_choice" : "subjective",
      category_id: 102, category_ids: [102], category_path: "模拟卷 / 数三 / 测试卷 / 第1套",
      stem: no === 17 ? "17.（本题满分10分）求解。" : `第${no}题题干`, source: `测试卷 第${no}题`,
      options: !pdf && no <= 10 ? ["A", "B", "C", "D"].map(label => ({ label, content_md: label, correct: label === "B" })) : [],
      answer: pdf ? no <= 10 ? "" : "答案与过程见下方原书解析。" : no <= 10 ? "B" : "42",
      explanation: "参考解析", correct_labels: pdf ? [] : no <= 10 ? ["B"] : [],
      ...(pdf ? { pdf_origin: { number: no, original_type: kind, bank: "test-pdf", sha256: "source-sha" },
        pdf_ocr_text: no >= 17 ? `${no}. 本题满分${no === 17 ? 10 : 12}分` : `${no}. PDF题干` } : {}) };
  });
}

async function seedBank(folder, body = questions(), { mock = true, exam = false } = {}) {
  await Promise.all([
    writeJson(path.join(folder, "manifest.json"), { total: body.length, shards: { main: { file: "shards/main.json" } } }),
    writeJson(path.join(folder, "shards/main.json"), body),
    writeJson(path.join(folder, "categories.json"), mock ? [{ id: 100, name: "模拟卷", children: [
      { id: 101, name: "数三", children: [{ id: 102, name: "测试卷第1套", children: [] }] }] }] : []),
    writeJson(path.join(folder, "category_questions.json"), { 102: body.map(question => question.id) }),
    ...(exam ? [writeJson(path.join(folder, "exam_index.json"), { papers: [{ key: "2026数三", year: 2026,
      exam: "数三", items: body.map((question, index) => [index + 1, question.id, 1]) }] })] : []),
  ]);
}

async function fixture(t, body = questions(), bankOptions) {
  await fs.mkdir(TEMP_ROOT, { recursive: true });
  const folder = await fs.mkdtemp(path.join(TEMP_ROOT, "daguan-exam-service-"));
  const dataDir = path.join(folder, "data");
  const bank = path.join(folder, "bank");
  await seedBank(bank, body, bankOptions);
  await fs.mkdir(dataDir);
  let clock = 1_800_000_000_000;
  let activeBank = "bank-one";
  const options = { dataDir, bundledDataDir: bank, getActiveBankId: () => activeBank,
    bankRoot: id => id === "bank-one" ? bank : path.join(folder, id), now: () => clock };
  const services = [];
  const open = async () => { const service = await createExamService(options); services.push(service); return service; };
  t.after(async () => {
    for (const service of services) await service.close();
    cleanedBytes += await sizeOf(folder);
    await fs.rm(folder, { recursive: true, force: true });
  });
  return { folder, dataDir, bank, options, open, service: await open(),
    time: value => { clock = value; }, active: value => { activeBank = value; } };
}

test("整卷启动与预览：active严格隐藏答案，公共快照和摘要字段稳定", async t => {
  const f = await fixture(t);
  const [paper] = await f.service.listPapers();
  assert.equal(paper.id, "mock:102");
  assert.equal(paper.categoryId, 102);
  assert.equal(paper.bankId, "bank-one");
  assert.equal(paper.questionCount, 22);
  assert.equal(paper.totalScore, 150);
  const preview = await f.service.previewPaper(paper.id);
  assert.equal(preview.durationMinutes, 180);
  assert.equal(preview.categoryId, 102);
  const session = await f.service.start({ paperId: paper.id, profileId: "exam-profile" });
  assert.equal(session.deadline, session.startedAt + 180 * 60_000);
  assert.equal(session.submittedAt, null);
  assert.equal(session.revision, 1);
  assert.equal(session.profileId, "exam-profile");
  assert.equal(session.questions[10].kind, "fill");
  assert.equal(session.questions[16].kind, "essay");
  assert.deepEqual(Object.keys(session).sort(), ["id", "paperId", "title", "bankId", "status", "startedAt", "deadline",
    "submittedAt", "durationMinutes", "revision", "currentIndex", "view", "profileId", "questions", "answers", "attachments", "grading"].sort());
  for (const visible of [preview, session]) {
    const json = JSON.stringify(visible);
    for (const hidden of ["correct_labels", "explanation", '"answer"', '"correct"', "pdf_origin"]) assert.ok(!json.includes(hidden), hidden);
  }
  const raw = await f.service.getRaw(session.id);
  assert.deepEqual(raw.questions[0].correct_labels, ["B"]);
  assert.equal(raw.questions[0].answerReliable, true);
  raw.questions[0].answer = "changed externally";
  assert.equal((await f.service.getRaw(session.id)).questions[0].answer, "B");
  assert.deepEqual(publicSession(await f.service.getRaw(session.id)), session);
  assert.equal((await f.service.listSessions())[0].questionCount, 22);
  const submitted = await f.service.submit(session.id, { expectedRevision: 1 });
  assert.equal(submitted.questions[0].answer, "B");
  assert.equal(submitted.questions[0].explanation, "参考解析");
  assert.ok(!JSON.stringify(submitted).includes("correct_labels"));
});

test("PDF原题型优先：主观存储的选择题生成A-D，填空占位不标可靠，题号优先PDF", async t => {
  const body = questions({ pdf: true }).reverse();
  body.forEach(question => { question.serial = 99; });
  const f = await fixture(t, body);
  const session = await f.service.start({ paperId: "mock:102" });
  assert.deepEqual(session.questions.map(question => question.no), Array.from({ length: 22 }, (_, i) => i + 1));
  assert.equal(session.questions[0].kind, "choice");
  assert.deepEqual(session.questions[0].options.map(option => option.label), ["A", "B", "C", "D"]);
  assert.equal(session.questions[10].kind, "fill");
  assert.equal(session.questions[16].kind, "essay");
  const raw = await f.service.getRaw(session.id);
  assert.equal(raw.questions[0].answerReliable, false);
  assert.equal(raw.questions[10].answerReliable, false);
  assert.deepEqual(raw.questions[0].correct_labels, []);
  assert.equal(raw.questions[16].scoreBasis, "ocr");
  assert.equal(raw.questions[0].scoreBasis, "exam-2021");
  assert.equal(raw.questions[0].pdf_origin.bank, "test-pdf");
  assert.ok(raw.questions[0].pdf_ocr_text);
});

test("题号不猜：不足22、未知题号、重复题号都不发布，真题只接收完整可信exam_index", async t => {
  const f = await fixture(t, questions(), { mock: true, exam: true });
  assert.equal((await f.service.listPapers()).length, 2);
  const body = questions();
  delete body[3].serial;
  await seedBank(f.bank, body);
  assert.deepEqual((await f.service.listPapers()).map(paper => paper.id), ["exam:2026数三"]);
  body[3].serial = 2;
  await seedBank(f.bank, body);
  assert.equal((await f.service.listPapers()).length, 1);
  await seedBank(f.bank, body.slice(0, 21), { exam: true });
  assert.deepEqual(await f.service.listPapers(), []);
  await seedBank(f.bank, questions(), { exam: true });
  const examFile = path.join(f.bank, "exam_index.json");
  const index = JSON.parse(await fs.readFile(examFile, "utf8"));
  index.papers[0].items[4][2] = 0;
  await writeJson(examFile, index);
  assert.deepEqual((await f.service.listPapers()).map(paper => paper.id), ["mock:102"]);
});

test("active bank与只读overlay：旧7599静态目录不代替当前bank，overlay补齐李林卷", async t => {
  const f = await fixture(t);
  const original = await f.service.start({ paperId: "mock:102" });
  const second = path.join(f.folder, "bank-two");
  const secondBody = questions({ prefix: "active-" });
  secondBody[0].stem = "active-bank-content";
  await seedBank(second, secondBody, { mock: false });
  const overlayQuestions = questions({ prefix: "pdf-", pdf: true }).map(question => ({ ...question,
    category_id: 9900501, category_path: "模拟卷 / 数三 / 李林四套卷（2026·含解析） / 第1套" }));
  await writeJson(path.join(f.bank, "local_question_banks/lilin.json"), { id: "lilin", rootCategory: { name: "李林" },
    chapters: [{ id: 9900501, name: "第1套" }], questions: overlayQuestions });
  const before = await fs.readFile(path.join(second, "manifest.json"));
  f.active("bank-two");
  const papers = await f.service.listPapers();
  assert.deepEqual(papers.map(paper => paper.id), ["mock:9900501"]);
  assert.equal(papers[0].bankId, "bank-two");
  assert.equal((await f.service.start({ paperId: papers[0].id })).questions[0].id, "pdf-1");
  assert.deepEqual(await fs.readFile(path.join(second, "manifest.json")), before);
  assert.deepEqual((await f.service.getSession(original.id)).questions, original.questions);
  assert.equal((await f.service.getRaw(original.id)).bankId, "bank-one");
});

test("分值、时长、字数与题目字段校验：失败整批不落盘", async t => {
  const f = await fixture(t);
  for (const value of [-1, 101, NaN, Infinity, "5", 0.001]) {
    await assert.rejects(f.service.start({ paperId: "mock:102", scores: { q1: value } }), status(400));
  }
  for (const durationMinutes of [0, 721, 1.5, "180"]) {
    await assert.rejects(f.service.start({ paperId: "mock:102", durationMinutes }), status(400));
  }
  await assert.rejects(f.service.start({ paperId: "mock:102", scores: { missing: 5 } }), status(400));
  const session = await f.service.start({ paperId: "mock:102", scores: { q1: 6.25, q2: 0 } });
  assert.equal(session.questions[0].score, 6.25);
  assert.equal(session.questions[0].scoreBasis, "custom");
  const file = path.join(f.dataDir, "exams", `${session.id}.json`);
  const bytes = await fs.readFile(file);
  for (const extra of [{ answers: { q1: { text: "x".repeat(20_001) } } }, { answers: { q1: { choice: ["Z"] } } },
    { answers: { q1: { choice: ["A", "A"] } } }, { answers: { q11: { choice: ["A"] } } },
    { answers: { missing: { text: "x" } } }, { answers: { q1: { flagged: "yes" } } },
    { answers: { q1: { attachmentIds: ["../file"] } } }, { currentIndex: 22 }, { view: "wrong" }]) {
    await assert.rejects(f.service.patchSession(session.id, { expectedRevision: 1, ...extra }), status(400));
    assert.deepEqual(await fs.readFile(file), bytes);
  }
  const saved = await f.service.patchSession(session.id, { expectedRevision: 1, answers: { q11: { text: "文".repeat(20_000) } }, view: "single", currentIndex: 10 });
  assert.equal(saved.answers.q11.text.length, 20_000);
  assert.equal(saved.currentIndex, 10);
});

test("保存恢复/CAS：同题并发只接受一个版本，冲突携带公开current且不吞旧答案", async t => {
  const f = await fixture(t);
  const session = await f.service.start({ paperId: "mock:102" });
  const updates = await Promise.allSettled(["first", "second"].map(value => f.service.patchSession(session.id,
    { expectedRevision: 1, answers: { q1: { text: value, choice: ["A"], flagged: true } } })));
  assert.equal(updates.filter(result => result.status === "fulfilled").length, 1);
  const conflict = updates.find(result => result.status === "rejected").reason;
  assert.equal(conflict.status, 409);
  assert.equal(conflict.current.revision, 2);
  assert.equal(conflict.current.questions[0].answer, undefined);
  const saved = await f.service.getSession(session.id);
  assert.equal(saved.answers.q1.text, "first");
  await f.service.close();
  const restored = await f.open();
  assert.deepEqual(await restored.getSession(session.id), saved);
  assert.equal((await restored.listRaw()).length, 1);
  const raw = await restored.mutate(session.id, async draft => {
    await new Promise(resolve => setImmediate(resolve));
    draft.grading.jobId = "pending-job";
  });
  assert.equal(raw.revision, 3);
  assert.equal(raw.grading.jobId, "pending-job");
  const results = await Promise.all(Array.from({ length: 4 }, () => restored.mutate(session.id, draft => {
    draft.grading.counter = (draft.grading.counter || 0) + 1;
  })));
  assert.equal(results.at(-1).grading.counter, 4);
  await assert.rejects(restored.patchSession(session.id, { answers: {} }), status(400));
});

test("deadline重启补交卷/重复提交：GET、PATCH、submit由服务器锁原截止时刻", async t => {
  const f = await fixture(t);
  const first = await f.service.start({ paperId: "mock:102", durationMinutes: 1 });
  await f.service.patchSession(first.id, { expectedRevision: 1, answers: { q1: { text: "saved-before-deadline" } } });
  await f.service.close();
  f.time(first.deadline + 10_000);
  const restored = await f.open();
  const expired = await restored.getSession(first.id);
  assert.equal(expired.status, "submitted");
  assert.equal(expired.submittedAt, first.deadline);
  assert.equal(expired.revision, 3);
  await assert.rejects(restored.patchSession(first.id, { expectedRevision: 2, answers: { q1: { text: "offline-overwrite" } } }), status(410));
  assert.equal((await restored.getSession(first.id)).answers.q1.text, "saved-before-deadline");
  assert.deepEqual(await restored.submit(first.id, { expectedRevision: 1 }), expired);
  assert.deepEqual(await restored.submit(first.id), expired);
  const second = await restored.start({ paperId: "mock:102", durationMinutes: 1 });
  f.time(second.deadline);
  const submitted = await restored.submit(second.id, { expectedRevision: 1 });
  assert.equal(submitted.submittedAt, second.deadline);
  assert.equal(submitted.revision, 2);
  const third = await restored.start({ paperId: "mock:102", durationMinutes: 1 });
  f.time(third.deadline);
  await assert.rejects(restored.patchSession(third.id, { expectedRevision: 1, answers: { q1: { text: "late" } } }), status(410));
  assert.equal((await restored.getRaw(third.id)).answers.q1.text, "");
});

test("未超时交卷必须校验CAS，重复交卷幂等且已提交禁止写答案", async t => {
  const f = await fixture(t);
  const session = await f.service.start({ paperId: "mock:102" });
  await f.service.patchSession(session.id, { expectedRevision: 1, answers: { q1: { choice: ["B"] } } });
  await assert.rejects(f.service.submit(session.id, { expectedRevision: 1 }), status(409));
  const submitted = await f.service.submit(session.id, { expectedRevision: 2 });
  await assert.rejects(f.service.patchSession(session.id, { expectedRevision: 3, answers: {} }), status(409));
  assert.deepEqual(await f.service.submit(session.id, { expectedRevision: 1 }), submitted);
});

test("附件签名/大小/数量：自动登记且无公开path，跨会话或穿越读取被拒", async t => {
  const f = await fixture(t);
  const session = await f.service.start({ paperId: "mock:102" });
  for (const dataUrl of ["https://example.org/a.png", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,aGVsbG8=", PNG.replace("image/png", "image/jpeg"), "data:image/png;base64,!!!"]) {
    await assert.rejects(f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl }), status(400));
  }
  const oversized = Buffer.alloc(3 * 1024 * 1024 + 1);
  await assert.rejects(f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl: `data:image/png;base64,${oversized.toString("base64")}` }), status(413));
  await assert.rejects(f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl: PNG, name: "../evil.png" }), status(400));
  assert.equal((await f.service.getSession(session.id)).revision, 1);
  const upload = await f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl: PNG, name: "答题.png" });
  assert.equal(upload.session.revision, 2);
  assert.deepEqual(upload.session.answers.q1.attachmentIds, [upload.attachment.id]);
  assert.equal(upload.attachment.url, `/api/exams/sessions/${session.id}/attachments/${upload.attachment.id}`);
  assert.ok(!JSON.stringify(upload).includes("fileName"));
  assert.ok(!JSON.stringify(upload).includes(f.folder));
  const attachment = await f.service.getAttachment(session.id, upload.attachment.id);
  assert.equal(attachment.mime, "image/png");
  assert.deepEqual(await fs.readFile(attachment.path), Buffer.from(PNG.split(",")[1], "base64"));
  const other = await f.service.start({ paperId: "mock:102" });
  await assert.rejects(f.service.getAttachment(other.id, upload.attachment.id), status(404));
  await assert.rejects(f.service.getAttachment(session.id, "../escape"), status(400));
  await assert.rejects(f.service.getSession("../escape"), status(400));
  await assert.rejects(f.service.patchSession(session.id, { expectedRevision: 1, answers: { q1: { attachmentIds: [] } } }), status(409));
  for (let i = 1; i < 6; i++) await f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl: PNG });
  await assert.rejects(f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl: PNG }), status(413));
  const raw = await f.service.getRaw(session.id);
  assert.equal(raw.attachments.length, 6);
  await f.service.submit(session.id);
  await assert.rejects(f.service.uploadAttachment(session.id, { questionId: "q2", dataUrl: PNG }), status(409));
  await f.service.close();
  const restored = await f.open();
  assert.deepEqual(await restored.getAttachment(session.id, upload.attachment.id), attachment);
});

test("人工分数仅提交后：保留AI原建议并持久化manualScore/manualComment", async t => {
  const f = await fixture(t);
  const session = await f.service.start({ paperId: "mock:102" });
  await assert.rejects(f.service.updateScore(session.id, { questionId: "q1", score: 3 }), status(409));
  await f.service.submit(session.id);
  await f.service.mutate(session.id, draft => {
    draft.grading = { status: "partial", results: { q1: { status: "completed", score: 2, maxScore: 5,
      feedback: "AI建议", referenceAnswer: "B", basis: "official", needsReview: false } } };
  });
  for (const score of [-1, 6, NaN, "3"]) await assert.rejects(f.service.updateScore(session.id, { questionId: "q1", score }), status(400));
  const manual = await f.service.updateScore(session.id, { questionId: "q1", score: 4, comment: "人工复核" });
  assert.equal(manual.grading.results.q1.aiScore, 2);
  assert.equal(manual.grading.results.q1.manualScore, 4);
  assert.equal(manual.grading.results.q1.manualComment, "人工复核");
  assert.equal(manual.grading.results.q1.feedback, "AI建议");
  assert.equal(manual.grading.totalScore, 4);
  const second = await f.service.updateScore(session.id, { questionId: "q1", score: 5 });
  assert.equal(second.grading.results.q1.aiScore, 2);
});

test("损坏拒覆：服务运行中和重启后都保留损坏JSON字节", async t => {
  const f = await fixture(t);
  const session = await f.service.start({ paperId: "mock:102" });
  const file = path.join(f.dataDir, "exams", `${session.id}.json`);
  const broken = '{"id":"truncated';
  await fs.writeFile(file, broken);
  await assert.rejects(f.service.patchSession(session.id, { expectedRevision: 1, answers: { q1: { text: "new" } } }), status(500));
  assert.equal(await fs.readFile(file, "utf8"), broken);
  await f.service.close();
  await assert.rejects(f.open(), status(500));
  assert.equal(await fs.readFile(file, "utf8"), broken);
  const invalid = { ...(await JSON.parse(JSON.stringify(session))), schemaVersion: 1, deadline: 1 };
  await writeJson(file, invalid);
  await assert.rejects(f.open(), status(500));
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), invalid);
});

test("独立学习数据：完整考试、附件和评分流程后旧学习state字节不变", async t => {
  const f = await fixture(t);
  const learning = Buffer.from('{"revision":8,"answers":{"legacy":{"text":"keep"}},"annotations":"本机记录"}\n');
  const file = path.join(f.dataDir, "state.json");
  await fs.writeFile(file, learning);
  const session = await f.service.start({ paperId: "mock:102" });
  const upload = await f.service.uploadAttachment(session.id, { questionId: "q1", dataUrl: PNG });
  const saved = await f.service.patchSession(session.id, { expectedRevision: upload.session.revision,
    answers: { q1: { choice: ["B"], text: "考试答案", flagged: true, attachmentIds: [upload.attachment.id] } } });
  await f.service.submit(session.id, { expectedRevision: saved.revision });
  await f.service.updateScore(session.id, { questionId: "q1", score: 5 });
  await f.service.close();
  await f.open();
  assert.deepEqual(await fs.readFile(file), learning);
  assert.deepEqual((await fs.readdir(f.dataDir)).sort(), ["exams", "state.json"]);
});

test.after(() => {
  process.stdout.write(`exam-service fixtures cleaned: ${cleanedBytes} bytes\n`);
});
