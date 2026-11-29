import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createStore } from "./store.mjs";
import { CxyonlyClient } from "./cxyonly-client.mjs";
import { refreshCatalog } from "./catalog.mjs";
import { applyLocalChanges, buildPullMerge, buildReconcilePlan, localToAndroidDocument, mergeMigratedState, normalizeLocalState, normalizeMastery, nowIso, remoteStatesDocument } from "./sync-format.mjs";
import { createAiService } from "./ai-service.mjs";
import { acquireServiceInstance, serviceOwnerUrl, SERVICE_API_PROTOCOL, waitForServiceOwner } from "./instance-lock.mjs";
import { createQuestionBankUpdater } from "./question-bank-updater.mjs";
import { createVisitHistory } from "./visit-history.mjs";
import { createStudyActivity } from "./study-activity.mjs";
import { DEFAULT_TIME_ZONE, setRetestConfirmation, summarizeRetest, updateRetest } from "./retest-service.mjs";
import { createExamService } from "./exam-service.mjs";
import { createNotesListsService } from "./notes-lists-service.mjs";
import { createExamGrader } from "./exam-grading.mjs";
import { createExamImageLoader } from "./exam-assets.mjs";

const ROOT = path.resolve(process.env.DAGUAN_ROOT_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const WEB_ROOT = path.resolve(process.env.DAGUAN_WEB_ROOT || path.join(ROOT, "web"));
const PORT = Number(process.env.PORT || 8080);
const HOST = "127.0.0.1";
const DEFAULT_PAGE = process.env.DAGUAN_DEFAULT_PAGE === "/index.html" ? "/index.html" : "/landing.html";
const BUILD_VERSION = "2026.09.27-shared-service-r1";
const MAX_BODY = 10 * 1024 * 1024;
const PREVIEW_KEY = String(process.env.DAGUAN_PREVIEW_KEY || "");
const PREVIEW_MODE = process.env.DAGUAN_PREVIEW_MODE === "1" || Boolean(PREVIEW_KEY);
const PREVIEW_COOKIE = "daguan_preview_access";
const PREVIEW_TTL_SECONDS = 60 * 60 * 24 * 365;

const store = createStore(ROOT, process.env.DAGUAN_DATA_DIR);
const visitHistory = createVisitHistory(store.dataDir, () => store.readState());
const studyActivity = createStudyActivity(store.dataDir, () => store.readState());
const client = new CxyonlyClient({
  store,
  baseUrl: process.env.DAGUAN_BASE_URL || "https://www.cxyonly.fans",
});
const previews = new Map();
const catalogTasks = new Map();
let knownIdsPromise;
let syncLock = Promise.resolve();
const ai = createAiService({ store });
const notesLists = createNotesListsService({ dataDir: store.dataDir, knownIds });
let serviceInstance = null;
const stateEventClients = new Set();
let requestGracefulShutdown = null;
let questionBank = null;
let exams = null;
let examGrader = null;
const autoGradeAttempts = new Set();

function examJson(res, status, value) {
  return json(res, status, { ...value, serverTime: Date.now() });
}

async function maybeAutoGrade(session) {
  if (!session || session.status !== "submitted" || !session.profileId || session.grading?.status !== "idle" || autoGradeAttempts.has(session.id)) return;
  autoGradeAttempts.add(session.id);
  try { await examGrader.start(session.id, { profileId: session.profileId }); }
  catch (error) {
    await exams.mutate(session.id, raw => {
      if (raw.grading?.status === "idle") raw.grading = { ...raw.grading, error: String(error.message || error) };
    });
  }
}

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

function errorJson(res, error, status = 500) {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) { res.end(); return; }
  const code = error?.code === "AUTH_EXPIRED" ? 401 : Number(error?.status || error?.statusCode) || status;
  json(res, code, { ok: false, code: error?.code || null, error: String(error?.message || error), current: error?.current || undefined });
}

function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return [part, ""];
    try { return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))]; }
    catch { return [part.slice(0, index), ""]; }
  }));
}

function safeEqualText(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function previewToken(timestamp) {
  return createHmac("sha256", PREVIEW_KEY).update(String(timestamp)).digest("base64url");
}

function setPreviewCookie(res, timestamp = Date.now()) {
  res.setHeader("Set-Cookie", `${PREVIEW_COOKIE}=${timestamp}.${previewToken(timestamp)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${PREVIEW_TTL_SECONDS}`);
}

function hasPreviewAccess(req) {
  if (!PREVIEW_MODE) return true;
  if (!PREVIEW_KEY) return false;
  const raw = cookies(req)[PREVIEW_COOKIE] || "";
  const [timestamp, signature] = raw.split(".");
  const issuedAt = Number(timestamp);
  if (!Number.isInteger(issuedAt) || !signature || Date.now() - issuedAt > PREVIEW_TTL_SECONDS * 1000 || issuedAt > Date.now() + 60_000) return false;
  return safeEqualText(signature, previewToken(issuedAt));
}

function privateApiPath(pathname) {
  return pathname === "/api/notes-lists" || pathname.startsWith("/api/notes-lists/") || pathname === "/api/exams" || pathname.startsWith("/api/exams/") || pathname === "/api/retest" || pathname === "/api/retest/settings" || pathname === "/api/state" || pathname.startsWith("/api/state/") || pathname.startsWith("/api/visit-history") || pathname.startsWith("/api/study-activity") || pathname.startsWith("/api/ai/") || pathname.startsWith("/api/integrations/cxyonly/");
}

function requirePreviewAccess(req, res) {
  if (!PREVIEW_MODE || hasPreviewAccess(req)) return true;
  json(res, 403, { ok: false, code: "PREVIEW_LOCKED", error: "预览模式下的个人功能需要输入预览密钥" });
  return false;
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("请求体过大");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Error("JSON 格式错误"); }
}

