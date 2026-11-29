import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const roots = [
  [223, "高等数学"], [1, "线性代数"], [601, "概率统计"], [836, "历年真题"], [2500, "模拟卷"],
];
const aliases = new Map([
  ["高数", 223], ["线代", 1], ["概率论与数理统计", 601], ["概率论", 601], ["真题", 836],
  ["真题大观", 836], ["模拟哥专区", 2500], ...roots.map(([id, name]) => [name, id]),
]);
const examNames = ["数一", "数二", "数三"];
const mathNames = new Map([["1", "数一"], ["2", "数二"], ["3", "数三"],
  ["数学一", "数一"], ["数学二", "数二"], ["数学三", "数三"], ...examNames.map(name => [name, name])]);
const idFrom = value => typeof value === "object" && value !== null
  ? (value.question_id ?? value.questionId ?? value.id) : value;
const conceptIdFrom = value => String(value?.concept_id ?? value?.skill_id ?? value?.id ?? value);
const arrayFrom = value => Array.isArray(value) ? value :
  (Array.isArray(value?.data) ? value.data : (value?.data?.items ?? value?.items ?? []));
const nameOf = node => String(node?.label ?? node?.name ?? node?.title ?? "").trim();
const numericId = value => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const readJson = async (directory, name) => JSON.parse(await fs.readFile(path.join(directory, name), "utf8"));
const readOptionalJson = (directory, name) => readJson(directory, name)
  .catch(error => { if (error.code === "ENOENT") return null; throw error; });

function categoryTree() {
  return roots.map(([id, name]) => ({ id, name, children: [] }));
}

function categoryLookup(categories) {
  const lookup = new Map();
  function visit(nodes, parent = null) {
    for (const node of nodes) {
      lookup.set(Number(node.id), { node, parent });
      visit(node.children ?? [], node);
    }
  }
  visit(categories);
  return lookup;
}

function ensureChild(parent, name, byId, explicitId = null) {
  parent.children ??= [];
  const child = parent.children.find(entry => explicitId == null ? entry.name === name : entry.id === explicitId);
  if (child) return child;
  const hash = createHash("sha256").update(`${parent.id}/${name}`).digest().readUInt32BE();
  const id = explicitId ?? 20_000_000 + hash;
  if (byId.has(id)) throw new Error(`目录编号冲突：${id}（${name}）`);
  const added = { id, name, children: [] };
  parent.children.push(added);
  byId.set(id, { node: added, parent });
  return added;
}

export function rebuildOfficialDirectories(complete, mock) {
  const categories = categoryTree();
  const byId = categoryLookup(categories);
  const members = new Map();
  const activeMockIds = new Set();
  function visit(raw, parent, isMock) {
    const rawName = nameOf(raw);
    const name = parent?.id === 2500 || parent?.id === 836 ? (mathNames.get(rawName) ?? rawName) : rawName;
    const categoryId = numericId(raw.category_id ?? raw.categoryId ?? raw.id);
    const rootId = aliases.get(name) ?? (roots.some(([id]) => id === categoryId) ? categoryId : null);
    const existing = byId.get(rootId ?? categoryId)?.node;
    const node = existing ?? (parent && name ? ensureChild(parent, name, byId, categoryId) : null);
    for (const item of arrayFrom(raw.items ?? raw.questions ?? raw.question_ids ?? raw.questionIds)) {
      if (item?.available === false) continue;
      const id = numericId(idFrom(item));
      if (id == null) continue;
      if (isMock) activeMockIds.add(id);
      if (node) {
        const ids = members.get(id) ?? new Set();
        ids.add(node.id);
        members.set(id, ids);
      }
    }
    for (const child of raw.children ?? []) visit(child, node ?? parent, isMock);
  }
  for (const [bundle, isMock] of [[complete, false], [mock, true]]) {
    const body = bundle?.data ?? bundle;
    for (const root of Array.isArray(body) ? body : (body?.roots ?? body?.directory?.roots ?? [])) {
      visit(root, isMock ? byId.get(2500).node : null, isMock);
    }
  }
  return { categories, members, activeMockIds };
}

