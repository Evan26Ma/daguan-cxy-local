#!/usr/bin/env node
import { readFile, access } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL("..", import.meta.url)));
const web = join(root, "web");
const data = join(web, "data");

const required = [
  "index.html",
  "landing.html",
  "landing.css",
  "landing.js",
  "assets/landing/local-mark.svg",
  "assets/landing/math-surface.svg",
  "styles.css",
  "app2.js",
  "search-core.js",
  "manifest.webmanifest",
  "service-worker.js",
  "vendor/marked.min.js",
  "vendor/katex.min.js",
  "vendor/katex.min.css",
  "data/manifest.json",
  "data/categories.json",
  "data/category_questions.json",
  "data/id_index.json",
  "data/search_index.json",
  "data/search_v2.json",
  "data/exam_index.json",
  "data/official_lists.json",
  "data/knowledge_concepts.json",
];
for (const file of required) {
  await access(join(web, file));
}
const katexCss = await readFile(join(web, "vendor/katex.min.css"), "utf8");
for (const match of katexCss.matchAll(/url\((?:["']?)(fonts\/[^)"']+)/g)) {
  await access(join(web, "vendor", match[1]));
}

const manifest = JSON.parse(await readFile(join(data, "manifest.json"), "utf8"));
const ids = new Set();
let questionCount = 0;
const missingAssets = new Set();
for (const meta of Object.values(manifest.shards || {})) {
  const questions = JSON.parse(await readFile(join(data, meta.file), "utf8"));
  if (questions.length !== meta.count) {
    throw new Error(`${meta.file}: manifest count ${meta.count}, actual ${questions.length}`);
  }
  for (const question of questions) {
    if (ids.has(String(question.id))) throw new Error(`重复题号: ${question.id}`);
    ids.add(String(question.id));
    questionCount += 1;
    // 选择题必须有可点选项与对得上的 correct_labels，否则前端渲染不出选项、无法判题。
    if (question.type === "single_choice" || question.type === "multiple_choice") {
      const labels = new Set((question.options || [])
        .map(option => String(option?.label || "").trim().toUpperCase()).filter(Boolean));
      const answers = (Array.isArray(question.correct_labels) ? question.correct_labels : [])
        .map(label => String(label).trim().toUpperCase());
      if (!labels.size) throw new Error(`选择题缺少可选项: ${question.id}`);
      if (!answers.length) throw new Error(`选择题缺少正确选项标记: ${question.id}`);
      for (const answer of answers) {
        if (!labels.has(answer)) throw new Error(`选择题正确答案不在选项里: ${question.id} ${answer}`);
      }
      if (question.type === "single_choice" && answers.length !== 1) {
        throw new Error(`单选题正确选项数不为 1: ${question.id}`);
      }
      if (question.type === "multiple_choice" && answers.length < 2) {
        throw new Error(`多选题正确选项少于 2 个: ${question.id}`);
      }
    }
    const text = JSON.stringify(question);
    // 原生解析图片已外置为 assets/<sha256>.<ext>：按引用里的真实扩展名核对文件，
    // 远程 question-assets/<hash> 仍按历史的 .png 命名查本地缓存。
    for (const match of text.matchAll(/(?:assets\/|question-assets\/)([0-9a-fA-F]{64})(?:\.(png|jpe?g|webp|gif))?/g)) {
      const name = `${match[1]}.${(match[2] || "png").toLowerCase().replace(/^jpg$/, "jpeg")}`;
      if (!existsSync(join(data, "assets", name))) missingAssets.add(name);
    }
  }
}
if (questionCount !== manifest.total) {
  throw new Error(`题目总量不一致: manifest=${manifest.total}, actual=${questionCount}`);
}
const readData = async file => JSON.parse(await readFile(join(data, file), "utf8"));
const [officialLists, knowledge] = await Promise.all([
  readData("official_lists.json"),
  readData("knowledge_concepts.json"),
]);
if (officialLists.version !== 1 || !Array.isArray(officialLists.lists)) throw new Error("官方题单格式不合法");
const listIds = new Set();
for (const list of officialLists.lists) {
  if (!list.id || !list.title || listIds.has(list.id) || !Array.isArray(list.questionIds) ||
      list.questionIds.some(id => !ids.has(String(id))) || list.questionIds.length !== new Set(list.questionIds).size) {
    throw new Error(`官方题单索引不一致：${list.id}`);
  }
  listIds.add(list.id);
}
if (knowledge.version !== 1 || !Array.isArray(knowledge.concepts) || !Array.isArray(knowledge.examQuestions)) {
  throw new Error("考点图谱格式不合法");
}
const conceptIds = new Set(knowledge.concepts.map(concept => concept.id));
if (conceptIds.size !== knowledge.concepts.length) throw new Error("考点图谱含重复知识点");
const links = new Map(Object.entries(knowledge.conceptQuestions).map(([id, questionIds]) => [id, new Set(questionIds.map(String))]));
for (const [questionId, conceptList] of Object.entries(knowledge.questionConcepts)) {
  if (!ids.has(questionId) || conceptList.some(id => !conceptIds.has(id) || !links.get(id)?.delete(questionId))) {
    throw new Error(`题目与知识点索引不一致：${questionId}`);
  }
}
if ([...links].some(([id, remaining]) => !conceptIds.has(id) || remaining.size)) throw new Error("考点图谱反向索引不一致");
for (const entry of knowledge.examQuestions) {
  if (!ids.has(String(entry.questionId)) || entry.conceptIds.some(id => !conceptIds.has(id))) {
    throw new Error(`真题考点索引不一致：${entry.questionId}`);
  }
}
for (const file of ["index.html", "legacy.html", "landing.html"]) {
  const html = await readFile(join(web, file), "utf8");
  // 导航和下载外链不影响离线加载；页面依赖仍须保存在本地。
  for (const tag of html.matchAll(/<(?:script|link|img|source|video|audio|iframe|embed|object)\b[^>]*>/gi)) {
    for (const attribute of tag[0].matchAll(/\b(?:src|href|srcset|poster|data)\s*=\s*["']([^"']*)["']/gi)) {
      if (/(?:https?:)?\/\//i.test(attribute[1])) {
        throw new Error(`${file} 仍包含外部加载资源`);
      }
    }
  }
}
for (const file of ["app2.js", "app-legacy.js", "ui-version.js", "search-core.js", "styles.css", "legacy.css", "design-tokens.css", "landing.js", "landing.css", "manifest.webmanifest", "service-worker.js"]) {
  const text = await readFile(join(web, file), "utf8");
  // Bilibili links are explicit navigation, never fetched for offline rendering.
  const dependencies = text.replace(/https:\/\/www\.bilibili\.com\/video\//g, "");
  if (/https?:\/\//i.test(dependencies)) {
    throw new Error(`${file} 仍包含外部 URL`);
  }
}
console.log(`题库验证通过：${questionCount} 题，${ids.size} 个唯一题号`);
if (missingAssets.size) {
  console.warn(`警告：缺少 ${missingAssets.size} 张题图；运行 npm run sync:data 并提供 DAGUAN_ASSET_TOKEN 后补齐`);
} else {
  console.log("题图验证通过");
}
