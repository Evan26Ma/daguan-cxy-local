import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import "../web/smart-paper-print.js";

const { questionKind, examRowsFromIndex } = globalThis.DaguanSmartPaper;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_TEXT = 20_000;
const IMAGE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = value => structuredClone(value);

function fail(status, code, message, current) {
  const error = new Error(message);
  Object.assign(error, { status, statusCode: status, code });
  if (current) error.current = current;
  return error;
}

function uuid(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw fail(400, "INVALID_ID", "考试或附件 ID 必须是 UUID");
  return value;
}

function text(value, limit, field, { optional = false } = {}) {
  if (optional && value === undefined) return undefined;
  if (typeof value !== "string" || value.length > limit || value.includes("\0")) {
    throw fail(400, "INVALID_TEXT", `${field}必须是至多 ${limit} 字的文本`);
  }
  return value;
}

function validScore(value, max = 100) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

function duration(value) {
  if (!Number.isInteger(value) || value < 1 || value > 720) {
    throw fail(400, "INVALID_DURATION", "考试时长必须是 1 至 720 的整数分钟");
  }
  return value;
}

async function readJson(file, optional = false) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (optional && error.code === "ENOENT") return null;
    if (error instanceof SyntaxError) throw fail(500, "CORRUPT_DATA", "JSON 数据损坏，已停止读取和覆盖");
    throw error;
  }
}

function safeBankFile(root, relative) {
  if (typeof relative !== "string" || !relative || path.isAbsolute(relative) ||
      /^[a-z]:/i.test(relative) || relative.split(/[\\/]/).some(part => part === "..")) {
    throw fail(500, "INVALID_BANK", "题库分片路径不合法");
  }
  const resolved = path.resolve(root, relative);
  if (!resolved.startsWith(path.resolve(root) + path.sep)) throw fail(500, "INVALID_BANK", "题库分片越界");
  return resolved;
}

function numberedQuestion(question) {
  const value = question.pdf_origin && own(question.pdf_origin, "number")
    ? question.pdf_origin.number : question.serial;
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isInteger(number) && number > 0 ? number : null;
}

function completeSequence(entries, count) {
  return entries.length === count && new Set(entries.map(entry => entry.id)).size === count &&
    new Set(entries.map(entry => entry.no)).size === count &&
    entries.every(entry => Number.isInteger(entry.no) && entry.no >= 1 && entry.no <= count);
}

function originalKind(question, no, year) {
  const original = question.pdf_origin?.original_type;
  if (["choice", "single_choice", "multiple_choice"].includes(original)) return "choice";
  if (["fill", "fill_in", "fill_blank"].includes(original)) return "fill";
  if (["essay", "solution", "subjective"].includes(original)) return "essay";
  if (["single_choice", "multiple_choice", "choice"].includes(question.type)) return "choice";
  if (["fill", "fill_in", "fill_blank"].includes(question.type)) return "fill";
  const choices = year >= 2021 ? 10 : year >= 2008 ? 8 : year === 2007 ? 10 : year ? 8 : 10;
  if (year && year < 2007) return no <= 6 ? "fill" : no <= 6 + choices ? "choice" : "essay";
  return no <= choices ? "choice" : no <= choices + 6 ? "fill" : "essay";
}

function scoreFromText(question) {
  const body = `${question.stem || ""}\n${question.pdf_ocr_text || ""}`;
  const match = /本题\s*(?:满分|分值|共)\s*[:：]?\s*(\d+(?:\.\d{1,2})?)\s*分/.exec(body);
  return match && validScore(Number(match[1])) ? Number(match[1]) : null;
}

function placeholderAnswer(value) {
  return !String(value || "").trim() || /(?:答案|过程|解答).{0,12}(?:见|参考).{0,12}(?:下方|原书|解析|图片)|(?:待补充|暂无答案|答案待)/.test(value);
}

