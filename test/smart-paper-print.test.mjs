import assert from 'node:assert/strict';
import test from 'node:test';
import '../web/smart-paper-print.js';

const { selectPaper, questionKind, examRowsFromIndex, printOptionsMarkup, readPrintOptions } = globalThis.DaguanSmartPaper;
const question = (id, type, subject, chapter = '甲章', exams) => ({
  id, type, category_path: [subject, chapter].filter(Boolean).join(' / '), exams
});
const choose = (questions, filters, sources = {}) => selectPaper({
  questions, random: () => 0.96, ...sources,
  filters: {
    exam: '数三', typeCounts: { choice: 1, fill: 1, essay: 0 },
    subjectCounts: { calculus: 1, algebra: 1, probability: 0 }, ...filters
  }
});

test('组卷在交错的题型与学科配额间重新分配，并最少使用补齐题', () => {
  const questions = [
    question(1, 'single_choice', '高等数学'),
    question(2, 'single_choice', '线性代数'),
    question(3, 'fill', '高等数学'),
    question(4, 'fill', '线性代数')
  ];
  const lists = [{ id: 'selected', questionIds: [1, 2, 3] }];
  const exact = choose(questions, { listIds: ['selected'], fallback: true }, { lists });
  assert.deepEqual(exact.selected.map(item => item.id), ['2', '3']);
  assert.equal(exact.size, 2);
  assert.equal(exact.fallbackCount, 0);
  assert.deepEqual(exact.typeGaps, []);
  assert.deepEqual(exact.subjectGaps, []);
});

test('组合筛选使用交集，补齐仍排除拉黑、重复题号和其他考种', () => {
  const questions = [
    question(11, 'single_choice', '高等数学', '极限', ['数三']),
    question(11, 'single_choice', '高等数学', '极限', ['数三']),
    question(12, 'single_choice', '高等数学', '极限', ['数三']),
    question(13, 'fill', '线性代数', '矩阵', ['数三']),
    question(14, 'fill', '线性代数', '矩阵', ['数二']),
    question(15, 'fill', '线性代数', '矩阵', ['数三'])
  ];
  const lists = [{ id: 'first', questionIds: [11, 12, 14, 15] }, { id: 'second', questionIds: [12] }];
  const knowledge = {
    conceptQuestions: { limits: [11, 12, 13, 14, 15] },
    questionConcepts: { 11: ['limits'] },
    concepts: [{ id: 'limits', subject: '高等数学', chapter: '极限', exams: ['数三'] }]
  };
  const notes = { noteTags: { 11: ['tag'], 14: ['tag'], 15: ['tag'] } };
  const progress = { 11: { mastery: 'learning' }, 12: { mastery: 'needs_practice' }, 14: { mastery: 'needs_practice' }, 15: { mastery: 'learning', blocked: true } };
  const filters = { listIds: ['first', 'second'], conceptIds: ['limits'], tagIds: ['tag'], mastery: ['needs_practice'] };
  const small = choose(questions, filters, { lists, knowledge, notes, progress });
  assert.deepEqual(small.selected.map(item => item.id), ['11']);
  assert.deepEqual(small.typeGaps, [['fill', 1]]);
  assert.deepEqual(small.subjectGaps, [['algebra', 1]]);
  const filled = choose(questions, { ...filters, fallback: true }, { lists, knowledge, notes, progress });
  assert.deepEqual(filled.selected.map(item => [item.id, item.fallback]), [['11', false], ['13', true]]);
});

test('部分学科配额可留空，大题卷优先用不同章节，数二排除概率统计', () => {
  const questions = [
    question(1, 'essay', '高等数学', '极限'),
    question(2, 'essay', '高等数学', '极限'),
    question(3, 'essay', '高等数学', '积分'),
    question(4, 'essay', '高等数学', '微分'),
    question(5, 'essay', '线性代数', '矩阵'),
    question(6, 'essay', '概率统计', '随机变量')
  ];
  const paper = choose(questions, { exam: '数二', typeCounts: { choice: 0, fill: 0, essay: 4 }, subjectCounts: { calculus: 3 }, spread: true });
  assert.equal(paper.size, 4);
  assert.equal(new Set(paper.selected.map(item => item.chapter)).size, 4);
  assert.ok(paper.selected.every(item => item.subject !== 'probability'));
  assert.throws(() => choose(questions, { subjectCounts: { calculus: 1, algebra: 0, probability: 0 } }), /学科配额/);
});

test('题型优先使用题库标注，兼容早期真题和文本填空', () => {
  const rows = examRowsFromIndex({ papers: [
    { exam: '数二', year: 2003, items: [[4, 1, 1], [9, 2, 1]] },
    { exam: '数三', year: 2026, items: [[13, 3, 1], [19, 4, 1], [13, 5, 0]] }
  ] });
  assert.equal(questionKind({ official_type: 'fill', type: 'subjective' }), 'fill');
  assert.equal(questionKind({ type: 'subjective', pdf_origin: { original_type: 'essay' }, stem: '____' }), 'essay');
  assert.equal(questionKind({ type: 'subjective', pdf_origin: { original_type: 'fill' } }), 'fill');
  assert.equal(questionKind({}, rows.get('1')), 'fill');
  assert.equal(questionKind({}, rows.get('2')), 'choice');
  assert.equal(questionKind({}, rows.get('3')), 'fill');
  assert.equal(questionKind({}, rows.get('4')), 'essay');
  assert.equal(questionKind({}, rows.get('5')), 'essay');
  assert.equal(questionKind({ type: 'subjective', stem: '结果为 $\\underline{\\hspace{3em}}$。' }), 'fill');
  assert.equal(questionKind({ type: 'subjective', stem: '求极限。' }), 'essay');
});

test('打印版式只接受已知模式并规范化留白毫米数', () => {
  const values = (mode, height) => ({ querySelector(selector) {
    return { value: selector === '[data-paper-print-mode]' ? mode : height };
  } });
  assert.deepEqual(readPrintOptions(values('blank', '67.4')), { mode: 'blank', blankHeight: 67 });
  assert.deepEqual(readPrintOptions(values('answers', '201')), { mode: 'answers', blankHeight: 150 });
  assert.deepEqual(readPrintOptions(values('invalid', '')), { mode: 'compact', blankHeight: 54 });
  assert.match(printOptionsMarkup({ mode: 'blank', blankHeight: 75 }), /value="blank" selected/);
  assert.match(printOptionsMarkup({ mode: 'blank', blankHeight: 75 }), /value="75"/);
});
