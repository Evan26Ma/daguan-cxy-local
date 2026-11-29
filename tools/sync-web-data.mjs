#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { syncOfficialQuestionBank } from "../local-server/official-question-bank.mjs";
import { writeOfficialEnrichment } from "../local-server/official-catalog-enrichment.mjs";
import { mergeLocalQuestionBanks } from "../shared/local-question-banks.mjs";
import { buildExamTruth } from "./build-exam-truth.mjs";
import { buildSearchIndex } from "./build-search-index.mjs";

const { values: options } = parseArgs({ options: {
  snapshot: { type: "string" },
  existing: { type: "boolean" },
  "indexes-only": { type: "boolean" },
} });
if (Object.values(options).filter(Boolean).length > 1) throw new Error("请选择一种构建方式：离线快照、已有本地库、仅重建索引");
const dataDir = fileURLToPath(new URL("../web/data/", import.meta.url));
if (options.existing) {
  const result = await mergeLocalQuestionBanks(dataDir);
  console.log(`现有题库已合并 ${result.added} 道本地补充题`);
} else if (!options["indexes-only"]) {
  const result = await syncOfficialQuestionBank({
    targetDir: dataDir,
    snapshotDir: options.snapshot ? resolve(options.snapshot) : null,
    authToken: options.snapshot ? null : (process.env.DAGUAN_OFFICIAL_TOKEN || null),
  });
  console.log(`官网 ${result.sourceTotal} 题 + 本地专有 ${result.total - result.sourceTotal} 题 = ${result.total} 题；缺少 ${result.missingAssets} 张题图，未分类 ${result.unresolvedCategories} 题`);
}

const { index, warnings } = buildExamTruth(dataDir);
if (warnings.length) console.warn(`真题题号有 ${warnings.length} 项需要核对，推断项已在索引中标记`);
const [search, enrichment] = await Promise.all([
  buildSearchIndex(dataDir),
  writeOfficialEnrichment(dataDir, { examIndex: index }),
]);
await Promise.all([
  writeFile(join(dataDir, "exam_index.json"), JSON.stringify(index)),
  writeFile(join(dataDir, "search_v2.json"), JSON.stringify(search)),
]);
const conceptLabel = enrichment.conceptSource === "local_annotations" ? "本地标注知识点" : "官方考纲技能点";
console.log(`已重建 ${index.papers.length} 份真题试卷、${search.docs.length} 题搜索索引、${enrichment.lists} 份官方题单及 ${enrichment.concepts} 个${conceptLabel}`);