function snapshotQuestion(question, no, { year, modern }) {
  const kind = originalKind(question, no, year);
  let options = (Array.isArray(question.options) ? question.options : []).map((option, index) => ({
    id: String(option.id ?? `opt-${index}`),
    label: String(option.label || "").trim().toUpperCase(),
    content_md: String(option.content_md ?? option.content ?? option.text ?? ""),
  })).filter(option => /^[A-Z]$/.test(option.label));
  if (kind === "choice" && !options.length) {
    options = ["A", "B", "C", "D"].map(label => ({ id: `opt-${label.toLowerCase()}`, label, content_md: `见题图 ${label} 项` }));
  }
  const labels = Array.isArray(question.correct_labels)
    ? [...new Set(question.correct_labels.map(label => String(label).trim().toUpperCase()))] : [];
  const reliable = kind === "choice"
    ? labels.length > 0 && labels.every(label => options.some(option => option.label === label))
    : !placeholderAnswer(question.answer);
  const explicitScore = scoreFromText(question);
  return {
    ...clone(question), id: String(question.id), no, kind,
    score: explicitScore ?? (no <= 16 ? 5 : no === 17 ? 10 : 12),
    scoreBasis: explicitScore !== null ? "ocr" : modern ? "exam-2021" : "default",
    stem: String(question.stem || ""), options, source: String(question.source || ""),
    answer: String(question.answer || ""), explanation: String(question.explanation || ""),
    correct_labels: labels, answerReliable: question.answerReliable !== false && reliable,
  };
}

function publicQuestion(question, submitted = false) {
  const result = {};
  for (const key of ["id", "no", "kind", "score", "scoreBasis", "stem", "options", "source"]) result[key] = clone(question[key]);
  if (submitted) {
    result.answer = question.answer || "";
    result.explanation = question.explanation || "";
  }
  return result;
}

function attachmentUrl(sessionId, attachmentId) {
  return `/api/exams/sessions/${sessionId}/attachments/${attachmentId}`;
}

function publicAttachment(sessionId, attachment) {
  return { id: attachment.id, questionId: attachment.questionId, name: attachment.name, mime: attachment.mime,
    url: attachmentUrl(sessionId, attachment.id) };
}

/** Only the explicit public shape is returned; source metadata and answer labels stay in the snapshot. */
export function publicSession(raw) {
  const result = {};
  for (const key of ["id", "paperId", "title", "bankId", "status", "startedAt", "deadline", "submittedAt",
    "durationMinutes", "revision", "currentIndex", "view", "profileId"]) result[key] = clone(raw[key]);
  result.questions = raw.questions.map(question => publicQuestion(question, raw.status === "submitted"));
  result.answers = clone(raw.answers);
  result.attachments = raw.attachments.map(attachment => publicAttachment(raw.id, attachment));
  result.grading = raw.status === "active" ? { status: "idle", results: {} } : clone(raw.grading);
  return result;
}

