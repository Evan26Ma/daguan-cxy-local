import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { mergeLocalQuestionBanks } from "../shared/local-question-banks.mjs";
import { applyOfficialCategoryOrders, readOfficialMockOrders } from "./official-question-bank.mjs";

const DEFAULT_SOURCE = "https://hsad.xyz/daguan-math";
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const STALE_STAGE_PATTERN = /^\.staging-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CATALOG_FETCH = Object.freeze({ timeoutMs: 10_000, attempts: 3, retryDelayMs: 600 });

export function catalogSource() {
  return String(process.env.DAGUAN_CATALOG_SOURCE || DEFAULT_SOURCE).replace(/\/+$/, "");
}

// Manifest file names come from the network; resolve them against a fixed root
// and reject every spelling Windows would trim or reinterpret as a path escape.
export function catalogTarget(baseDir, value) {
  if (typeof value !== "string" || !value || value.length > 240) throw new Error("官网题库文件名无效");
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:*?"<>|\x00-\x1f]/.test(part)
    || /[. ]$/.test(part) || WINDOWS_RESERVED.test(part))) {
    throw new Error(`官网题库文件名无效：${value}`);
  }
  if (path.extname(value).toLowerCase() !== ".json") throw new Error(`官网题库只同步 JSON 文件：${value}`);
  const target = path.resolve(baseDir, ...parts);
  const relative = path.relative(baseDir, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`官网题库文件名越界：${value}`);
  return target;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryable(error) {
  const status = Number(error?.status) || 0;
  return !status || status === 408 || status === 429 || status >= 500;
}