async function knownIds() {
  if (!knownIdsPromise) {
    knownIdsPromise = fs.readFile(path.join(questionBank?.dataRoot() || path.join(WEB_ROOT, "data"), "id_index.json"), "utf8")
      .then((text) => new Set(Object.keys(JSON.parse(text)).map(String)))
      .catch(() => null);
  }
  return knownIdsPromise;
}

async function withLock(task) {
  const previous = syncLock;
  let release;
  syncLock = new Promise((resolve) => { release = resolve; });
  await previous;
  try { return await task(); } finally { release(); }
}

async function writeState(value, options) {
  const saved = await store.writeState(value, options);
  if (options?.studyImport) await studyActivity.observeImport(saved);
  const event = `event: state\ndata: ${JSON.stringify({ revision: saved.revision, updated_at: saved.updated_at })}\n\n`;
  for (const response of stateEventClients) {
    try { response.write(event); } catch { stateEventClients.delete(response); }
  }
  return saved;
}

function broadcastStudyActivity() {
  for (const response of stateEventClients) {
    try { response.write('event: study-activity\ndata: {}\n\n'); } catch { stateEventClients.delete(response); }
  }
}

function broadcastHistory() {
  for (const response of stateEventClients) {
    try { response.write("event: visit-history\ndata: {}\n\n"); } catch { stateEventClients.delete(response); }
  }
}

function openBrowser(url) {
  if (process.platform !== "win32" || process.env.DAGUAN_OPEN_BROWSER !== "1") return;
  const command = process.env.ComSpec || "cmd.exe";
  spawn(command, ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

function localStateShape(value) {
  return normalizeLocalState(value);
}

async function catalogInfo() {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(questionBank?.dataRoot() || path.join(WEB_ROOT, "data"), "manifest.json"), "utf8"));
    return { version: manifest.version || manifest.generated_at || manifest.updated_at || null, total: Number(manifest.total || manifest.question_count || 0) || null };
  } catch { return { version: null, total: null }; }
}

function startCatalogRefresh() {
  const taskId = randomUUID();
  const task = { taskId, status: "running", progress: { completed: 0, total: 0 }, startedAt: nowIso(), error: null };
  catalogTasks.set(taskId, task);
  refreshCatalog(ROOT, (progress) => { task.progress = progress; })
    .then((result) => { Object.assign(task, { status: "completed", result, finishedAt: nowIso() }); knownIdsPromise = null; })
    .catch((error) => { Object.assign(task, { status: "failed", error: error.message, finishedAt: nowIso() }); });
  return task;
}

async function saveRemoteProgress(states, extra = {}) {
  await store.writeProgress({
    format: "daguan-cxyonly-progress",
    version: 1,
    exported_at: nowIso(),
    states: remoteStatesDocument(states).question_states.states,
    ...extra,
  });
}

async function pullPreview() {
  const local = await store.readState();
  const remote = await client.pullDocument();
  const merged = buildPullMerge(local, remote.states, await knownIds());
  const previewId = randomUUID();
  previews.set(previewId, { type: "pull", createdAt: Date.now(), remote, merged });
  return { previewId, summary: { entries: remote.states.length, changes: merged.changes.length, unknown: merged.unknownIds.length, unknownIds: merged.unknownIds }, document: remote.document };
}

async function applyPull(previewId, auto = false) {
  const preview = previews.get(previewId);
  if (!preview || Date.now() - preview.createdAt > 30 * 60 * 1000) throw new Error("读取预览已过期，请重新读取");
  const result = preview.merged;
  await writeState(localStateShape(result.state), { studyImport: true });
  await saveRemoteProgress(preview.remote.states, { last_pull_at: nowIso() });
  const integration = await store.readIntegration();
  if (integration) await store.writeIntegration({ ...integration, last_pull_at: nowIso(), updated_at: nowIso() });
  await store.appendHistory({ action: "pull", applied: result.changes.length, unknown: result.unknownIds.length, automatic: auto });
  previews.delete(previewId);
  return { applied: result.changes.length, unknown: result.unknownIds.length, unknownIds: result.unknownIds };
}

async function pushPreview() {
  const local = await store.readState();
  const plan = await client.pushPreview(local, await knownIds());
  const previewId = randomUUID();
  previews.set(previewId, { type: "push", createdAt: Date.now(), plan });
  return { previewId, summary: plan.summary };
}