async function paperCatalog(bankId, root, bundledDataDir) {
  const [manifest, categories, members, examIndex] = await Promise.all([
    readJson(path.join(root, "manifest.json")), readJson(path.join(root, "categories.json")),
    readJson(path.join(root, "category_questions.json")), readJson(path.join(root, "exam_index.json"), true),
  ]);
  if (!object(manifest?.shards) || !Array.isArray(categories) || !object(members)) {
    throw fail(500, "INVALID_BANK", "题库 manifest 或分类格式不合法");
  }
  const questions = new Map();
  for (const meta of Object.values(manifest.shards)) {
    const shard = await readJson(safeBankFile(root, meta.file));
    if (!Array.isArray(shard)) throw fail(500, "INVALID_BANK", "题库分片格式不合法");
    for (const question of shard) {
      if (question?.id == null || !object(question)) throw fail(500, "INVALID_BANK", "题目缺少 ID");
      questions.set(String(question.id), question);
    }
  }
  const papers = new Map();
  function addPaper(id, title, entries, year, categoryId = null) {
    const body = entries.map(entry => questions.get(entry.id));
    const modern = year >= 2021 || /(?:20(?:2[1-9]|[3-9]\d)|(?:^|[ /·])2[1-9](?=张|押|李|LYF|Beyond))/i.test(title) ||
      (body.every(question => question.pdf_origin?.original_type) &&
       scoreFromText(body[16] || {}) === 10 && body.slice(17).every(question => scoreFromText(question) === 12));
    const snapshot = entries.map(entry => snapshotQuestion(questions.get(entry.id), entry.no, { year, modern }));
    const bases = new Set(snapshot.map(question => question.scoreBasis));
    papers.set(id, { id, title, bankId, categoryId, durationMinutes: 180, questionCount: snapshot.length,
      totalScore: Math.round(snapshot.reduce((sum, question) => sum + question.score, 0) * 100) / 100,
      scoreBasis: bases.size === 1 ? [...bases][0] : "mixed", questions: snapshot });
  }
  function addMock(id, title, ids) {
    if (!Array.isArray(ids) || ids.length !== 22 || ids.some(id => !questions.has(String(id)))) return;
    const entries = ids.map(id => ({ id: String(id), no: numberedQuestion(questions.get(String(id))) }));
    if (!completeSequence(entries, 22)) return;
    entries.sort((left, right) => left.no - right.no);
    const year = Number(/(?:19|20)\d{2}/.exec(title)?.[0]) || undefined;
    addPaper(`mock:${id}`, title, entries, year, id);
  }
  function walk(nodes, ancestors = []) {
    for (const category of nodes) {
      const names = [...ancestors, category.name];
      if (!(category.children || []).length && (names.some(name => /模拟/.test(name)) || names[0] === "模拟哥专区")) {
        addMock(category.id, names.join(" / "), members[String(category.id)]);
      }
      walk(category.children || [], names);
    }
  }
  walk(categories);

  // Overlays are read-only supplements. Active-bank records win when already merged by the updater.
  const overlayRoots = [...new Set([root, bundledDataDir].filter(Boolean).map(dir => path.resolve(dir)))];
  const seenOverlays = new Set();
  for (const overlayRoot of overlayRoots) {
    const folder = path.join(overlayRoot, "local_question_banks");
    let files;
    try { files = (await fs.readdir(folder)).filter(file => file.endsWith(".json")).sort(); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    for (const file of files) {
      const overlay = await readJson(path.join(folder, file));
      if (!Array.isArray(overlay.questions) || !Array.isArray(overlay.chapters) || seenOverlays.has(overlay.id || file)) continue;
      seenOverlays.add(overlay.id || file);
      if (!overlay.questions.some(question => question.pdf_origin || /模拟/.test(question.category_path || ""))) continue;
      for (const question of overlay.questions) if (!questions.has(String(question.id))) questions.set(String(question.id), question);
      for (const chapter of overlay.chapters) {
        if (papers.has(`mock:${chapter.id}`)) continue;
        const chapterQuestions = overlay.questions.filter(question => String(question.category_id) === String(chapter.id));
        const title = chapterQuestions[0]?.category_path || `${overlay.rootCategory?.name || overlay.id} / ${chapter.name}`;
        addMock(chapter.id, title, chapterQuestions.map(question => question.id));
      }
    }
  }

  for (const paper of examIndex?.papers || []) {
    const entries = (paper.items || []).map(item => Array.isArray(item)
      ? { no: item[0], id: String(item[1]), confidence: item[2] }
      : { no: item.no, id: String(item.id), confidence: item.c ?? item.confidence });
    const historicalCounts = { 2007: 24, 2006: 23, 2005: 23, 2004: 23, 2003: 22, 2002: 20, 2001: 20, 2000: 21 };
    const expectedCount = paper.year >= 2021 ? 22 : paper.year >= 2008 ? 23 :
      historicalCounts[paper.year] || Number(paper.questionCount || paper.total);
    if (!expectedCount || !completeSequence(entries, expectedCount) || entries.some(entry =>
      !questions.has(entry.id) || entry.confidence !== 1)) continue;
    entries.sort((left, right) => left.no - right.no);
    addPaper(`exam:${paper.key}`, paper.title || `${paper.year} ${paper.exam}${paper.variant ? ` (${paper.variant})` : ""}`,
      entries, Number(paper.year));
  }
  return papers;
}

function validateRaw(raw, id) {
  const corrupt = () => { throw fail(500, "CORRUPT_SESSION", "考试文件损坏，拒绝覆盖"); };
  if (!object(raw) || raw.schemaVersion !== 1 || raw.id !== id || !UUID.test(raw.id) ||
      !["active", "submitted"].includes(raw.status) || !Number.isSafeInteger(raw.revision) || raw.revision < 1 ||
      !Number.isSafeInteger(raw.startedAt) || !Number.isSafeInteger(raw.deadline) ||
      !Number.isInteger(raw.durationMinutes) || raw.durationMinutes < 1 || raw.durationMinutes > 720 ||
      raw.deadline !== raw.startedAt + raw.durationMinutes * 60_000 ||
      (raw.status === "submitted" ? !Number.isSafeInteger(raw.submittedAt) || raw.submittedAt > raw.deadline || raw.submittedAt < raw.startedAt : raw.submittedAt !== null) ||
      typeof raw.paperId !== "string" || typeof raw.title !== "string" || typeof raw.bankId !== "string" ||
      !Array.isArray(raw.questions) || !raw.questions.length || !object(raw.answers) || !Array.isArray(raw.attachments) ||
      !object(raw.grading) || !object(raw.grading.results) || typeof raw.grading.status !== "string" ||
      !["all", "single"].includes(raw.view) || !Number.isInteger(raw.currentIndex) || raw.currentIndex < 0 ||
      raw.currentIndex >= raw.questions.length) corrupt();
  const ids = new Set();
  for (const question of raw.questions) {
    if (!object(question) || typeof question.id !== "string" || ids.has(question.id) || !validScore(question.score) ||
        !["choice", "fill", "essay"].includes(question.kind) || !Array.isArray(question.options)) corrupt();
    ids.add(question.id);
  }
  const attachments = new Map();
  for (const attachment of raw.attachments) {
    if (!object(attachment) || !UUID.test(attachment.id) || attachments.has(attachment.id) ||
        !ids.has(attachment.questionId) || !own(IMAGE_EXTENSIONS, attachment.mime) ||
        attachment.fileName !== `${attachment.id}.${IMAGE_EXTENSIONS[attachment.mime]}` ||
        typeof attachment.name !== "string") corrupt();
    attachments.set(attachment.id, attachment);
  }
  if (Object.keys(raw.answers).length !== ids.size) corrupt();
  for (const [questionId, answer] of Object.entries(raw.answers)) {
    if (!ids.has(questionId) || !object(answer) || !Array.isArray(answer.choice) ||
        typeof answer.text !== "string" || answer.text.length > MAX_TEXT || typeof answer.flagged !== "boolean" ||
        !Number.isSafeInteger(answer.updatedAt) || !Array.isArray(answer.attachmentIds) || answer.attachmentIds.length > 6 ||
        new Set(answer.attachmentIds).size !== answer.attachmentIds.length ||
        answer.attachmentIds.some(id => attachments.get(id)?.questionId !== questionId)) corrupt();
  }
  return raw;
}

export function decodeStudyImage(dataUrl) {
  if (typeof dataUrl !== "string") throw fail(400, "INVALID_IMAGE", "附件必须是图片 data URL");
  if (dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) throw fail(413, "ATTACHMENT_TOO_LARGE", "每张附件不得超过 3 MiB");
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
  if (!match || !match[2] || match[2].length % 4 === 1) throw fail(400, "INVALID_IMAGE", "仅支持 PNG、JPEG、WEBP 的 base64 图片");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > MAX_IMAGE_BYTES) throw fail(413, "ATTACHMENT_TOO_LARGE", "每张附件不得超过 3 MiB");
  if (bytes.toString("base64").replace(/=+$/, "") !== match[2].replace(/=+$/, "")) throw fail(400, "INVALID_IMAGE", "图片 base64 编码不合法");
  const signatures = {
    "image/png": bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/jpeg": bytes.length >= 5 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
      bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217,
    "image/webp": bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16)),
  };
  if (!signatures[match[1]]) throw fail(400, "INVALID_IMAGE", "图片内容签名与声明类型不符");
  return { mime: match[1], bytes };
}

