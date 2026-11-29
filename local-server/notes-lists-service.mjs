import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { decodeStudyImage } from "./exam-service.mjs";

const predefined = ["典型好题", "计算易错", "概念辨析", "二级结论", "待二刷"];
const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const attachmentName = /^[a-f0-9]{64}\.(png|jpg|webp)$/;
const numericId = value => /^\d{1,16}$/.test(String(value));
const fail = (status, message) => Object.assign(new Error(message), { status });
const initial = () => ({
  version: 1, revision: 0, lists: {}, official: {},
  tags: Object.fromEntries(predefined.map((name, i) => [`preset-${i}`, { name, preset: true }])),
  noteTags: {},
});

function title(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || Array.from(text).length > 40 || /[\r\n\0]/.test(text)) throw fail(400, "标题须为 1 至 40 字");
  return text;
}

export function parseQuestionIds(value, known) {
  if (!Array.isArray(value) && typeof value !== "string") throw fail(400, "请填写题号");
  const input = (Array.isArray(value) ? value : value.trim().split(/[,，、\s]+/).filter(Boolean)).map(String);
  if (input.length > 20_000) throw fail(400, "题号数量超过上限");
  const questionIds = [], invalid = [];
  const unique = [...new Set(input)];
  for (const id of unique) {
    if (numericId(id) && (!known || known.has(id))) questionIds.push(id);
    else invalid.push(id);
  }
  return { questionIds, invalid, duplicates: input.length - unique.length };
}