async function applyPush(previewId) {
  const preview = previews.get(previewId);
  if (!preview || preview.type !== "push" || Date.now() - preview.createdAt > 30 * 60 * 1000) throw new Error("上传预览已过期，请重新预览");
  const current = await client.pullDocument();
  await store.writeBackup("daguan-site-progress", current.document);
  const plan = await client.pushPreview(await store.readState(), await knownIds());
  let succeeded = 0;
  const failures = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < plan.operations.length) {
      const operation = plan.operations[cursor++];
      try { await client.patchState(operation); succeeded += 1; }
      catch (error) { failures.push({ question_id: operation.questionId, error: error.message }); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const integration = await store.readIntegration();
  if (integration) await store.writeIntegration({ ...integration, last_push_at: nowIso(), updated_at: nowIso() });
  await store.appendHistory({ action: "push", succeeded, failed: failures.length, failures: failures.slice(0, 20) });
  previews.delete(previewId);
  return { succeeded, failed: failures.length, failures: failures.slice(0, 20), summary: plan.summary };
}

async function refreshCatalogForReconcile(options = {}) {
  const existing = await catalogInfo();
  if (questionBank?.status().enabled && options.refreshCatalog !== true && !process.env.DAGUAN_CATALOG_SOURCE) {
    void questionBank.update().catch((error) => console.warn(`题库自动更新失败：${error.message}`));
    if (existing.total) return { ok: true, skipped: "official_updater", activeId: questionBank.status().activeId };
  }
  const shouldRefreshMirror = options.refreshCatalog === true
    || Boolean(process.env.DAGUAN_CATALOG_SOURCE)
    || !existing.total;
  if (!shouldRefreshMirror) {
    return { ok: true, skipped: "bundled_ready", total: existing.total, version: existing.version };
  }
  const catalogTask = startCatalogRefresh();
  while (catalogTask.status === "running") await new Promise((resolve) => setTimeout(resolve, 120));
  if (catalogTask.status === "completed") return catalogTask.result;
  return { ok: false, warning: `题库更新失败，本次按本地已有题库继续：${catalogTask.error}` };
}

async function reconcilePreview(options = {}) {
  const refreshed = await refreshCatalogForReconcile(options);
  const local = await store.readState();
  const remote = await client.fetchRemoteSnapshot();
  await store.writeBackup("local-state-before-reconcile-preview", local);
  await store.writeBackup("cxyonly-before-reconcile-preview", remote.document);
  const firstRepair = !local.remote_seeded_at;
  const requestedWinner = ["latest", "remote", "local"].includes(options.winner) ? options.winner : "latest";
  const winner = firstRepair ? "remote" : requestedWinner;
  const plan = buildReconcilePlan(local, remote.states, await knownIds(), {
    remoteAuthoritative: firstRepair || winner === "remote",
    ...(winner !== "latest" && !firstRepair ? { forceWinner: winner } : {}),
  });
  const previewId = randomUUID();
  const createdAt = Date.now();
  const expiresAt = new Date(createdAt + 30 * 60 * 1000).toISOString();
  const value = {
    type: "reconcile",
    createdAt,
    expiresAt,
    revision: local.revision,
    remote,
    plan,
    firstRepair,
    winner,
    catalog: { ...(await catalogInfo()), refreshed },
  };
  previews.set(previewId, value);
  return {
    ok: true,
    previewId,
    expiresAt,
    revision: local.revision,
    firstRepair,
    winner,
    summary: plan.summary,
    localChanges: plan.localChanges,
    remoteOperations: plan.remoteOperations,
    conflicts: plan.conflicts,
    unknownIds: plan.unknownIds,
    remoteActivity: remote.activity,
    remoteLastStudy: remote.lastStudy,
    activityImpact: { remoteActivityDays: remote.activity && typeof remote.activity === "object" ? Object.keys(remote.activity).length : null, possibleTodayWrites: plan.remoteOperations.length },
    catalog: value.catalog,
    backup: { willBackupLocal: true, willBackupRemote: true },
  };
}

async function applyReconcile(previewId, bodyValue = {}) {
  const preview = previews.get(previewId);
  if (!preview || preview.type !== "reconcile" || Date.now() > Date.parse(preview.expiresAt)) throw new Error("同步预览已过期，请重新检查");
  return withLock(async () => {
    const current = await store.readState();
    if (current.revision !== preview.revision) {
      const error = new Error("本地状态在预览后发生变化，请重新检查差异");
      error.code = "STATE_CONFLICT";
      error.status = 409;
      error.current = current;
      throw error;
    }
    await store.writeBackup("local-state-before-reconcile", current);
    await store.writeBackup("cxyonly-before-reconcile", preview.remote.document);
    const requestedWinner = ["latest", "remote", "local"].includes(bodyValue.winner) ? bodyValue.winner : preview.winner;
    if (!preview.firstRepair && requestedWinner !== preview.winner) {
      const error = new Error("同步策略已改变，请重新检查同步内容");
      error.code = "PREVIEW_STRATEGY_CHANGED";
      error.status = 409;
      throw error;
    }
    const plan = preview.plan;
    let next = applyLocalChanges(current, plan.localChanges, {
      remoteActivity: preview.remote.activity,
      remoteLastStudy: preview.remote.lastStudy,
      remoteSeededAt: current.remote_seeded_at || nowIso(),
    });
    const failed = [];
    let succeeded = 0;
    let saved = await writeState(next, { expectedRevision: current.revision, studyImport: true });
    for (const operation of plan.remoteOperations) {
      try { await client.patchState(operation); succeeded += 1; }
      catch (error) { failed.push({ question_id: operation.questionId, error: error.message, payload: operation.payload }); }
    }
    const localStudyAt = Date.parse(current.last_study?.updated_at || current.last_study?.updatedAt || "") || 0;
    const remoteStudyAt = Date.parse(preview.remote.lastStudy?.updated_at || preview.remote.lastStudy?.updatedAt || "") || 0;
    if (current.last_study && localStudyAt > remoteStudyAt) {
      try { await client.saveLastStudy(current.last_study); }
      catch (error) { failed.push({ scope: "last_study", error: error.message }); }
    }
    next = { ...saved, pending_unknown_states: Object.fromEntries(plan.unknownIds.map((id) => [id, { source: "reconcile", updated_at: nowIso() }])) };
    if (failed.length || plan.unknownIds.length || saved.pending_remote_operations?.length) {
      if (failed.length) next.pending_remote_operations = failed;
      else delete next.pending_remote_operations;
      saved = await writeState(next, { expectedRevision: saved.revision, studyImport: true });
    } else {
      delete next.pending_remote_operations;
    }
    let verified = null;
    try {
      verified = await client.fetchRemoteSnapshot();
      await saveRemoteProgress(verified.states, { last_reconcile_at: nowIso(), activity: verified.activity, last_study: verified.lastStudy });
    } catch (error) {
      failed.push({ scope: "verification", error: error.message });
    }
    const integration = await store.readIntegration();
    if (integration) await store.writeIntegration({ ...integration, last_reconcile_at: nowIso(), updated_at: nowIso() });
    await store.appendHistory({ action: "reconcile", first_repair: preview.firstRepair, local_applied: plan.localChanges.length, remote_succeeded: succeeded, remote_failed: failed.length, unknown: plan.unknownIds.length, failures: failed.slice(0, 20) });
    previews.delete(previewId);
    return { ok: failed.length === 0, state: saved, appliedLocal: plan.localChanges.length, succeeded, failed: failed.length, failures: failed.slice(0, 20), unknownIds: plan.unknownIds, verified: Boolean(verified) };
  });
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const method = req.method || "GET";
  const subpath = "/daguan-math";
  const pathname = url.pathname === subpath ? "/" : url.pathname.startsWith(`${subpath}/`) ? url.pathname.slice(subpath.length) : url.pathname;
  if (pathname === "/api/runtime/stop" && method === "POST") {
    const remote = String(req.socket.remoteAddress || "");
    if (req.headers.origin !== `http://${HOST}:${PORT}` || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) {
      return json(res, 403, { ok: false, error: "停止服务只允许从本机应用页面发起" });
    }
    if (typeof requestGracefulShutdown !== "function") return json(res, 503, { ok: false, error: "服务正在关闭" });
    json(res, 200, { ok: true });
    setImmediate(() => requestGracefulShutdown());
    return;
  }
  if (pathname === "/api/health" && method === "GET") return json(res, 200, { ok: true, service: "daguan-local-console", apiProtocol: SERVICE_API_PROTOCOL, instanceId: serviceInstance?.instanceId || null, launcherKind: serviceInstance?.launcherKind || null, pid: process.pid, port: PORT, time: nowIso() });
  if (pathname === "/api/question-bank/status" && method === "GET") return json(res, 200, questionBank?.status() || { enabled: false, activeId: "bundled" });
  if (pathname === "/api/access/status" && method === "GET") {
    const unlocked = !PREVIEW_MODE || hasPreviewAccess(req);
    if (PREVIEW_MODE && unlocked) setPreviewCookie(res);
    return json(res, 200, {
      ok: true,
      previewMode: PREVIEW_MODE,
      configured: Boolean(PREVIEW_KEY),
      unlocked,
      privateFeatures: ["收藏", "错题", "掌握度", "批注", "进度备份", "官网同步", "AI 服务与历史", "模拟考试与阅卷"],
    });
  }
  if (pathname === "/api/access/unlock" && method === "POST") {
    if (!PREVIEW_MODE) return json(res, 200, { ok: true, previewMode: false, unlocked: true });
    if (!PREVIEW_KEY) return json(res, 503, { ok: false, code: "PREVIEW_KEY_MISSING", error: "预览模式尚未配置密钥" });
    const incoming = await body(req);
    const key = String(incoming.key || "");
    if (!key || !safeEqualText(key, PREVIEW_KEY)) {
      return json(res, 401, { ok: false, code: "PREVIEW_KEY_INVALID", error: "预览密钥不正确" });
    }
    const issuedAt = Date.now();
    setPreviewCookie(res, issuedAt);
    return json(res, 200, { ok: true, previewMode: true, unlocked: true });
  }
  if (pathname === "/api/access/lock" && method === "POST") {
    res.setHeader("Set-Cookie", `${PREVIEW_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return json(res, 200, { ok: true, previewMode: PREVIEW_MODE, unlocked: !PREVIEW_MODE });
  }
  if (pathname === "/api/runtime" && method === "GET") {
    const state = await store.readState();
    const profiles = !PREVIEW_MODE || hasPreviewAccess(req) ? await ai.profiles() : [];
    return json(res, 200, { ok: true, appVersion: BUILD_VERSION, stateRevision: PREVIEW_MODE && !hasPreviewAccess(req) ? 0 : state.revision, catalog: await catalogInfo(), ai: { configured: profiles.length > 0, profiles: profiles.length }, python: { optional: true, configured: process.env.DAGUAN_PYTHON !== "disabled" }, time: nowIso() });
  }
  if (pathname === "/api/catalog/refresh" && method === "POST") return json(res, 202, startCatalogRefresh());
  if (pathname.startsWith("/api/catalog/refresh/") && method === "GET") {
    const task = catalogTasks.get(pathname.slice("/api/catalog/refresh/".length));
    return task ? json(res, 200, task) : json(res, 404, { ok: false, error: "题库刷新任务不存在" });
  }
  if (privateApiPath(pathname) && !requirePreviewAccess(req, res)) return;
  if (pathname === "/api/notes-lists" && method === "GET") return json(res, 200, { data: await notesLists.read() });
  if (pathname === "/api/notes-lists" && method === "POST") return json(res, 200, await notesLists.mutate(await body(req)));
  if (pathname === "/api/notes-lists/preview" && method === "POST") return json(res, 200, await notesLists.preview((await body(req)).questionIds));
  if (pathname === "/api/notes-lists/attachments" && method === "POST") return json(res, 201, await notesLists.uploadAttachment((await body(req)).dataUrl));
  if (pathname.startsWith("/api/notes-lists/attachments/") && method === "GET") {
    const image = await notesLists.readAttachment(pathname.slice("/api/notes-lists/attachments/".length));
    res.writeHead(200, { "Content-Type": image.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    return res.end(image.bytes);
  }
  if (pathname.startsWith("/api/exams/")) {
    if (!exams || !examGrader) return examJson(res, 503, { error: "考试服务正在准备，请稍后重试" });
    if (pathname === "/api/exams/papers" && method === "GET") return examJson(res, 200, { papers: await exams.listPapers() });
    if (pathname === "/api/exams/papers/custom" && method === "POST") return examJson(res, 200, { paper: await exams.previewCustomPaper(await body(req)) });
    const paperMatch = /^\/api\/exams\/papers\/(.+)$/.exec(pathname);
    if (paperMatch && method === "GET") return examJson(res, 200, { paper: await exams.previewPaper(decodeURIComponent(paperMatch[1])) });
    if (pathname === "/api/exams/sessions" && method === "GET") return examJson(res, 200, { sessions: await exams.listSessions() });
    if (pathname === "/api/exams/sessions" && method === "POST") return examJson(res, 201, { session: await exams.start(await body(req)) });
    const attachmentMatch = /^\/api\/exams\/(?:sessions\/([0-9a-f-]{36})\/attachments\/([0-9a-f-]{36})|attachments\/([0-9a-f-]{36})\/([0-9a-f-]{36}))$/.exec(pathname);
    if (attachmentMatch && method === "GET") {
      const item = await exams.getAttachment(attachmentMatch[1] || attachmentMatch[3], attachmentMatch[2] || attachmentMatch[4]);
      const content = await fs.readFile(item.path);
      res.writeHead(200, { "Content-Type": item.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return res.end(content);
    }
    const sessionMatch = /^\/api\/exams\/sessions\/([0-9a-f-]{36})(?:\/(submit|attachments|grade|cancel-grading|scores))?$/.exec(pathname);
    if (sessionMatch) {
      const [, id, action] = sessionMatch;
      if (!action && method === "GET") {
        const session = await exams.getSession(id);
        await maybeAutoGrade(session);
        return examJson(res, 200, { session: await exams.getSession(id) });
      }
      if (!action && method === "PATCH") return examJson(res, 200, { session: await exams.patchSession(id, await body(req)) });
      if (action === "submit" && method === "POST") {
        const session = await exams.submit(id, await body(req));
        await maybeAutoGrade(session);
        return examJson(res, 200, { session: await exams.getSession(id) });
      }
      if (action === "attachments" && method === "POST") return examJson(res, 201, await exams.uploadAttachment(id, await body(req)));
      if (action === "grade" && method === "POST") return examJson(res, 202, { session: await examGrader.start(id, await body(req)) });
      if (action === "cancel-grading" && method === "POST") return examJson(res, 200, { session: await examGrader.cancel(id) });
      if (action === "scores" && method === "PATCH") return examJson(res, 200, { session: await exams.updateScore(id, await body(req)) });
    }
    return examJson(res, 404, { error: "考试接口不存在" });
  }
  if (pathname === "/api/study-activity" && method === "GET") return json(res, 200, await studyActivity.summary({ days: url.searchParams.get('days') || 1, timeZone: url.searchParams.get('timeZone') || 'Asia/Hong_Kong' }));
  if (pathname === "/api/study-activity/journal" && method === "GET") return json(res, 200, await studyActivity.journal({ end: url.searchParams.get('end') || undefined, timeZone: url.searchParams.get('timeZone') || 'Asia/Hong_Kong' }));
  if (pathname === "/api/study-activity/export" && method === "GET") return json(res, 200, await studyActivity.export());
  if (pathname === "/api/study-activity/events" && method === "POST") {
    const accepted = await studyActivity.append((await body(req)).events);
    broadcastStudyActivity(); return json(res, 200, { ok: true, accepted });
  }
  if (pathname === "/api/study-activity/merge" && method === "POST") {
    const result = await studyActivity.merge(await body(req));
    broadcastStudyActivity(); return json(res, 200, { ok: true, ...result });
  }
  if (pathname === "/api/visit-history" && method === "GET") return json(res, 200, { ok: true, entries: await visitHistory.list() });
  if (pathname === "/api/visit-history" && method === "POST") { const entry = await visitHistory.visit(await body(req)); broadcastHistory(); return json(res, 200, { ok: true, entry }); }
  if (pathname === "/api/visit-history" && method === "DELETE") { await visitHistory.clear(); broadcastHistory(); return json(res, 200, { ok: true }); }
  if (pathname === "/api/visit-history/merge" && method === "POST") { const count = await visitHistory.merge((await body(req)).entries); broadcastHistory(); return json(res, 200, { ok: true, count }); }
  if (pathname.startsWith("/api/visit-history/") && method === "DELETE") { await visitHistory.remove(pathname.slice("/api/visit-history/".length)); broadcastHistory(); return json(res, 200, { ok: true }); }
  if (pathname === "/api/retest" && method === "GET") {
    const current = await store.readState();
    return json(res, 200, summarizeRetest(current, { timeZone: url.searchParams.get("timeZone") || DEFAULT_TIME_ZONE }));
  }
  if (pathname === "/api/retest/settings" && method === "PATCH") {
    const incoming = await body(req);
    const expectedRevision = req.headers["if-match"] != null ? Number(req.headers["if-match"]) : incoming.revision;
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return json(res, 409, { ok: false, code: "REVISION_REQUIRED", error: "复测设置写入必须携带 revision" });
    const saved = await withLock(async () => {
      const current = await store.readState();
      return writeState({ ...current, retest: setRetestConfirmation(current.retest, incoming.confirmationDays) }, { expectedRevision });
    });
    return json(res, 200, { ok: true, revision: saved.revision, retest: saved.retest });
  }
  if (pathname === "/api/state/events" && method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`event: state\ndata: ${JSON.stringify({ revision: (await store.readState()).revision, initial: true })}\n\n`);
    stateEventClients.add(res);
    const keepAlive = setInterval(() => { try { res.write(": keep-alive\n\n"); } catch {} }, 15_000);
    const cleanup = () => { clearInterval(keepAlive); stateEventClients.delete(res); };
    res.on("close", cleanup);
    return;
  }
  if (pathname === "/api/state" && method === "GET") return json(res, 200, await store.readState());
  if (pathname === "/api/state" && method === "PUT") {
    const incoming = await body(req);
    const expectedRevision = req.headers["if-match"] != null ? Number(req.headers["if-match"]) : Number(incoming.revision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return json(res, 409, { ok: false, code: "REVISION_REQUIRED", error: "整份状态写入必须携带 revision；请改用逐题接口" });
    const saved = await withLock(async () => {
      const current = await store.readState();
      return writeState(localStateShape({ ...incoming, retest: incoming.retest ?? current.retest }), { expectedRevision, studyImport: true });
    });
    return json(res, 200, { ok: true, state: saved, revision: saved.revision });
  }
  if (pathname.startsWith("/api/state/questions/") && !pathname.endsWith("/annotation") && method === "PATCH") {
    const questionId = pathname.slice("/api/state/questions/".length);
    if (!/^\d+$/.test(questionId)) return json(res, 400, { ok: false, error: "题目 ID 无效" });
    const incoming = await body(req);
    const expectedRevision = req.headers["if-match"] != null ? Number(req.headers["if-match"]) : incoming.revision;
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return json(res, 409, { ok: false, code: "REVISION_REQUIRED", error: "逐题状态写入必须携带 revision" });
    const saved = await withLock(async () => {
      const current = await store.readState();
      if (expectedRevision != null && current.revision !== expectedRevision) {
        const error = new Error("本地状态版本已变化，请重新合并");
        error.code = "STATE_CONFLICT";
        error.status = 409;
        error.current = current;
        throw error;
      }
      const progress = { ...(current.progress || {}) };
      const entry = { ...(progress[questionId] || {}) };
      const favorites = new Set(current.favorites || []);
      const at = incoming.updated_at || nowIso();
      let mastery;
      if (incoming.mastery != null) {
        mastery = normalizeMastery(incoming.mastery, null);
        if (!mastery) throw Object.assign(new Error("掌握状态无效"), { status: 400 });
        entry.mastery = mastery;
        delete entry.legacy_mastery;
        if (mastery === "not_known") entry.error_prone = true;
        entry.mastery_updated_at = at;
        entry.seen = incoming.seen !== false;
      }
      if (incoming.seen != null) entry.seen = incoming.seen === true;
      if (incoming.answered != null) entry.answered = incoming.answered === true;
      if (incoming.last_ok != null) entry.last_ok = incoming.last_ok === true;
      if (incoming.last_practiced_at != null) entry.last_practiced_at = incoming.last_practiced_at;
      if (incoming.error_prone != null) { entry.error_prone = incoming.error_prone === true; entry.error_prone_updated_at = at; }
      if (incoming.favorite != null || incoming.is_favorite != null) { entry.favorite = incoming.favorite ?? incoming.is_favorite === true; entry.favorite_updated_at = at; }
      if (incoming.blocked != null) {
        if (typeof incoming.blocked !== "boolean") throw Object.assign(new Error("拉黑状态无效"), { status: 400 });
        entry.blocked = incoming.blocked;
        entry.blocked_updated_at = at;
      }
      const reviewedAt = incoming.reviewed_at == null ? Date.now() : Date.parse(incoming.reviewed_at);
      if (!Number.isFinite(reviewedAt) || reviewedAt > Date.now() + 60000) throw Object.assign(new Error("复测时间无效"), { status: 400 });
      const { retest, restore } = updateRetest(current, questionId, {
        mastery, action: incoming.retest_action, blocked: entry.blocked === true,
        now: reviewedAt, timeZone: incoming.timeZone || DEFAULT_TIME_ZONE,
      });
      if (restore) Object.assign(entry, restore, { mastery_updated_at: at });
      entry.updated_at = at;
      progress[questionId] = entry;
      if (typeof entry.favorite === "boolean") {
        if (entry.favorite) favorites.add(questionId); else favorites.delete(questionId);
      }
      return writeState({ ...current, progress, retest, favorites: [...favorites].sort((a, b) => Number(a) - Number(b)) }, { expectedRevision: current.revision, studyAction: true });
    });
    return json(res, 200, { ok: true, revision: saved.revision, state: saved });
  }
  if (pathname.startsWith("/api/state/questions/") && pathname.endsWith("/annotation") && method === "PATCH") {
    const questionId = pathname.slice("/api/state/questions/".length, -"/annotation".length);
    if (!/^\d+$/.test(questionId)) return json(res, 400, { ok: false, error: "题目 ID 无效" });
    const incoming = await body(req);
    const expectedRevision = req.headers["if-match"] != null ? Number(req.headers["if-match"]) : Number(incoming.revision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return json(res, 409, { ok: false, code: "REVISION_REQUIRED", error: "批注写入必须携带 revision" });
    const saved = await withLock(async () => {
      const current = await store.readState();
      if (current.revision !== expectedRevision) {
        const error = new Error("本地状态版本已变化，请重新合并");
        error.code = "STATE_CONFLICT"; error.status = 409; error.current = current; throw error;
      }
      const annotations = { ...(current.annotations || {}) };
      const previous = annotations[questionId] && typeof annotations[questionId] === "object" ? annotations[questionId] : { history: [] };
      const markdown = String(incoming.markdown || "").slice(0, 100_000);
      const history = Array.isArray(previous.history) ? previous.history.slice(-9) : [];
      if (previous.markdown !== markdown) history.push({ markdown: previous.markdown || "", updated_at: previous.updated_at || nowIso() });
      annotations[questionId] = { markdown, updated_at: incoming.updated_at || nowIso(), history };
      return writeState({ ...current, annotations }, { expectedRevision: current.revision });
    });
    return json(res, 200, { ok: true, revision: saved.revision, state: saved });
  }
  if (pathname === "/api/state/last-study" && method === "PATCH") {
    const incoming = await body(req);
    const expectedRevision = req.headers["if-match"] != null ? Number(req.headers["if-match"]) : incoming.revision;
    if (!Number.isInteger(Number(expectedRevision)) || Number(expectedRevision) < 0) return json(res, 409, { ok: false, code: "REVISION_REQUIRED", error: "最近学习位置写入必须携带 revision" });
    const saved = await withLock(async () => {
      const current = await store.readState();
      if (expectedRevision != null && current.revision !== expectedRevision) {
        const error = new Error("本地状态版本已变化，请重新合并");
        error.code = "STATE_CONFLICT";
        error.status = 409;
        error.current = current;
        throw error;
      }
      return writeState({ ...current, last_study: { ...incoming, revision: undefined }, updated_at: nowIso() }, { expectedRevision: current.revision });
    });
    return json(res, 200, { ok: true, revision: saved.revision, state: saved });
  }
  if (pathname === "/api/state/migrate" && method === "POST") {
    const incoming = await body(req);
    const saved = await withLock(async () => {
      const current = await store.readState();
      const merged = mergeMigratedState(current, incoming);
      return writeState(merged, { expectedRevision: current.revision, studyImport: true });
    });
    return json(res, 200, { ok: true, state: saved });
  }
  if (pathname === "/api/ai/profiles" && method === "GET") return json(res, 200, { ok: true, profiles: await ai.profiles() });
  if (pathname === "/api/ai/profiles" && method === "POST") return json(res, 200, { ok: true, profile: await ai.upsert(await body(req)) });
  if (pathname.startsWith("/api/ai/profiles/") && pathname.endsWith("/models") && method === "GET") {
    const id = pathname.slice("/api/ai/profiles/".length, -"/models".length);
    return json(res, 200, { ok: true, ...(await ai.models(id)) });
  }
  if (pathname.startsWith("/api/ai/profiles/") && pathname.endsWith("/test") && method === "POST") {
    const id = pathname.slice("/api/ai/profiles/".length, -"/test".length);
    const incoming = await body(req);
    return json(res, 200, await ai.test(id, incoming.kind === "vision" ? "vision" : "text"));
  }
  if (pathname.startsWith("/api/ai/profiles/") && method === "PATCH") {
    const id = pathname.slice("/api/ai/profiles/".length);
    return json(res, 200, { ok: true, profile: await ai.upsert({ ...(await body(req)), id }) });
  }
  if (pathname.startsWith("/api/ai/profiles/") && method === "DELETE") {
    const id = pathname.slice("/api/ai/profiles/".length);
    const incoming = await body(req);
    return json(res, 200, await ai.remove(id, incoming.clearHistory === true));
  }
  if (pathname === "/api/ai/chat" && method === "POST") return ai.streamChat(req, res, await body(req));
  if (pathname === "/api/ai/photo-transcription" && method === "POST") {
    const { profileId, image } = await body(req);
    return json(res, 200, { text: await ai.transcribeQuestionImage(profileId, image, AbortSignal.timeout(90_000)) });
  }
  if (pathname === "/api/ai/diagram" && method === "POST") return json(res, 200, { ok: true, ...(await ai.diagram(await body(req))) });
  if (pathname.startsWith("/api/ai/runs/") && method === "DELETE") return json(res, 200, { ok: ai.stop(pathname.slice("/api/ai/runs/".length)) });
  if (pathname.startsWith("/api/ai/conversations/") && method === "GET") {
    const parts = pathname.slice("/api/ai/conversations/".length).split("/");
    return json(res, 200, { ok: true, ...(await ai.conversation(parts[0], parts[1])) });
  }
  if (pathname.startsWith("/api/ai/conversations/") && method === "DELETE") {
    const parts = pathname.slice("/api/ai/conversations/".length).split("/");
    return json(res, 200, await ai.clearConversation(parts[0], parts[1]));
  }
  if (pathname === "/api/integrations/cxyonly/status" && method === "GET") {
    const status = await client.status();
    const local = await store.readState();
    return json(res, 200, { ...status, needsFirstSync: !local.remote_seeded_at, lastReconcileAt: (await store.readIntegration())?.last_reconcile_at || null });
  }
  if (pathname === "/api/integrations/cxyonly/qr/session" && method === "POST") {
    return json(res, 200, { ok: true, ...(await client.createQrSession()) });
  }
  if (pathname.startsWith("/api/integrations/cxyonly/qr/session/") && method === "GET") {
    const sessionId = decodeURIComponent(pathname.slice("/api/integrations/cxyonly/qr/session/".length));
    return json(res, 200, { ok: true, ...(await client.pollQrSession(sessionId)) });
  }
  if (pathname === "/api/integrations/cxyonly/login" && method === "POST") return json(res, 200, { ok: true, ...(await client.login(await body(req))) });
  if (pathname === "/api/integrations/cxyonly/logout" && method === "POST") { client.csrfToken = null; await store.clearIntegration(); return json(res, 200, { ok: true }); }
  if (pathname === "/api/integrations/cxyonly/pull/preview" && method === "POST") return json(res, 200, await pullPreview());
  if (pathname === "/api/integrations/cxyonly/pull/apply" && method === "POST") return json(res, 200, await applyPull((await body(req)).previewId));
  if (pathname === "/api/integrations/cxyonly/push/preview" && method === "POST") return json(res, 200, await pushPreview());
  if (pathname === "/api/integrations/cxyonly/push/apply" && method === "POST") return json(res, 200, await applyPush((await body(req)).previewId));
  if (pathname === "/api/integrations/cxyonly/reconcile/preview" && method === "POST") {
    const incoming = await body(req);
    return json(res, 200, await reconcilePreview(incoming));
  }
  if (pathname === "/api/integrations/cxyonly/reconcile/apply" && method === "POST") {
    const incoming = await body(req);
    return json(res, 200, await applyReconcile(incoming.previewId, incoming));
  }
  if (pathname === "/api/integrations/cxyonly/export" && method === "GET") {
    const source = url.searchParams.get("source") || "local";
    const value = source === "remote"
      ? (await client.pullDocument()).document
      : source === "backup"
        ? await store.readProgress()
        : source === "android"
          ? localToAndroidDocument(await store.readState())
          : await store.readState();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename=daguan-${source}-${new Date().toISOString().slice(0, 10)}.json`, "Cache-Control": "no-store" });
    return res.end(JSON.stringify(value, null, 2));
  }
  return serveStatic(pathname, res, url.searchParams.get("bank"));
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".ico": "image/x-icon" };
async function serveStatic(requestPath, res, bankId = null) {
  let relative;
  try { relative = decodeURIComponent(requestPath); } catch { return json(res, 400, { error: "路径错误" }); }
  if (relative === "/" || relative === "") relative = DEFAULT_PAGE;
  const isBankData = relative.startsWith("/data/");
  const bankRoot = isBankData ? questionBank?.dataRoot(bankId) : null;
  if (isBankData && bankId && !bankRoot) return json(res, 404, { error: "题库版本不存在" });
  const staticRoot = bankRoot || WEB_ROOT;
  const staticPath = bankRoot ? relative.slice("/data".length) : relative;
  const target = path.resolve(staticRoot, `.${staticPath}`);
  if (!target.startsWith(`${staticRoot}${path.sep}`)) return json(res, 403, { error: "禁止访问" });
  try {
    let file = target;
    try { const stat = await fs.stat(file); if (stat.isDirectory()) file = path.join(file, "index.html"); }
    catch {
      if (!bankRoot || !staticPath.startsWith("/assets/")) throw new Error("resource missing");
      const assetName = path.basename(staticPath);
      if (!/^[0-9a-f]{64}\.(png|jpe?g|webp|gif)$/.test(assetName)) throw new Error("resource missing");
      file = path.join(WEB_ROOT, "data", "assets", assetName);
      try { await fs.access(file); }
      catch {
        const versionsRoot = path.join(store.dataDir, "question-bank", "versions");
        const versions = await fs.readdir(versionsRoot).catch(() => []);
        let found = false;
        for (const version of versions) {
          if (!/^[0-9a-f-]{36}$/.test(version)) continue;
          const candidate = path.join(versionsRoot, version, "assets", assetName);
          try { await fs.access(candidate); file = candidate; found = true; break; } catch {}
        }
        if (!found) throw new Error("resource missing");
      }
    }
    const ext = path.extname(file).toLowerCase();
    const isHtml = ext === ".html";
    const isServiceWorker = path.basename(file) === "service-worker.js";
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": isBankData || isHtml || isServiceWorker ? "no-store" : "public, max-age=3600",
    });
    return res.end(await fs.readFile(file));
  } catch {
    return json(res, 404, { error: "资源不存在" });
  }
}