/** Independent exam snapshots; never reads or writes the learning store. */
export async function createExamService({ dataDir, bundledDataDir, getActiveBankId, bankRoot, getProgress = async () => ({}), now = Date.now }) {
  if (!path.isAbsolute(dataDir) || typeof getActiveBankId !== "function" || typeof bankRoot !== "function" || typeof now !== "function") {
    throw new TypeError("createExamService requires an absolute dataDir, getActiveBankId, bankRoot and now");
  }
  const root = path.join(dataDir, "exams");
  await fs.mkdir(root, { recursive: true });
  if ((await fs.lstat(root)).isSymbolicLink()) throw fail(500, "UNSAFE_PATH", "考试目录不能是符号链接");
  const queues = new Map();
  const timers = new Map();
  let closed = false;
  const filename = id => path.join(root, `${uuid(id)}.json`);
  const currentTime = () => {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("now() must return a non-negative millisecond timestamp");
    return value;
  };

  function serial(id, fn) {
    uuid(id);
    if (closed) return Promise.reject(fail(503, "SERVICE_CLOSED", "考试服务已关闭"));
    const task = (queues.get(id) || Promise.resolve()).catch(() => {}).then(fn);
    queues.set(id, task);
    task.finally(() => { if (queues.get(id) === task) queues.delete(id); }).catch(() => {});
    return task;
  }

  async function readRaw(id) {
    const file = filename(id);
    try {
      if ((await fs.lstat(file)).isSymbolicLink()) throw fail(500, "UNSAFE_PATH", "考试文件不能是符号链接");
      return validateRaw(await readJson(file), id);
    } catch (error) {
      if (error.code === "ENOENT") throw fail(404, "SESSION_NOT_FOUND", "考试不存在");
      throw error;
    }
  }

  function schedule(raw) {
    clearTimeout(timers.get(raw.id));
    timers.delete(raw.id);
    if (closed || raw.status !== "active") return;
    const timer = setTimeout(() => {
      timers.delete(raw.id);
      getRaw(raw.id).catch(() => { /* Failed reads never overwrite a damaged snapshot; a later request retries. */ });
    }, Math.max(1, Math.min(raw.deadline - currentTime(), 2_147_483_647)));
    timer.unref?.();
    timers.set(raw.id, timer);
  }

  async function persist(next, previous = null) {
    validateRaw(next, next.id);
    const file = filename(next.id);
    if (previous) {
      const disk = await readRaw(next.id);
      if (disk.revision !== previous.revision) throw fail(409, "REVISION_CONFLICT", "考试版本已变化", publicSession(disk));
    } else {
      try { await fs.lstat(file); throw fail(409, "SESSION_EXISTS", "考试 ID 已存在"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const temporary = path.join(root, `${next.id}.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await fs.open(temporary, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(next)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporary, file);
    } finally {
      await handle?.close().catch(() => {});
      await fs.rm(temporary, { force: true });
    }
    schedule(next);
    return next;
  }

  async function expire(raw) {
    if (raw.status !== "active" || currentTime() < raw.deadline) return raw;
    return persist({ ...raw, status: "submitted", submittedAt: raw.deadline, revision: raw.revision + 1 }, raw);
  }

  function active(raw) {
    if (raw.status !== "active") throw fail(raw.submittedAt === raw.deadline ? 410 : 409, "SESSION_LOCKED", "考试已交卷，答案已锁定", publicSession(raw));
  }

  function revision(raw, expectedRevision, required = true) {
    if (!required && expectedRevision === undefined) return;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fail(400, "INVALID_REVISION", "必须提供有效 expectedRevision");
    if (raw.revision !== expectedRevision) throw fail(409, "REVISION_CONFLICT", "考试版本已变化，请保留本地答案后重试", publicSession(raw));
  }

  async function change(id, fn) {
    return serial(id, async () => {
      const previous = await expire(await readRaw(id));
      const draft = clone(previous);
      const returned = await fn(draft, previous);
      const next = returned === undefined ? draft : returned;
      if (previous.status === "active" && currentTime() >= previous.deadline) {
        const locked = await expire(previous);
        if (next.status === "submitted") return clone(locked);
        throw fail(410, "SESSION_LOCKED", "考试已到截止时间，答案已锁定", publicSession(locked));
      }
      if (previous.status === "submitted" && ["status", "submittedAt", "answers", "attachments"].some(key =>
        JSON.stringify(next[key]) !== JSON.stringify(previous[key]))) {
        throw fail(409, "SESSION_LOCKED", "已交卷考试的答案与附件不可修改", publicSession(previous));
      }
      for (const key of ["id", "paperId", "title", "bankId", "startedAt", "deadline", "durationMinutes", "questions"]) {
        if (JSON.stringify(next[key]) !== JSON.stringify(previous[key])) throw fail(400, "IMMUTABLE_SESSION", "考试题目快照与截止时间不可修改");
      }
      if (JSON.stringify(next) === JSON.stringify(previous)) return clone(previous);
      next.revision = previous.revision + 1;
      await persist(next, previous);
      return clone(next);
    });
  }

  async function catalog() {
    if (closed) throw fail(503, "SERVICE_CLOSED", "考试服务已关闭");
    const bankId = getActiveBankId();
    const selectedRoot = bankRoot(bankId);
    if (typeof bankId !== "string" || !bankId || typeof selectedRoot !== "string" || !path.isAbsolute(selectedRoot)) {
      throw fail(503, "BANK_UNAVAILABLE", "当前题库不可用");
    }
    return paperCatalog(bankId, selectedRoot, bundledDataDir);
  }

  async function listPapers() {
    return [...(await catalog()).values()].map(({ id, title, questionCount, totalScore, scoreBasis, bankId, categoryId }) =>
      ({ id, title, questionCount, totalScore, scoreBasis, bankId, categoryId }));
  }

  async function findPaper(id) {
    const paper = (await catalog()).get(id);
    if (!paper) throw fail(404, "PAPER_NOT_FOUND", "找不到完整且题号确定的试卷");
    return paper;
  }

  async function previewPaper(id) {
    const paper = await findPaper(id);
    return { id: paper.id, title: paper.title, bankId: paper.bankId, categoryId: paper.categoryId, durationMinutes: 180,
      questions: paper.questions.map(question => publicQuestion(question)) };
  }

  async function customPaper(input) {
    if (!object(input) || !Array.isArray(input.questionIds) || input.questionIds.length < 1 || input.questionIds.length > 50) {
      throw fail(400, "INVALID_PAPER", "自选试卷需要 1 至 50 道题");
    }
    const ids = input.questionIds.map(String);
    if (ids.some(id => !/^\d{1,16}$/.test(id)) || new Set(ids).size !== ids.length) throw fail(400, "INVALID_PAPER", "试卷含无效或重复题号");
    const title = text(input.title ?? "智能组卷", 100, "试卷标题").trim();
    if (!title) throw fail(400, "INVALID_PAPER", "请填写试卷标题");
    const bankId = getActiveBankId();
    if (input.bankId && input.bankId !== bankId) throw fail(409, 'BANK_CHANGED', '题库已更新，请重新组卷');
    const root = bankRoot(bankId);
    const [index, manifest, progress, examIndex] = await Promise.all([
      readJson(path.join(root, "id_index.json")), readJson(path.join(root, "manifest.json")), getProgress(), readJson(path.join(root, "exam_index.json"), true),
    ]);
    const examRows = examRowsFromIndex(examIndex);
    const shardNames = new Set();
    for (const id of ids) {
      if (progress[id]?.blocked === true) throw fail(409, "BLOCKED_QUESTION", "试卷中含已拉黑的题目，请重新组卷");
      if (!own(index, id) || !own(manifest.shards, index[id])) throw fail(404, "QUESTION_NOT_FOUND", "找不到题目 #" + id);
      shardNames.add(index[id]);
    }
    const wanted = new Set(ids);
    const questions = new Map();
    for (const shardName of shardNames) {
      for (const question of await readJson(safeBankFile(root, manifest.shards[shardName].file))) {
        if (wanted.has(String(question.id))) questions.set(String(question.id), question);
      }
    }
    const kindCounts = { choice: 0, fill: 0, essay: 0 };
    const paper = ids.map((id, index) => {
      const question = questions.get(id);
      if (!question) throw fail(404, "QUESTION_NOT_FOUND", "找不到题目 #" + id);
      const original = questionKind(question, examRows.get(id) || []);
      const snapshot = snapshotQuestion({ ...question, pdf_origin: { ...question.pdf_origin, original_type: original } }, index + 1, {});
      const ordinal = ++kindCounts[snapshot.kind];
      if (snapshot.scoreBasis !== "ocr") snapshot.score = snapshot.kind === "essay" ? (ordinal === 1 ? 10 : 12) : 5;
      return snapshot;
    });
    return { id: "custom:" + randomUUID(), title, bankId, durationMinutes: paper.length <= 6 ? 90 : 180, questions: paper };
  }

  async function previewCustomPaper(input) {
    const paper = await customPaper(input);
    return { ...paper, questions: paper.questions.map(question => publicQuestion(question)) };
  }

  async function start({ paperId, custom, durationMinutes = 180, scores, profileId = null } = {}) {
    duration(durationMinutes);
    if (profileId !== null) text(profileId, 128, "profileId");
    const paper = custom ? await customPaper(custom) : clone(await findPaper(paperId));
    if (scores !== undefined) {
      if (!object(scores)) throw fail(400, "INVALID_SCORE", "scores 必须是按题目 ID 索引的分值对象");
      for (const [id, score] of Object.entries(scores)) {
        const question = paper.questions.find(question => question.id === id);
        if (!question || !validScore(score)) throw fail(400, "INVALID_SCORE", "每题分值必须是 0 至 100 且至多两位小数");
        question.score = score;
        question.scoreBasis = "custom";
      }
    }
    const total = paper.questions.reduce((sum, question) => sum + question.score, 0);
    if (total <= 0 || total > 1000) throw fail(400, "INVALID_SCORE", "试卷总分必须大于 0 且不超过 1000");
    const startedAt = currentTime();
    const raw = { schemaVersion: 1, id: randomUUID(), paperId: paper.id, title: paper.title, bankId: paper.bankId,
      status: "active", startedAt, deadline: startedAt + durationMinutes * 60_000, submittedAt: null,
      durationMinutes, revision: 1, currentIndex: 0, view: "all", profileId, questions: paper.questions,
      answers: Object.fromEntries(paper.questions.map(question => [question.id,
        { choice: [], text: "", flagged: false, attachmentIds: [], updatedAt: startedAt }])),
      attachments: [], grading: { status: "idle", results: {} } };
    await persist(raw);
    return publicSession(raw);
  }

  async function getRaw(id) {
    return serial(id, async () => {
      const raw = await expire(await readRaw(id));
      schedule(raw);
      return clone(raw);
    });
  }

  async function listRaw() {
    if (closed) throw fail(503, "SERVICE_CLOSED", "考试服务已关闭");
    const files = (await fs.readdir(root)).filter(file => file.endsWith(".json") && UUID.test(file.slice(0, -5)));
    const raws = await Promise.all(files.map(file => getRaw(file.slice(0, -5))));
    return raws.sort((left, right) => right.startedAt - left.startedAt || left.id.localeCompare(right.id));
  }

  async function getSession(id) { return publicSession(await getRaw(id)); }

  async function listSessions() {
    return (await listRaw()).map(raw => {
      const summary = {};
      for (const key of ["id", "paperId", "title", "bankId", "status", "startedAt", "deadline", "submittedAt",
        "durationMinutes", "revision", "currentIndex", "view", "profileId"]) summary[key] = raw[key];
      summary.questionCount = raw.questions.length;
      summary.totalScore = Math.round(raw.questions.reduce((sum, question) => sum + question.score, 0) * 100) / 100;
      summary.grading = { status: raw.grading.status };
      return summary;
    });
  }

  async function patchSession(id, patch = {}) {
    if (!object(patch)) throw fail(400, "INVALID_PATCH", "考试更新必须是对象");
    const raw = await change(id, draft => {
      active(draft);
      revision(draft, patch.expectedRevision);
      if (patch.answers !== undefined) {
        if (!object(patch.answers)) throw fail(400, "INVALID_ANSWER", "answers 必须按题目 ID 索引");
        for (const [questionId, update] of Object.entries(patch.answers)) {
          const question = draft.questions.find(question => question.id === questionId);
          if (!question || !object(update) || Object.keys(update).some(key => !["choice", "text", "flagged", "attachmentIds"].includes(key))) {
            throw fail(400, "INVALID_ANSWER", "答案包含未知题目或字段");
          }
          const answer = draft.answers[questionId];
          if (update.choice !== undefined) {
            if (!Array.isArray(update.choice) || new Set(update.choice).size !== update.choice.length ||
                (question.kind !== "choice" && update.choice.length) || update.choice.some(label =>
                  typeof label !== "string" || !question.options.some(option => option.label === label))) {
              throw fail(400, "INVALID_CHOICE", "选择题答案必须使用本题选项标签");
            }
            answer.choice = clone(update.choice);
          }
          if (update.text !== undefined) answer.text = text(update.text, MAX_TEXT, "答案");
          if (update.flagged !== undefined) {
            if (typeof update.flagged !== "boolean") throw fail(400, "INVALID_ANSWER", "flagged 必须是布尔值");
            answer.flagged = update.flagged;
          }
          if (update.attachmentIds !== undefined) {
            if (!Array.isArray(update.attachmentIds) || update.attachmentIds.length > 6 ||
                new Set(update.attachmentIds).size !== update.attachmentIds.length || update.attachmentIds.some(attachmentId =>
                  !draft.attachments.some(attachment => attachment.id === attachmentId && attachment.questionId === questionId))) {
              throw fail(400, "INVALID_ATTACHMENT", "只能引用本题已上传的至多 6 张附件");
            }
            answer.attachmentIds = clone(update.attachmentIds);
          }
          answer.updatedAt = currentTime();
        }
      }
      if (patch.currentIndex !== undefined) {
        if (!Number.isInteger(patch.currentIndex) || patch.currentIndex < 0 || patch.currentIndex >= draft.questions.length) {
          throw fail(400, "INVALID_INDEX", "当前题目位置越界");
        }
        draft.currentIndex = patch.currentIndex;
      }
      if (patch.view !== undefined) {
        if (!["all", "single"].includes(patch.view)) throw fail(400, "INVALID_VIEW", "view 必须是 all 或 single");
        draft.view = patch.view;
      }
    });
    return publicSession(raw);
  }

  async function submit(id, { expectedRevision } = {}) {
    return publicSession(await change(id, draft => {
      if (draft.status === "submitted") return;
      revision(draft, expectedRevision, false);
      draft.status = "submitted";
      draft.submittedAt = Math.min(currentTime(), draft.deadline);
    }));
  }

  async function attachmentDirectory(id, create = false) {
    uuid(id);
    const parent = path.join(root, "attachments");
    const folder = path.join(parent, id);
    if (create) await fs.mkdir(folder, { recursive: true });
    for (const item of [parent, folder]) {
      const stat = await fs.lstat(item);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail(500, "UNSAFE_PATH", "附件目录不合法");
    }
    return folder;
  }

  async function uploadAttachment(id, { questionId, dataUrl, name } = {}) {
    let savedPath;
    let attachment;
    try {
      const raw = await change(id, async draft => {
        active(draft);
        const qid = String(questionId);
        if (!draft.questions.some(question => question.id === qid)) throw fail(400, "INVALID_QUESTION", "附件题目不存在");
        if (draft.attachments.filter(item => item.questionId === qid).length >= 6) throw fail(413, "TOO_MANY_ATTACHMENTS", "每题最多上传 6 张附件");
        const image = decodeStudyImage(dataUrl);
        const id = randomUUID();
        const displayName = name === undefined ? `attachment.${IMAGE_EXTENSIONS[image.mime]}` : text(name, 160, "附件名称");
        if (!displayName.trim() || /[\\/\x00-\x1f]/.test(displayName)) throw fail(400, "INVALID_NAME", "附件名称不合法");
        attachment = { id, questionId: qid, name: displayName, mime: image.mime,
          fileName: `${id}.${IMAGE_EXTENSIONS[image.mime]}`, size: image.bytes.length, createdAt: currentTime() };
        const folder = await attachmentDirectory(draft.id, true);
        savedPath = path.join(folder, attachment.fileName);
        await fs.writeFile(savedPath, image.bytes, { flag: "wx", mode: 0o600 });
        draft.attachments.push(attachment);
        draft.answers[qid].attachmentIds.push(id);
        draft.answers[qid].updatedAt = currentTime();
      });
      return { attachment: publicAttachment(raw.id, attachment), session: publicSession(raw) };
    } catch (error) {
      if (savedPath) await fs.rm(savedPath, { force: true });
      throw error;
    }
  }

  async function getAttachment(sessionId, attachmentId) {
    uuid(attachmentId);
    const raw = await getRaw(sessionId);
    const attachment = raw.attachments.find(item => item.id === attachmentId);
    if (!attachment) throw fail(404, "ATTACHMENT_NOT_FOUND", "附件不存在");
    const file = path.join(await attachmentDirectory(sessionId), attachment.fileName);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw fail(500, "UNSAFE_PATH", "附件文件不合法");
    return { path: file, mime: attachment.mime };
  }

  async function updateScore(id, { questionId, score, comment = "" } = {}) {
    return publicSession(await change(id, draft => {
      if (draft.status !== "submitted") throw fail(409, "SESSION_ACTIVE", "交卷后才能修改得分");
      const qid = String(questionId);
      const question = draft.questions.find(question => question.id === qid);
      if (!question || !validScore(score, question.score)) throw fail(400, "INVALID_SCORE", "得分必须在 0 与本题满分之间且至多两位小数");
      text(comment, 4000, "评分说明");
      const previous = draft.grading.results[qid] || {};
      const aiScore = previous.aiScore ?? (previous.manualScore === undefined ? previous.score : undefined);
      draft.grading.results[qid] = { feedback: "", referenceAnswer: question.answerReliable ? question.answer : "",
        basis: question.answerReliable ? "official" : "blank", ...previous,
        ...(aiScore !== undefined ? { aiScore } : {}), status: "completed", score,
        maxScore: question.score, manualScore: score, manualComment: comment, needsReview: false };
      draft.grading.totalScore = Math.round(Object.values(draft.grading.results)
        .reduce((sum, result) => sum + (result.manualScore ?? result.score ?? 0), 0) * 100) / 100;
    }));
  }

  async function close() {
    closed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    await Promise.allSettled([...queues.values()]);
  }

  try { await listRaw(); }
  catch (error) { await close(); throw error; }
  return { listPapers, previewPaper, previewCustomPaper, start, listSessions, getSession, patchSession, submit,
    uploadAttachment, getAttachment, updateScore, getRaw, listRaw, mutate: change, publicSession, close };
}