function describeFetchError(error, url, timeoutMs) {
  if (error?.name === "TimeoutError" || error?.cause?.name === "TimeoutError") {
    const budget = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} 秒` : `${timeoutMs} 毫秒`;
    return new Error(`连接官网题库超时（${budget}）：${url}`);
  }
  const reason = error?.cause?.code || error?.cause?.message || error?.message || String(error);
  return new Error(`连接官网题库失败（${reason}）：${url}`);
}

async function fetchJsonOnce(url, timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (externalSignal?.aborted) throw externalSignal.reason || error;
    throw describeFetchError(error, url, timeoutMs);
  }
  if (!response.ok) {
    const error = new Error(`${response.status} ${response.statusText}: ${url}`);
    error.status = response.status;
    throw error;
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`官网题库返回的内容不是有效 JSON：${url}`);
  }
}

export async function fetchJson(url, retry = CATALOG_FETCH) {
  const attempts = Math.max(1, Math.min(10, Number(retry?.attempts) || CATALOG_FETCH.attempts));
  const timeoutMs = Math.max(1, Number(retry?.timeoutMs) || CATALOG_FETCH.timeoutMs);
  const retryDelayMs = Math.max(0, Number(retry?.retryDelayMs ?? CATALOG_FETCH.retryDelayMs));
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) await sleep(retryDelayMs * (attempt - 1));
    try {
      return await fetchJsonOnce(url, timeoutMs, retry?.signal);
    } catch (error) {
      if (retry?.signal?.aborted || !retryable(error)) throw error;
      lastError = error;
    }
  }
  if (attempts > 1) lastError.message = `${lastError.message}（已尝试 ${attempts} 次）`;
  throw lastError;
}

function questionIdsFromShard(value) {
  return Array.isArray(value) ? value.map((item) => String(item?.id ?? item?.question_id ?? "")).filter(Boolean) : [];
}

function manifestFingerprint(manifest) {
  return createHash("sha256").update(JSON.stringify({
    version: manifest.version ?? null,
    total: Number(manifest.total),
    shards: manifest.shards,
    synced_at: manifest.synced_at ?? null,
  })).digest("hex");
}

function isProcessGone(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error?.code === "ESRCH";
  }
}

export async function cleanStaleStageDirs(dataDir) {
  const entries = await fs.readdir(dataDir, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = STALE_STAGE_PATTERN.exec(entry.name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!isProcessGone(pid)) continue;
    const candidate = path.resolve(dataDir, entry.name);
    if (path.dirname(candidate) !== path.resolve(dataDir)) continue;
    await fs.rm(candidate, { recursive: true, force: true }).catch(() => {});
    removed += 1;
  }
  return removed;
}

async function readReadyLocalManifest(dataDir, required) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(dataDir, "manifest.json"), "utf8"));
    if (!manifest || !manifest.shards || !Number.isFinite(Number(manifest.total)) || Number(manifest.total) <= 0) return null;
    for (const file of required) await fs.access(catalogTarget(dataDir, file));
    for (const meta of Object.values(manifest.shards)) {
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
      await fs.access(catalogTarget(dataDir, meta.file));
    }
    return manifest;
  } catch {
    return null;
  }
}

export async function refreshCatalog(rootDir, progress = () => {}, retry = CATALOG_FETCH) {
  const source = catalogSource();
  const dataDir = path.join(rootDir, "web", "data");
  await fs.mkdir(dataDir, { recursive: true });
  await cleanStaleStageDirs(dataDir);
  const manifest = await fetchJson(`${source}/data/manifest.json`, retry);
  if (!manifest || !manifest.shards || !Number.isFinite(Number(manifest.total))) throw new Error("官网题库 manifest 无效");
  const required = ["categories.json", "category_questions.json", "id_index.json", "search_index.json"];
  const shardFiles = Object.values(manifest.shards).map((meta) => {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error("官网题库 manifest 分片无效");
    catalogTarget(dataDir, meta.file);
    return meta.file;
  });
  const files = [...required, ...shardFiles];
  for (const file of files) catalogTarget(dataDir, file);
  const remoteFingerprint = manifestFingerprint(manifest);
  if (!retry?.force) {
    const localManifest = await readReadyLocalManifest(dataDir, required);
    if (localManifest) {
      const localSourceTotal = Number(localManifest.source_total) || 0;
      const remoteTotal = Number(manifest.total);
      const localSyncedAt = Date.parse(localManifest.synced_at || "") || 0;
      const remoteSyncedAt = Date.parse(manifest.synced_at || "") || 0;
      if (localSourceTotal > remoteTotal || (localSyncedAt > 0 && remoteSyncedAt > 0 && localSyncedAt > remoteSyncedAt)) {
        return {
          ok: true,
          unchanged: true,
          skipped: "local_newer",
          total: Number(localManifest.total),
          files: 0,
          version: localManifest.version || localManifest.synced_at || null,
        };
      }
      if (localManifest.mirror_fingerprint === remoteFingerprint
        || (remoteSyncedAt > 0 && localSyncedAt === remoteSyncedAt && (localSourceTotal || Number(localManifest.total)) === remoteTotal)) {
        return {
          ok: true,
          unchanged: true,
          skipped: "up_to_date",
          total: Number(localManifest.total),
          files: 0,
          version: localManifest.version || localManifest.synced_at || null,
        };
      }
    }
  }
  const stageDir = path.join(dataDir, `.staging-${process.pid}-${randomUUID()}`);
  await fs.mkdir(stageDir, { recursive: true });
  try {
    const seen = new Set();
    let completed = 0;
    for (const file of files) {
      const target = catalogTarget(stageDir, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const value = await fetchJson(`${source}/data/${file}`, retry);
      if (file.startsWith("shards/")) {
        for (const id of questionIdsFromShard(value)) {
          if (seen.has(id)) throw new Error(`题库题号重复：${id}`);
          seen.add(id);
        }
      }
      await fs.writeFile(target, JSON.stringify(value));
      completed += 1;
      progress({ completed, total: files.length, file });
    }
    if (seen.size !== Number(manifest.total)) throw new Error(`题库数量校验失败：manifest ${manifest.total}，分片 ${seen.size}`);
    manifest.asset_base = "./data/assets/";
    manifest.synced_at = new Date().toISOString();
    manifest.mirror_fingerprint = remoteFingerprint;
    await fs.writeFile(path.join(stageDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    await mergeLocalQuestionBanks(stageDir, dataDir);
    const mockOrders = await readOfficialMockOrders(dataDir);
    if (mockOrders) {
      const [stageCategories, stageCategoryQuestions] = await Promise.all([
        fs.readFile(path.join(stageDir, "categories.json"), "utf8").then(JSON.parse),
        fs.readFile(path.join(stageDir, "category_questions.json"), "utf8").then(JSON.parse),
      ]);
      applyOfficialCategoryOrders(stageCategoryQuestions, mockOrders, stageCategories);
      await fs.writeFile(path.join(stageDir, "category_questions.json"), JSON.stringify(stageCategoryQuestions));
    }
    for (const file of [...files, "manifest.json"]) {
      const from = catalogTarget(stageDir, file);
      const to = catalogTarget(dataDir, file);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to);
    }
    const mergedManifest = await fs.readFile(path.join(dataDir, "manifest.json"), "utf8").then(JSON.parse);
    return { ok: true, total: mergedManifest.total, files: files.length + 1, version: manifest.version || manifest.synced_at };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}
