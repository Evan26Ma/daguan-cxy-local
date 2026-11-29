(function (global) {
    'use strict';

    const TYPES = { choice: '选择题', fill: '填空题', essay: '解答题' };
    const SUBJECTS = { calculus: '高等数学', algebra: '线性代数', probability: '概率统计' };
    const EXAMS = ['数一', '数二', '数三'];
    const MASTERY = { not_started: '未开始', not_known: '不会', needs_practice: '不熟练', mastered: '已掌握' };
    const PRINT_MODES = { compact: '仅题目（紧凑排版）', blank: '仅题目 · 留白作答', answers: '附答案与解析' };
    const DEFAULT_BLANK_HEIGHT = 54;
    const TYPE_KEYS = Object.keys(TYPES);
    const SUBJECT_KEYS = Object.keys(SUBJECTS);
    const ALL_SUBJECT_KEYS = [...SUBJECT_KEYS, 'unknown'];
    const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    const list = value => Array.isArray(value) ? value : [];
    const asKey = value => String(value);
    const blankSize = value => {
        const height = value == null || value === '' ? NaN : Number(value);
        return Number.isFinite(height) ? Math.min(150, Math.max(25, Math.round(height))) : DEFAULT_BLANK_HEIGHT;
    };

    function examRowsFromIndex(index) {
        const rows = new Map();
        for (const paper of list(index?.papers)) {
            for (const [number, id, verified] of list(paper.items)) {
                const key = asKey(id);
                if (!rows.has(key)) rows.set(key, []);
                rows.get(key).push({ exam: paper.exam, year: paper.year, number, verified: !!verified });
            }
        }
        return rows;
    }

    function kindFromType(type) {
        if (['choice', 'single_choice', 'multiple_choice'].includes(type)) return 'choice';
        if (['fill', 'fill_in', 'fill_blank', 'fill_in_blank'].includes(type)) return 'fill';
        if (['essay', 'solution'].includes(type)) return 'essay';
        return '';
    }

    function questionKind(question, examRows = []) {
        const native = kindFromType(question.official_type) || kindFromType(question.pdf_origin?.original_type) || kindFromType(question.type);
        if (native) return native;
        if (question.options?.length) return 'choice';
        const exam = examRows.find(row => row.verified && Number.isInteger(row.number) && row.number > 0 && Number.isInteger(row.year));
        if (exam) {
            if (exam.year < 2007) return exam.number <= 6 ? 'fill' : exam.number <= 14 ? 'choice' : 'essay';
            const choices = exam.year === 2007 || exam.year >= 2021 ? 10 : 8;
            return exam.number <= choices ? 'choice' : exam.number <= choices + 6 ? 'fill' : 'essay';
        }
        const stem = String(question.stem || question.question || '');
        const source = String(question.source || '');
        if (/填空\s*(?:题|第?\s*\d)/.test(source) || /(?:[_＿]{2,}|\\_{2,}|\\underline\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)?\})\s*(?:\$+|\\\))?\s*[。.]?\s*$/.test(stem)) return 'fill';
        return 'essay';
    }

    function subjectKey(subject) {
        const known = SUBJECT_KEYS.find(key => key === subject || SUBJECTS[key] === subject);
        if (known) return known;
        const text = String(subject ?? '');
        if (/^(?:第[一二三四五六七八九十\d]+章\s*)?(?:高数|高等数学)(?:[上下部篇·册\s]|$)/.test(text)) return 'calculus';
        if (/^(?:第[一二三四五六七八九十\d]+章\s*)?(?:线代|线性代数)(?:[上下部篇·册\s]|$)/.test(text)) return 'algebra';
        if (/^(?:第[一二三四五六七八九十\d]+章\s*)?(?:概率统计|概率论|概率与统计)(?:[上下部篇与·册\s]|$)/.test(text)) return 'probability';
        return '';
    }

    function topicOf(question, concepts) {
        const tagged = concepts.find(concept => subjectKey(concept.subject));
        const paths = String(question.category_path || '').split('、').map(path => path.split('/').map(value => value.trim()));
        const explicit = subjectKey(question.subject);
        let named = '';
        let chapter = '';
        for (const path of paths) {
            const index = path.findIndex(part => subjectKey(part));
            if (index < 0) continue;
            named = subjectKey(path[index]);
            chapter = index === 0 ? path[1] : path[index];
            if (!explicit || explicit === named) break;
        }
        const subject = explicit || named || subjectKey(tagged?.subject);
        if (subject) return { subject, chapter: question.chapter || tagged?.chapter || chapter || '' };
        const text = String(question.pdf_ocr_text || question.stem || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '');
        if (/概率|随机|分布函数|概率密度|方差|协方差|置信|独立同分布|服从/.test(text)) return { subject: 'probability', chapter: '' };
        if (/矩阵|行列式|特征值|二次型|线性相关|线性无关|线性表示|正交|相似|齐次线性方程组|\\begin\{[pbvV]?matrix\}/.test(text)) return { subject: 'algebra', chapter: '' };
        if (/函数|积分|微分|级数|极限|连续|收敛|曲线|导数/.test(text)) return { subject: 'calculus', chapter: '' };
        return { subject: 'unknown', chapter: '' };
    }

    function examScopes(question, rows, concepts) {
        const formal = new Set(rows.map(row => row.exam).filter(exam => EXAMS.includes(exam)));
        if (formal.size) return formal;
        const explicit = new Set([...list(question.exams), ...list(question.exam_types)].filter(exam => EXAMS.includes(exam)));
        const source = `${question.category_path || ''}、${question.source || ''}`;
        for (const match of source.matchAll(/(?:数学|数)\s*([一二三]+|[123](?!\d))/g)) {
            for (const label of match[1]) explicit.add(EXAMS['123一二三'.indexOf(label) % 3]);
        }
        if (explicit.size) return explicit;
        const restrictions = concepts.map(concept => list(concept.exams).filter(exam => EXAMS.includes(exam))).filter(exams => exams.length);
        if (restrictions.length) return new Set(EXAMS.filter(exam => restrictions.every(exams => exams.includes(exam))));
        return new Set(EXAMS);
    }

    function shuffle(values, random) {
        for (let index = values.length - 1; index > 0; index--) {
            const next = Math.floor(random() * (index + 1));
            [values[index], values[next]] = [values[next], values[index]];
        }
        return values;
    }

    function quotaNumber(value) {
        return Number.isInteger(value) && value >= 0 && value <= 50;
    }

    // The graph has at most ten nodes. Reverse edges allow a later quota to move
    // an earlier assignment, including replacing a fallback with a filtered item.
    function allocate(groups, requestedTypes, fixedSubjects, total) {
        const edges = new Map();
        const graph = node => {
            if (!edges.has(node)) edges.set(node, []);
            return edges.get(node);
        };
        const connect = (from, to, capacity, cost) => {
            const edge = { from, to, capacity, cost, flow: 0 };
            const reverse = { from: to, to: from, cost: -cost, capacity: 0, flow: 0, reverse: edge };
            edge.reverse = reverse;
            graph(from).push(edge);
            graph(to).push(reverse);
            return edge;
        };
        const typeEdges = Object.fromEntries(TYPE_KEYS.map(type => [type, connect('source', type, requestedTypes[type], 0)]));
        const subjectEdges = {};
        for (const subject of ALL_SUBJECT_KEYS) {
            if (fixedSubjects[subject] != null) subjectEdges[subject] = connect(subject, 'sink', fixedSubjects[subject], 0);
            else if (subject !== 'unknown' || !Object.keys(fixedSubjects).length) connect(subject, 'free', total, 0);
        }
        connect('free', 'sink', total - Object.values(fixedSubjects).reduce((sum, quota) => sum + quota, 0), 0);
        for (const group of groups) group.edge = connect(group.type, group.subject, group.items.length, group.fallback ? 1 : 0);

        let size = 0;
        while (size < total) {
            const cost = new Map([['source', 0]]);
            const previous = new Map();
            for (let pass = 1; pass < edges.size; pass++) {
                let moved = false;
                for (const [from, outgoing] of edges) {
                    if (!cost.has(from) || from === 'sink') continue;
                    for (const edge of outgoing) {
                        if (edge.capacity <= edge.flow || edge.to === 'source') continue;
                        const next = cost.get(from) + edge.cost;
                        if (next >= (cost.get(edge.to) ?? Infinity)) continue;
                        moved = true;
                        cost.set(edge.to, next);
                        previous.set(edge.to, edge);
                    }
                }
                if (!moved) break;
            }
            if (!previous.has('sink')) break;
            const path = [];
            let next = 'sink';
            while (next !== 'source') {
                const edge = previous.get(next);
                path.push(edge);
                next = edge.from;
            }
            const amount = Math.min(total - size, ...path.map(edge => edge.capacity - edge.flow));
            for (const edge of path) {
                edge.flow += amount;
                edge.reverse.flow -= amount;
            }
            size += amount;
        }
        return {
            size,
            typeGaps: TYPE_KEYS.map(type => [type, typeEdges[type].capacity - typeEdges[type].flow]).filter(([, count]) => count > 0),
            subjectGaps: Object.entries(subjectEdges).map(([subject, edge]) => [subject, edge.capacity - edge.flow]).filter(([, count]) => count > 0)
        };
    }

    function selectPaper({ questions, lists, knowledge, notes, progress, filters, random = Math.random }) {
        const { exam, typeCounts, subjectCounts = {}, listIds, conceptIds, tagIds, mastery, fallback, spread } = filters;
        const fixedSubjects = Object.fromEntries(SUBJECT_KEYS.filter(subject => subjectCounts[subject] != null).map(subject => [subject, subjectCounts[subject]]));
        const total = TYPE_KEYS.reduce((sum, type) => sum + typeCounts[type], 0);
        if (!EXAMS.includes(exam) || !TYPE_KEYS.every(type => quotaNumber(typeCounts[type])) || total < 1 || total > 50) {
            throw new Error('选择一个考种，并将题型题数合计设为 1–50。');
        }
        const fixedTotal = Object.values(fixedSubjects).reduce((sum, quota) => sum + quota, 0);
        if (!Object.values(fixedSubjects).every(quotaNumber) || fixedTotal > total ||
            (Object.keys(fixedSubjects).length === SUBJECT_KEYS.length && fixedTotal !== total)) {
            throw new Error('学科配额需要与总题数相符，留空的学科可承接剩余题量。');
        }

        const byList = new Set(list(listIds).map(asKey));
        const byConcept = new Set(list(conceptIds).map(asKey));
        const byTag = new Set(list(tagIds).map(asKey));
        const byMastery = new Set(list(mastery));
        const listed = new Set(list(lists).filter(item => byList.has(asKey(item.id))).flatMap(item => list(item.questionIds).map(asKey)));
        const linked = new Set([...byConcept].flatMap(id => list(knowledge?.conceptQuestions?.[id]).map(asKey)));
        const conceptsById = new Map(list(knowledge?.concepts).map(concept => [asKey(concept.id), concept]));
        const examRows = new Map();
        for (const row of list(knowledge?.examQuestions)) {
            const id = asKey(row.questionId);
            if (!examRows.has(id)) examRows.set(id, []);
            examRows.get(id).push(row);
        }
        const tagged = notes?.noteTags || {};
        const progressById = progress?.progress || progress || {};
        const groupsByKey = new Map();
        const seen = new Set();
        for (const question of list(questions)) {
            const id = asKey(question?.id);
            if (question?.id == null || seen.has(id)) continue;
            seen.add(id);
            if (progressById[id]?.blocked === true || question.blocked === true) continue;
            const ids = list(knowledge?.questionConcepts?.[id]).map(asKey);
            const concepts = ids.map(conceptId => conceptsById.get(conceptId)).filter(Boolean);
            const { subject, chapter } = topicOf(question, concepts);
            const rows = examRows.get(id) || [];
            if (exam === '数二' && subject === 'probability') continue;
            if (!examScopes(question, rows, concepts).has(exam)) continue;
            const type = questionKind(question, rows);
            if (!typeCounts[type] || fixedSubjects[subject] === 0) continue;
            const level = progressById[id]?.mastery || 'not_started';
            const normalized = level === 'learning' ? 'needs_practice' : level === 'forgot' ? 'not_known' : level;
            const filtered = (!byList.size || listed.has(id)) &&
                (!byConcept.size || linked.has(id) || ids.some(conceptId => byConcept.has(conceptId))) &&
                (!byTag.size || list(tagged[id]).some(tag => byTag.has(asKey(tag)))) &&
                (!byMastery.size || byMastery.has(normalized));
            if (!filtered && !fallback) continue;
            const groupKey = `${type}:${subject}:${filtered}`;
            if (!groupsByKey.has(groupKey)) groupsByKey.set(groupKey, { type, subject, fallback: !filtered, items: [] });
            groupsByKey.get(groupKey).items.push({ id, type, subject, chapter, question, fallback: !filtered });
        }
        const groups = shuffle([...groupsByKey.values()], random);
        const allocation = allocate(groups, typeCounts, fixedSubjects, total);
        const chapters = new Set();
        const selected = [];
        for (const group of groups.filter(value => value.edge.flow > 0).sort((left, right) => Number(left.fallback) - Number(right.fallback))) {
            shuffle(group.items, random);
            for (let index = 0; index < group.edge.flow; index++) {
                const fresh = spread ? group.items.findIndex(item => item.chapter && !chapters.has(`${item.subject}:${item.chapter}`)) : -1;
                const item = group.items.splice(Math.max(0, fresh), 1)[0];
                if (item.chapter) chapters.add(`${item.subject}:${item.chapter}`);
                selected.push(item);
            }
        }
        selected.sort((left, right) => TYPE_KEYS.indexOf(left.type) - TYPE_KEYS.indexOf(right.type) ||
            ALL_SUBJECT_KEYS.indexOf(left.subject) - ALL_SUBJECT_KEYS.indexOf(right.subject));
        return { ...allocation, total, selected, fallbackCount: selected.filter(item => item.fallback).length };
    }

    function printOptionsMarkup({ mode = 'compact', blankHeight = DEFAULT_BLANK_HEIGHT } = {}) {
        const height = blankSize(blankHeight);
        return `<div class="paper-print-options">
            <label>打印版式<select data-paper-print-mode>${Object.entries(PRINT_MODES).map(([value, label]) =>
                `<option value="${value}"${value === mode ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
            <label data-paper-blank>作答留白（毫米）<input data-paper-blank-height type="number" min="25" max="150" value="${height}" inputmode="numeric"></label>
        </div>`;
    }

    function readPrintOptions(root) {
        const value = root?.querySelector('[data-paper-print-mode]')?.value;
        return {
            mode: Object.hasOwn(PRINT_MODES, value) ? value : 'compact',
            blankHeight: blankSize(root?.querySelector('[data-paper-blank-height]')?.value)
        };
    }

    function filterMarkup(kind, title) {
        return `<details class="paper-filter" data-paper-filter="${kind}"><summary>${title}<span data-paper-filter-count></span></summary>
            <label class="paper-filter-search"><span class="sr-only">搜索${title}</span><input type="search" placeholder="搜索${title}" data-paper-filter-search></label>
            <div class="paper-filter-values"><p>正在读取…</p></div></details>`;
    }

    function presetCounts(exam, preset) {
        if (preset === 'essay') return {
            typeCounts: [0, 0, 6], subjectCounts: exam === '数二' ? [5, 1, 0] : [4, 1, 1]
        };
        return { typeCounts: [10, 6, 6], subjectCounts: exam === '数二' ? [18, 4, 0] : [14, 4, 4] };
    }

    function formMarkup() {
        const counts = (fields, group) => Object.entries(fields).map(([key, label]) => `<label>${label}
            <input type="number" step="1" min="0" max="50" inputmode="numeric"${group === 'type' ? ' required' : ' placeholder="不限"'}
                data-paper-${group}="${key}" /></label>`).join('');
        return `<form class="paper-builder-form">
            <div class="paper-builder-heading">
                <label>考种<select data-paper-exam>${EXAMS.map(exam => `<option>${exam}</option>`).join('')}</select></label>
                <label>试卷标题<input type="text" placeholder="按考种自动命名" maxlength="100" data-paper-title></label>
            </div>
            <div class="paper-builder-presets" aria-label="组卷预设">
                <button class="btn btn-secondary" type="button" data-paper-preset="standard">22 题标准卷</button>
                <button class="btn btn-secondary" type="button" data-paper-preset="essay">6 道大题卷</button>
            </div>
            <div class="paper-builder-quotas">
                <fieldset><legend>题型题数</legend><div class="paper-numbers">${counts(TYPES, 'type')}</div></fieldset>
                <fieldset><legend>学科配额</legend><div class="paper-numbers">${counts(SUBJECTS, 'subject')}</div><small>留空表示该学科题数不限。</small></fieldset>
            </div>
            <div class="paper-builder-filters">${filterMarkup('list', '题单')}${filterMarkup('concept', '考纲技能点')}${filterMarkup('tag', '笔记标签')}</div>
            <fieldset class="paper-check-row"><legend>掌握状态</legend>${Object.entries(MASTERY).map(([id, name]) =>
                `<label><input type="checkbox" value="${id}" data-paper-value="mastery">${name}</label>`).join('')}</fieldset>
            <div class="paper-check-row">
                <label><input type="checkbox" data-paper-fallback>从总题库同考种补齐</label>
                <label><input type="checkbox" data-paper-spread>优先覆盖不同章节</label>
            </div>
            <button type="submit" class="btn btn-primary" data-paper-generate>生成试卷</button>
        </form><div class="paper-builder-status" role="status" aria-live="polite"></div><div class="paper-builder-result"></div>`;
    }

    function buildFilters(form) {
        const chosen = kind => [...form.querySelectorAll(`[data-paper-value=${kind}]:checked`)].map(input => input.value);
        const quotas = (keys, kind) => Object.fromEntries(keys.map(key => {
            const input = form.querySelector(`[data-paper-${kind}=${key}]`);
            return [key, input.value === '' && kind === 'subject' ? null : input.valueAsNumber];
        }));
        return {
            exam: form.querySelector('[data-paper-exam]').value,
            typeCounts: quotas(TYPE_KEYS, 'type'), subjectCounts: quotas(SUBJECT_KEYS, 'subject'),
            listIds: chosen('list'), conceptIds: chosen('concept'), tagIds: chosen('tag'), mastery: chosen('mastery'),
            fallback: form.querySelector('[data-paper-fallback]').checked,
            spread: form.querySelector('[data-paper-spread]').checked
        };
    }

    function renderFilter(section, kind, items, error) {
        const element = section.querySelector(`[data-paper-filter=${kind}]`);
        const values = element.querySelector('.paper-filter-values');
        const count = element.querySelector('[data-paper-filter-count]');
        count.textContent = items.length ? '未限定' : '0 项';
        element.querySelector('input[type=search]').disabled = !items.length;
        values.innerHTML = items.length ? items.map(({ id, name }) => `<label><input type="checkbox" value="${esc(id)}" data-paper-value="${kind}"><span>${esc(name)}</span></label>`).join('')
            : `<p>${error ? '暂时无法读取，请重新打开组卷。' : '当前题库无可选项。'}</p>`;
        element.oninput = event => {
            if (event.target.matches('input[type=search]')) {
                const query = event.target.value.trim().toLowerCase();
                for (const row of values.querySelectorAll('label')) row.hidden = !row.textContent.toLowerCase().includes(query);
            } else {
                const marked = values.querySelectorAll('input:checked').length;
                count.textContent = marked ? `已选 ${marked} 项` : '未限定';
            }
        };
    }

    function create({ document, mount, loadQuestions, loadLists, loadConcepts, loadTags, getProgress, preview, startExam, startTraining, print, renderMarkdown }) {
        let renderSequence = 0;

        async function render(root = typeof mount === 'function' ? mount() : mount) {
            if (!root) return;
            const version = ++renderSequence;
            const section = document.createElement('section');
            section.className = 'paper-builder';
            section.setAttribute('aria-label', '考纲配额组卷');
            section.innerHTML = formMarkup();
            root.replaceChildren(section);
            const form = section.querySelector('form');
            const status = section.querySelector('[role=status]');
            const result = section.querySelector('.paper-builder-result');
            const exam = form.querySelector('[data-paper-exam]');
            const generate = form.querySelector('[data-paper-generate]');
            const live = () => version === renderSequence && section.isConnected;
            let currentPreset = 'standard';
            let filterRevision = 0;
            let selected = null;
            let values = { lists: [], knowledge: {}, notes: {} };
            const dataReady = Promise.allSettled([loadLists, loadConcepts, loadTags].map(load => Promise.resolve().then(() => load?.())));

            function show(message, error = false) {
                status.textContent = message;
                status.classList.toggle('is-error', error);
            }

            function applyPreset(preset) {
                currentPreset = preset;
                const { typeCounts, subjectCounts } = presetCounts(exam.value, preset);
                for (const [keys, counts, kind] of [[TYPE_KEYS, typeCounts, 'type'], [SUBJECT_KEYS, subjectCounts, 'subject']]) {
                    keys.forEach((key, index) => { form.querySelector(`[data-paper-${kind}=${key}]`).value = counts[index]; });
                }
                form.querySelector('[data-paper-spread]').checked = preset === 'essay';
            }

            function markChanged() {
                filterRevision++;
                if (!selected && !generate.disabled) return;
                result.replaceChildren();
                selected = null;
                show('组卷条件已修改，请重新生成试卷。');
            }

            function renderResult(paper) {
                const kinds = Object.fromEntries(TYPE_KEYS.map(type => [type, paper.selected.filter(item => item.type === type).length]));
                const rows = paper.selected.map(({ id, question, fallback }, index) => `<li>
                    <details><summary><b>#${esc(id)}</b> <span>${esc(question.source || '题目')}</span>${fallback ? '<small>同考种补齐</small>' : ''}</summary>
                        <div data-paper-stem="${index}"></div></details></li>`).join('');
                result.innerHTML = `<h3>${esc(paper.title)}</h3>
                    <p>${Object.entries(kinds).map(([kind, amount]) => `${TYPES[kind]} ${amount} 道`).join(' · ')}${paper.fallbackCount ? ` · 同考种补齐 ${paper.fallbackCount} 道` : ''}</p>
                    <div class="paper-result-actions">${startExam ? '<button class="btn btn-primary" type="button" data-paper-action="exam">进入计时模拟考</button>' : ''}
                        ${startTraining ? '<button class="btn btn-secondary" type="button" data-paper-action="practice">逐题练习</button>' : ''}</div>
                    ${print ? `<div class="paper-result-print">${printOptionsMarkup()}<button class="btn btn-secondary" type="button" data-paper-action="print">打印 / 另存 PDF</button></div>` : ''}
                    <ol>${rows}</ol>`;
                for (const item of result.querySelectorAll('details')) {
                    item.addEventListener('toggle', () => {
                        if (!item.open) return;
                        const box = item.querySelector('[data-paper-stem]');
                        const question = paper.selected[Number(box.dataset.paperStem)].question;
                        const text = question.stem || question.question || '';
                        box.innerHTML = renderMarkdown ? renderMarkdown(text) : esc(text);
                    }, { once: true });
                }
            }

            form.addEventListener('click', event => {
                const preset = event.target.closest('[data-paper-preset]')?.dataset.paperPreset;
                if (preset) {
                    applyPreset(preset);
                    markChanged();
                }
            });
            form.addEventListener('input', event => {
                if (event.target.matches('[data-paper-filter-search]')) return;
                if (event.target.matches('[data-paper-type], [data-paper-subject]')) currentPreset = null;
                if (event.target === exam && currentPreset) applyPreset(currentPreset);
                markChanged();
            });
            form.addEventListener('submit', async event => {
                event.preventDefault();
                if (generate.disabled) return;
                const filters = buildFilters(form);
                const title = form.querySelector('[data-paper-title]').value.trim() || `${filters.exam} · 智能组卷`;
                const submittedRevision = filterRevision;
                result.replaceChildren();
                selected = null;
                generate.disabled = true;
                show('正在按配额抽取题目…');
                try {
                    const [questions] = await Promise.all([loadQuestions(), dataReady]);
                    if (!live() || submittedRevision !== filterRevision) return;
                    const paper = selectPaper({ ...values, questions, progress: getProgress(), filters });
                    if (paper.size < paper.total) {
                        const missing = [...paper.typeGaps.map(([type, count]) => `${TYPES[type]}缺 ${count} 道`),
                            ...paper.subjectGaps.map(([subject, count]) => `${SUBJECTS[subject]}缺 ${count} 道`)];
                        show(`配额尚未凑齐（${paper.size}/${paper.total} 道）。${missing.join('，')}。${filters.fallback ? '请调整配额或筛选条件。' : '可调整筛选条件，或勾选从总题库同考种补齐。'}`, true);
                        return;
                    }
                    selected = { ...paper, title, questionIds: paper.selected.map(item => item.id) };
                    show(`已抽取 ${paper.total} 道题。`);
                    renderResult(selected);
                } catch (error) {
                    if (live() && submittedRevision === filterRevision) show(error.message || '组卷失败，请重试。', true);
                } finally {
                    generate.disabled = false;
                }
            });
            result.addEventListener('click', async event => {
                const button = event.target.closest('[data-paper-action]');
                if (!button || !selected) return;
                const source = selected;
                const { title, questionIds } = selected;
                button.disabled = true;
                try {
                    switch (button.dataset.paperAction) {
                    case 'exam': {
                        const payload = { title, questionIds };
                        const response = preview ? await preview(payload) : null;
                        if (live() && selected === source) await startExam({ ...payload, paper: response?.paper || response });
                        break;
                    }
                    case 'practice':
                        await startTraining(questionIds, { title, returnLabel: '智能组卷' });
                        break;
                    case 'print':
                        await print(questionIds, { title, ...readPrintOptions(result) });
                        break;
                    }
                } catch (error) {
                    if (live() && selected === source) show(error.message || '操作失败，请重试。', true);
                } finally {
                    button.disabled = false;
                }
            });
            applyPreset(currentPreset);

            const inputs = await dataReady;
            if (!live()) return;
            const [listResult, knowledgeResult, noteResult] = inputs;
            const lists = list(listResult.value?.lists || listResult.value);
            const knowledge = knowledgeResult.value || {};
            const notes = Array.isArray(noteResult.value) ? { tags: noteResult.value } : (noteResult.value || {});
            values = { lists, knowledge, notes };
            renderFilter(section, 'list', lists.map(item => ({ id: item.id, name: item.title || item.name })), listResult.reason);
            renderFilter(section, 'concept', list(knowledge.concepts).map(item => ({ id: item.id, name: [item.chapter, item.name].filter(Boolean).join(' / ') })), knowledgeResult.reason);
            renderFilter(section, 'tag', list(notes.tags).map(item => typeof item === 'string' ? { id: item, name: item } : item), noteResult.reason);
        }

        return { render };
    }

    global.DaguanSmartPaper = { create, selectPaper, questionKind, examRowsFromIndex, printOptionsMarkup, readPrintOptions };
})(typeof window === 'undefined' ? globalThis : window);