export function attachDirectoryMembership(questions, members) {
  if (!members?.size) return questions;
  return questions.map(question => {
    const membership = members.get(Number(question.id));
    if (!membership?.size) return question;
    const ids = [...new Set([...(question.category_ids ?? []).map(Number), ...membership])];
    // Explicitly assigned and locally reviewed categories keep their original precedence.
    return { ...question, category_id: question.category_id ?? [...membership].at(-1), category_ids: ids };
  });
}

const mockSources = [
  { label: "张宇四套卷", source: /(?:张宇)?张?四套卷?|张四/, year: /(?:2027|(?<!\d)27)(?:\s*[版年])?/, requiresExam: true },
  { label: "李林押题王四套卷", source: /(?:李林\s*)?押题王\s*四套|李林\s*四套卷?/, year: /(?:2027|(?<!\d)27)(?:\s*[版年])?/, requiresExam: true },
  { label: "合工大超越十套卷", source: /合工大|超越/, year: /(?:2027|(?<!\d)27)(?:\s*[版年])?/, requiresExam: true },
  { label: "极限哥三套卷", source: /极限哥/, requiresExam: false },
  { label: "小阿 Giao 四套卷", source: /小阿\s*giao/i, requiresExam: false },
];
const setNumber = /(?:卷[（(]?\s*|第\s*)([一二三四五六七八九十]|10|[1-9])(?!\d)\s*(?:[套卷）)]|$|[\s第、;；题])|^\s*([一二三四五六七八九十]|10|[1-9])(?=\s*(?:套|第|$|[（(、]))/;
const chineseDigits = new Map([..."一二三四五六七八九十"].map((digit, index) => [digit, index + 1]));
const workbook = /(?<!\d)(880|900|1000)(?!\d)/;
const chapterNumber = /第\s*([0-9一二三四五六七八九十]+)\s*章/;
const originalSource = question => String(question.document?.source ?? question.source ?? "");
const subjectRoot = entry => {
  const subject = String(entry.document?.subject ?? entry.subject_name ?? entry.subject ?? entry.category_full_path ?? entry.category_name ?? "");
  if (/线性代数|线代/.test(subject)) return 1;
  if (/概率|统计/.test(subject)) return 601;
  if (/高等数学|高数|微积分/.test(subject)) return 223;
  return null;
};

function sourceWorkbookKey(source) {
  const edition = /((?:20)?\d{2})\s*版/.exec(source)?.[1] ?? "";
  const book = workbook.exec(source)?.[1];
  const chapter = chapterNumber.exec(source)?.[1];
  return book && chapter ? `${edition}/${book}/${chapter}` : null;
}

function subjectsByWorkbookChapter(questions, byId) {
  const bookChapters = new Map();
  for (const question of questions) {
    const key = sourceWorkbookKey(originalSource(question));
    if (!key) continue;
    let rootId = subjectRoot(question);
    if (rootId == null) {
      for (const id of question.category_ids ?? []) {
        let parent = byId.get(id);
        while (parent?.parent) parent = byId.get(parent.parent.id);
        if ([223, 1, 601].includes(parent?.node.id)) {
          rootId = parent.node.id;
          break;
        }
      }
    }
    if (rootId != null) {
      const subjects = bookChapters.get(key) ?? new Set();
      subjects.add(rootId);
      bookChapters.set(key, subjects);
    }
  }
  return new Map([...bookChapters].filter(([, subjects]) => subjects.size === 1)
    .map(([key, subjects]) => [key, [...subjects][0]]));
}

export function classifyNewOfficialQuestions(snapshot, directoryMembers = new Map()) {
  const categories = structuredClone(snapshot.categories);
  const byId = categoryLookup(categories);
  const catalogQuestions = attachDirectoryMembership(snapshot.questions, directoryMembers);
  const workbookSubjects = subjectsByWorkbookChapter(catalogQuestions, byId);
  const questions = catalogQuestions.map(question => {
    if (question.category_id != null || question.category_ids?.length) return question;
    const source = originalSource(question);
    const exam = /(?:数学|数)\s*([一二三123])(?![一二三123])/.exec(source)?.[1];
    const examName = "一二三".includes(exam ?? " ") ? `数${exam}` : mathNames.get(exam);
    for (const rule of mockSources) {
      const segment = source.split(/[;；\n]/).find(part => rule.source.test(part) && (!rule.year || rule.year.test(part)));
      if (!segment || (rule.requiresExam && !examName)) continue;
      const match = rule.source.exec(segment);
      const suffix = segment.slice(match.index + match[0].length).replace(/^\s*(?:三|四|十|10)\s*套/, "");
      const set = setNumber.exec(suffix);
      const setNo = set && (chineseDigits.get(set[1] ?? set[2]) ?? Number(set[1] ?? set[2]));
      const root = byId.get(2500).node;
      const parent = examName ? ensureChild(root, examName, byId) : root;
      const series = ensureChild(parent, rule.year ? `2027 ${rule.label}` : rule.label, byId);
      const paper = setNo ? ensureChild(series, `第 ${setNo} 套`, byId) : series;
      return { ...question, category_id: paper.id, category_ids: [paper.id] };
    }
    const series = workbook.exec(source)?.[1];
    if (!series) return question;
    const rootId = subjectRoot(question) ?? subjectRoot({ subject: source }) ?? workbookSubjects.get(sourceWorkbookKey(source));
    if (rootId == null) return question;
    const book = ensureChild(byId.get(rootId).node, `${series} 题`, byId);
    const chapter = chapterNumber.exec(source)?.[1];
    const section = chapter ? ensureChild(book, `第 ${chapter} 章`, byId) : book;
    return { ...question, category_id: section.id, category_ids: [section.id] };
  });
  return { ...snapshot, categories, questions };
}

export function archiveMockRevisions(snapshot, config, activeIds = new Set()) {
  if (!config) return snapshot;
  const categories = structuredClone(snapshot.categories);
  const byId = categoryLookup(categories);
  const members = new Map();
  for (const question of snapshot.questions) {
    for (const categoryId of question.category_ids ?? []) {
      if (!Object.hasOwn(config.orders, categoryId)) continue;
      const ids = members.get(categoryId) ?? new Set();
      ids.add(Number(question.id));
      members.set(categoryId, ids);
    }
  }
  const archive = new Map();
  for (const [rawCategoryId, order] of Object.entries(config.orders)) {
    const categoryId = Number(rawCategoryId);
    const paper = byId.get(categoryId);
    const current = members.get(categoryId);
    if (!paper?.parent || !Array.isArray(order) || order.length !== 22 || !current || current.size <= 22) continue;
    const selected = new Set(order.map(Number).map(id => {
      const equivalent = Number(config.equivalents?.[id]);
      if (current.has(equivalent) && activeIds.has(equivalent) && !activeIds.has(id)) return equivalent;
      if (current.has(id)) return id;
      return current.has(equivalent) ? equivalent : null;
    }).filter(id => id != null));
    if (selected.size !== order.length) continue;
    const destination = ensureChild(paper.parent, "修订归档", byId);
    const retired = ensureChild(destination, paper.node.name, byId);
    archive.set(categoryId, { selected, archiveId: retired.id });
  }
  if (!archive.size) return snapshot;
  const questions = snapshot.questions.map(question => {
    const replace = categoryId => {
      const revision = archive.get(Number(categoryId));
      return revision && !revision.selected.has(Number(question.id)) ? revision.archiveId : categoryId;
    };
    const categoryIds = (question.category_ids ?? []).map(replace);
    return { ...question, category_id: replace(question.category_id), category_ids: [...new Set(categoryIds)] };
  });
  return { ...snapshot, categories, questions };
}

function listEntries(bundle) {
  const value = bundle?.data ?? bundle;
  if (Array.isArray(value)) return value;
  const entries = value?.lists ?? value?.official_lists ?? value?.items ?? value?.collections ?? [];
  return Array.isArray(entries) ? entries : Object.entries(entries).map(([id, entry]) => ({ id, ...entry }));
}

function listItems(entry, bundle) {
  const metadata = entry.metadata?.data ?? entry.metadata ?? entry.list?.data ?? entry.list ?? entry;
  const items = entry.items ?? entry.members ?? entry.question_ids ?? entry.questionIds ??
    metadata.question_ids ?? metadata.questionIds ?? bundle?.items_by_list?.[metadata.id] ?? bundle?.itemsByList?.[metadata.id] ??
    bundle?.data?.items_by_list?.[metadata.id];
  return arrayFrom(items);
}

function bundleDirectory(bundle, id) {
  const parent = bundle?.data ?? bundle;
  const entry = listEntries(bundle).find(item => String(item.metadata?.data?.id ?? item.metadata?.id ?? item.list?.id ?? item.id) === id);
  return parent?.directories?.[id] ?? (id === "mock" ? parent?.mock_directory : parent?.complete_directory) ??
    entry?.directory ?? entry?.tree ?? null;
}

export async function readOfflineOfficialSnapshot(snapshotDir, previousCategories) {
  const [questionBundle, listBundle, concepts] = await Promise.all([
    readJson(snapshotDir, "questions.json"),
    readJson(snapshotDir, "official-lists-bundle.json"),
    readJson(snapshotDir, "concepts-bundle.json"),
  ]);
  const questions = Array.isArray(questionBundle) ? questionBundle :
    (questionBundle.questions ?? questionBundle.data?.questions ?? arrayFrom(questionBundle));
  if (!Array.isArray(questions) || !questions.length) throw new Error("离线快照没有题目");
  const complete = bundleDirectory(listBundle, "complete");
  const mock = bundleDirectory(listBundle, "mock");
  const directory = rebuildOfficialDirectories(complete, mock);
  const mockEntry = listEntries(listBundle).find(item => (item.metadata?.id ?? item.list?.id ?? item.id) === "mock");
  if (mockEntry) {
    for (const id of listItems(mockEntry, listBundle).filter(item => item?.available !== false).map(idFrom)) {
      const numeric = numericId(id);
      if (numeric != null) directory.activeMockIds.add(numeric);
    }
  }
  const categories = questionBundle.categories ?? listBundle.categories ??
    ((complete || mock) ? directory.categories : previousCategories);
  return { questions, categories, concepts, listBundle, directory };
}

function normalizeList(entry, bundle, knownIds) {
  const metadata = entry.metadata?.data ?? entry.metadata ?? entry.list?.data ?? entry.list ?? entry;
  const id = String(metadata.id ?? entry.id ?? "");
  const title = String(metadata.name ?? metadata.title ?? "");
  if (!id || !title || metadata.is_official === false || (metadata.status && metadata.status !== "published")) return null;
  const items = listItems(entry, bundle);
  const ordered = [...items].sort((a, b) => Number(a?.position ?? 0) - Number(b?.position ?? 0));
  const questionIds = [...new Set(ordered.filter(item => item?.available !== false).map(item => numericId(idFrom(item))))]
    .filter(id => id != null && knownIds.has(id));
  return { id, title, description: String(metadata.description ?? ""),
    definitionKind: metadata.definition_kind ?? metadata.definitionKind ?? (items.length ? "explicit" : "filtered"),
    filters: metadata.filters ?? metadata.rules ?? metadata.filter_rules ?? metadata.definition ?? null,
    questionIds, itemCount: Number(metadata.item_count ?? metadata.itemCount ?? items.length), revision: metadata.revision ?? null };
}

export function buildOfficialLists(bundle, knownIds) {
  const lists = new Map();
  for (const entry of listEntries(bundle)) {
    const list = normalizeList(entry, bundle, knownIds);
    if (list) lists.set(list.id, list);
  }
  return { version: 1, lists: [...lists.values()] };
}

function normalizeConcepts(bundle) {
  const root = bundle?.data ?? bundle;
  const groups = root?.subjects ?? root?.roots ?? root?.chapters ?? [];
  const records = new Map();
  function visit(items, inherited = {}) {
    for (const item of items) {
      const context = { subject: item.subject ?? item.subject_name ?? inherited.subject,
        chapter: item.chapter ?? item.chapter_name ?? inherited.chapter, exams: item.exams ?? item.exam_types ?? inherited.exams,
        notes: item.outline_note ?? item.notes ?? inherited.notes };
      const children = item.chapters ?? item.concepts ?? item.skills ?? item.skill_points ?? item.children;
      if (Array.isArray(children) && children.length) {
        const key = context.subject ? "chapter" : "subject";
        visit(children, { ...context, [key]: context[key] ?? nameOf(item) });
      }
      if (!item.id && !item.concept_id && !item.skill_id) continue;
      if (children?.length && !item.concept_id && !item.skill_id) continue;
      const id = String(item.concept_id ?? item.skill_id ?? item.id);
      const name = nameOf(item);
      if (!name) continue;
      records.set(id, { id, name, subject: String(context.subject ?? ""), chapter: String(context.chapter ?? ""),
        exams: [...new Set((Array.isArray(context.exams) ? context.exams : [context.exams])
          .map(value => mathNames.get(String(value))).filter(Boolean))],
        notes: context.notes ?? "", aliases: Array.isArray(item.aliases) ? item.aliases : [] });
    }
  }
  visit(Array.isArray(root) ? root : (root?.concepts ?? root?.skills ?? root?.skill_points ?? groups));
  return records;
}

export function buildKnowledgeConcepts(bundle, allQuestions, examIndex = null) {
  const root = bundle?.data ?? bundle;
  const concepts = normalizeConcepts(bundle);
  const known = new Set(allQuestions.map(question => Number(question.id)));
  const related = new Map();
  function associate(question, ids) {
    const qid = numericId(question);
    if (!known.has(qid) || !Array.isArray(ids)) return;
    const set = related.get(qid) ?? new Set();
    for (const value of ids) {
      const id = conceptIdFrom(value);
      if (concepts.has(id)) set.add(id);
    }
    if (set.size) related.set(qid, set);
  }
  for (const question of allQuestions) {
    associate(question.id, question.concept_ids ?? question.skill_ids ?? question.document?.concept_ids ?? question.document?.skill_ids);
  }
  for (const [id, values] of Object.entries(root?.questionConcepts ?? root?.question_concepts ?? root?.by_question ?? {})) {
    associate(id, values?.concept_ids ?? values);
  }
  for (const [id, questionIds] of Object.entries(root?.conceptQuestions ?? root?.concept_questions ?? root?.by_concept ?? {})) {
    for (const questionId of arrayFrom(questionIds)) associate(idFrom(questionId), [id]);
  }
  const examQuestions = new Map();
  function addExam(questionId, exam, year, number, ids, verified) {
    const qid = numericId(questionId);
    const paper = mathNames.get(String(exam));
    const y = Number(year);
    const no = Number(number);
    if (!known.has(qid) || !paper || !Number.isInteger(y) || !Number.isInteger(no)) return;
    associate(qid, ids);
    const key = `${paper}/${y}/${no}`;
    if (!verified && examQuestions.has(key)) return;
    const conceptsForPaper = Array.isArray(ids) ? [...new Set(ids.map(conceptIdFrom).filter(id => concepts.has(id)))] : null;
    examQuestions.set(key, { questionId: qid, exam: paper, year: y, number: no,
      verified: Boolean(verified), conceptIds: conceptsForPaper });
  }
  for (const paper of examIndex?.papers ?? []) {
    if (paper.variant) continue;
    for (const [number, questionId, verified] of paper.items) addExam(questionId, paper.exam, paper.year, number, null, verified);
  }
  const trusted = root?.examQuestions ?? root?.exam_questions ?? root?.exam_concepts ?? root?.exam_truth ?? [];
  for (const record of Array.isArray(trusted) ? trusted : Object.values(trusted)) {
    if (Array.isArray(record.items ?? record.questions)) {
      for (const item of record.items ?? record.questions) {
        addExam(idFrom(item), record.exam, record.year, item.number ?? item.question_number ?? item.no,
          item.conceptIds ?? item.concept_ids ?? item.skill_ids, item.verified ?? true);
      }
    } else {
      addExam(idFrom(record), record.exam ?? record.exam_type, record.year, record.number ?? record.question_number ?? record.no,
        record.conceptIds ?? record.concept_ids ?? record.skill_ids, record.verified ?? true);
    }
  }
  const reverse = new Map();
  for (const [id, ids] of related) {
    for (const conceptId of ids) {
      const item = reverse.get(conceptId) ?? [];
      item.push(id);
      reverse.set(conceptId, item);
    }
  }
  return {
    version: 1,
    source: root?.source ?? (concepts.size ? "official" : "unavailable"),
    concepts: [...concepts.values()],
    questionConcepts: Object.fromEntries([...related].map(([id, ids]) => [id, [...ids]])),
    conceptQuestions: Object.fromEntries(reverse),
    examQuestions: [...examQuestions.values()].sort((a, b) => b.year - a.year || a.exam.localeCompare(b.exam) || a.number - b.number)
      .map(item => ({ ...item, conceptIds: item.conceptIds ?? [...(related.get(item.questionId) ?? [])] })),
  };
}

function localConceptBundle(annotations, idIndex) {
  const subjects = new Set(roots.slice(0, 3).map(([, name]) => name));
  const rank = counts => [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))[0]?.[0];
  const topics = new Map();
  for (const [questionId, annotation] of Object.entries(annotations?.annotations ?? {})) {
    if (!Object.hasOwn(idIndex, questionId)) continue;
    const subject = subjects.has(annotation.chapter) ? annotation.chapter : idIndex[questionId];
    const chapter = String(annotation.section ?? "").split(/\s*\/\s*|、/)[0].trim();
    for (const topic of annotation.kps ?? []) {
      if (typeof topic !== "string" || !topic.trim()) continue;
      const entry = topics.get(topic) ?? { subjectCounts: new Map(), chaptersBySubject: new Map(), questionIds: [] };
      entry.questionIds.push(Number(questionId));
      topics.set(topic, entry);
      if (!subjects.has(subject)) continue;
      entry.subjectCounts.set(subject, (entry.subjectCounts.get(subject) ?? 0) + 1);
      if (chapter) {
        const chapters = entry.chaptersBySubject.get(subject) ?? new Map();
        chapters.set(chapter, (chapters.get(chapter) ?? 0) + 1);
        entry.chaptersBySubject.set(subject, chapters);
      }
    }
  }
  const concepts = [];
  const conceptQuestions = {};
  for (const [name, entry] of topics) {
    const subject = rank(entry.subjectCounts);
    if (!subject) continue;
    const id = `local:${createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
    const chapter = rank(entry.chaptersBySubject.get(subject) ?? new Map()) ?? "未分章";
    concepts.push({ id, name, subject, chapter, exams: [], notes: "" });
    conceptQuestions[id] = entry.questionIds;
  }
  return { source: "local_annotations", concepts, conceptQuestions };
}

export async function writeOfficialEnrichment(dataDir, { listBundle, conceptBundle, collections = [], sourceQuestions = [], examIndex = null } = {}) {
  const [manifest, idIndex, categories, categoryQuestions, previousLists, previousConcepts, annotations] = await Promise.all([
    readJson(dataDir, "manifest.json"),
    readJson(dataDir, "id_index.json"),
    readJson(dataDir, "categories.json"),
    readJson(dataDir, "category_questions.json"),
    readOptionalJson(dataDir, "official_lists.json"),
    readOptionalJson(dataDir, "knowledge_concepts.json"),
    readOptionalJson(dataDir, "annotations.json"),
  ]);
  const existingList = (manifest.collections ?? []).flatMap(collection => {
    const category = [...categoryLookup(categories).values()].find(({ node }) => node.collection_id === collection.id)?.node;
    if (!category) return [];
    return [{ ...collection, item_count: collection.question_count, definition_kind: "explicit",
      questionIds: categoryQuestions[String(category.id)] ?? [] }];
  });
  const known = new Set(Object.keys(idIndex).map(Number));
  const sourceById = new Map(sourceQuestions.map(question => [Number(question.id), question]));
  const questionData = [...known].map(id => sourceById.get(id) ?? { id });
  const officialLists = buildOfficialLists(listBundle ?? {
    lists: [...existingList, ...(previousLists?.lists ?? []), ...collections],
  }, known);
  const cachedOfficial = previousConcepts?.source === "official" ? previousConcepts : null;
  const knowledgeBundle = conceptBundle ?? cachedOfficial ?? (annotations ? localConceptBundle(annotations, idIndex) : null);
  const concepts = buildKnowledgeConcepts(knowledgeBundle, questionData,
    examIndex ?? await readOptionalJson(dataDir, "exam_index.json"));
  await Promise.all([
    fs.writeFile(path.join(dataDir, "official_lists.json"), `${JSON.stringify(officialLists)}\n`),
    fs.writeFile(path.join(dataDir, "knowledge_concepts.json"), `${JSON.stringify(concepts)}\n`),
  ]);
  return { lists: officialLists.lists.length, concepts: concepts.concepts.length,
    conceptSource: concepts.source, examQuestions: concepts.examQuestions.length };
}