export function createNotesListsService({ dataDir, knownIds }) {
  const filename = path.join(dataDir, "notes-lists.json");
  const attachmentDir = path.join(dataDir, "note-attachments");
  let writes = Promise.resolve();

  async function read() {
    try {
      const data = JSON.parse(await fs.readFile(filename, "utf8"));
      if (data.version !== 1 || !Number.isSafeInteger(data.revision) ||
          !["lists", "official", "tags", "noteTags"].every(key => data[key] && typeof data[key] === "object" && !Array.isArray(data[key]))) {
        throw fail(500, "笔记与题单数据格式异常，原文件已保留");
      }
      return data;
    } catch (error) {
      if (error.code === "ENOENT") return initial();
      if (error instanceof SyntaxError) throw fail(500, "笔记与题单数据损坏，原文件已保留");
      throw error;
    }
  }

  async function mutate(input) {
    const next = writes.catch(() => {}).then(async () => {
      const data = await read();
      if (data.revision !== input.revision) throw fail(409, "笔记或题单已在其他页面修改，请刷新后重试");
      const key = String(input.id || "");
      let changedId = key;
      switch (input.action) {
        case "save-list": {
          if (key && !Object.hasOwn(data.lists, key)) throw fail(404, "题单不存在");
          const known = await knownIds();
          if (!known) throw fail(503, "题库索引暂不可用");
          const old = data.lists[key];
          const { questionIds: kept, invalid } = parseQuestionIds(input.questionIds, new Set([...known, ...(old?.questionIds || [])]));
          if (invalid.length) throw fail(400, "题单包含无效题号，请先预览");
          changedId = key || randomUUID();
          data.lists[changedId] = { id: changedId, title: title(input.title), description: String(input.description || "").slice(0, 4000), questionIds: kept,
            lastQuestionId: kept.includes(old?.lastQuestionId) ? old.lastQuestionId : null };
          break;
        }
        case "delete-list":
          if (!Object.hasOwn(data.lists, key)) throw fail(404, "题单不存在");
          delete data.lists[key];
          break;
        case "official": {
          if (!/^[A-Za-z0-9:_-]{1,96}$/.test(key)) throw fail(400, "官方题单 ID 无效");
          const value = Object.hasOwn(data.official, key) ? data.official[key] : {};
          if (typeof input.joined === "boolean") value.joined = input.joined;
          if (typeof input.pinned === "boolean") value.pinned = input.pinned;
          if (value.pinned) value.joined = true;
          if (input.joined === false) Object.assign(value, { joined: false, pinned: false });
          if (numericId(input.questionId)) value.lastQuestionId = String(input.questionId);
          Object.defineProperty(data.official, key, { value, enumerable: true, configurable: true, writable: true });
          break;
        }
        case "position": {
          if (!Object.hasOwn(data.lists, key)) throw fail(404, "题单不存在");
          const list = data.lists[key], id = String(input.questionId);
          if (list.questionIds.includes(id)) list.lastQuestionId = id;
          break;
        }
        case "save-tag": {
          const name = title(input.name);
          if (key && (!Object.hasOwn(data.tags, key) || data.tags[key].preset)) throw fail(400, "请选择个人标签");
          if (Object.entries(data.tags).some(([id, tag]) => id !== key && tag.name === name)) throw fail(409, "已有同名标签");
          changedId = key || randomUUID();
          data.tags[changedId] = { name, preset: false };
          break;
        }
        case "delete-tag":
          if (!Object.hasOwn(data.tags, key) || data.tags[key].preset) throw fail(400, "请选择个人标签");
          delete data.tags[key];
          for (const [id, tags] of Object.entries(data.noteTags)) {
            const kept = tags.filter(tag => tag !== key);
            if (kept.length) data.noteTags[id] = kept;
            else delete data.noteTags[id];
          }
          break;
        case "note-tags": {
          if (!numericId(key) || !Array.isArray(input.tags)) throw fail(400, "题号或标签无效");
          const tags = [...new Set(input.tags)];
          if (tags.length > 40 || tags.some(id => typeof id !== "string" || !Object.hasOwn(data.tags, id))) throw fail(400, "笔记含未知或过多的标签");
          if (tags.length) data.noteTags[key] = tags;
          else delete data.noteTags[key];
          break;
        }
        default: throw fail(400, "不支持的操作");
      }
      data.revision++;
      await fs.mkdir(dataDir, { recursive: true });
      const stage = `${filename}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(stage, JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" });
        await fs.rename(stage, filename);
      } finally { await fs.rm(stage, { force: true }); }
      return { data, changedId };
    });
    writes = next;
    return next;
  }

  async function safeAttachmentDir(create = false) {
    if (create) await fs.mkdir(attachmentDir, { recursive: true });
    const info = await fs.lstat(attachmentDir).catch(error => {
      if (error.code === "ENOENT") throw fail(404, "找不到笔记图片");
      throw error;
    });
    if (!info.isDirectory() || info.isSymbolicLink()) throw fail(500, "笔记图片目录无效");
  }

  async function readAttachment(name) {
    if (!attachmentName.test(name)) throw fail(404, "找不到笔记图片");
    await safeAttachmentDir();
    const file = path.join(attachmentDir, name);
    const stat = await fs.lstat(file).catch(error => {
      if (error.code === "ENOENT") throw fail(404, "找不到笔记图片");
      throw error;
    });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 3 * 1024 * 1024) throw fail(404, "笔记图片无效");
    const mime = Object.keys(extensions).find(key => name.endsWith("." + extensions[key]));
    return { mime, bytes: await fs.readFile(file) };
  }

  async function uploadAttachment(dataUrl) {
    const { bytes, mime } = decodeStudyImage(dataUrl);
    await safeAttachmentDir(true);
    const name = createHash("sha256").update(bytes).digest("hex") + "." + extensions[mime];
    const file = path.join(attachmentDir, name);
    const stage = path.join(attachmentDir, randomUUID() + ".tmp");
    try {
      await fs.writeFile(stage, bytes, { flag: "wx", mode: 0o600 });
      await fs.link(stage, file).catch(error => { if (error.code !== "EEXIST") throw error; });
      await readAttachment(name);
    } finally { await fs.rm(stage, { force: true }); }
    return { name, url: `./api/notes-lists/attachments/${name}` };
  }

  return { read, mutate, async preview(value) {
    const known = await knownIds();
    if (!known) throw fail(503, "题库索引暂不可用");
    return parseQuestionIds(value, known);
  }, uploadAttachment, readAttachment };
}