const server = http.createServer((req, res) => {
  route(req, res).catch((error) => errorJson(res, error));
});

let lease;
for (let attempt = 0; attempt < 60; attempt += 1) {
  lease = await acquireServiceInstance(store.dataDir, { host: HOST, port: PORT });
  if (lease.acquired || !lease.recovering) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
if (!lease?.acquired) {
  if (lease?.owner && await waitForServiceOwner(lease.owner)) {
    const url = serviceOwnerUrl(lease.owner);
    console.log(`SERVICE_INSTANCE_REUSED ${url}`);
    openBrowser(url);
    process.exitCode = 0;
  } else {
    const error = new Error(lease?.recovering
      ? "本地服务实例锁仍在恢复，请稍后重试"
      : `服务实例 PID ${lease?.owner?.pid ?? "未知"}（端口 ${lease?.owner?.port ?? "未知"}，实例 ${lease?.owner?.instanceId ?? "未知"}）持有数据目录 ${store.dataDir}，但健康检查未确认服务。可能是旧服务仍在退出，也可能是 Windows 重用了 PID。请先检查该 PID 的命令行和该端口；仅在确认没有 Daguan 服务进程使用此目录后，删除 ${path.join(store.dataDir, ".service-instance.json")} 并重试。切勿在服务进程仍运行时删除锁，以免两个进程同时写入。`);
    error.code = "SERVICE_INSTANCE_HELD";
    throw error;
  }
} else {
  serviceInstance = lease.owner;
  try {
    await store.readState();
    await studyActivity.ensure();
    questionBank = await createQuestionBankUpdater({
      dataDir: store.dataDir, bundledDataDir: path.join(WEB_ROOT, "data"),
      enabled: process.env.DAGUAN_AUTO_UPDATE_BANK === "1",
      getAuthToken: async () => (await store.readIntegration())?.token || null,
      onUpdate: (pointer) => {
        knownIdsPromise = null;
        const event = `event: bank-updated\ndata: ${JSON.stringify({ activeId: pointer.id, total: pointer.total })}\n\n`;
        for (const response of stateEventClients) {
          try { response.write(event); } catch { stateEventClients.delete(response); }
        }
      },
    });
    exams = await createExamService({
      dataDir: store.dataDir, bundledDataDir: path.join(WEB_ROOT, "data"),
      getActiveBankId: () => questionBank.status().activeId,
      getProgress: async () => (await store.readState()).progress,
      bankRoot: id => questionBank.dataRoot(id),
    });
    examGrader = createExamGrader({
      exams, ai,
      loadImage: createExamImageLoader({ dataDir: store.dataDir, bundledDataDir: path.join(WEB_ROOT, "data"), bankRoot: id => questionBank.dataRoot(id) }),
    });
    await new Promise((resolve, reject) => {
      const onError = (error) => { server.off("listening", onListening); reject(error); };
      const onListening = () => { server.off("error", onError); resolve(); };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(PORT, HOST);
    });
  } catch (error) {
    await lease.release();
    throw error;
  }
  console.log(`SERVICE_INSTANCE_READY http://${HOST}:${PORT}/ ${serviceInstance.instanceId}`);
  questionBank.start();
  examGrader.resumePending().catch(error => console.warn(`阅卷恢复失败：${error.message}`));
  const examSweep = setInterval(() => {
    exams.listSessions().then(sessions => Promise.all(sessions.filter(session => session.status === "submitted").map(maybeAutoGrade)))
      .catch(error => console.warn(`考试状态检查失败：${error.message}`));
  }, 15_000);
  examSweep.unref();
  openBrowser(`http://${HOST}:${PORT}/index.html${process.env.DAGUAN_BROWSER_PACKAGE === "1" ? "?browserPackage=1" : ""}`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const response of stateEventClients) {
      try { response.write("event: server-stopping\ndata: {}\n\n"); response.end(); } catch {}
    }
    stateEventClients.clear();
    clearInterval(examSweep);
    server.close(async () => {
      await examGrader?.close();
      await exams?.close();
      await questionBank?.stop();
      await lease.release();
      process.exit(0);
    });
    // Do not force-close active requests here: an in-flight state write must finish
    // before the data-directory lease is released to another process.
  };
  requestGracefulShutdown = shutdown;
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("disconnect", shutdown);
  process.on("message", (message) => {
    if (message?.type === "shutdown") void shutdown();
  });
}
