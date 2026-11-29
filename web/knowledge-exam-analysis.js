(function(root) {
    "use strict";
    const exams = ['数一', '数二', '数三'];
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const masteryOf = (progress, id) => progress[id]?.mastery || 'not_started';
    const weak = value => value === 'not_known' || value === 'needs_practice';

    function analyze(bundle, exam, from, to, progress) {
        const questions = bundle.examQuestions.filter(row => row.exam === exam && row.year >= from && row.year <= to);
        const groups = new Map();
        for (const row of questions) {
            const id = String(row.questionId);
            for (const conceptId of row.conceptIds || []) {
                if (!groups.has(String(conceptId))) groups.set(String(conceptId), { id: String(conceptId), years: new Set(), questions: [], weakIds: new Set() });
                const group = groups.get(String(conceptId));
                group.years.add(row.year);
                group.questions.push(row);
                if (weak(masteryOf(progress, id)) && !progress[id]?.blocked) group.weakIds.add(id);
            }
        }
        return {
            questions, groups: [...groups.values()].sort((a, b) => b.weakIds.size - a.weakIds.size || b.years.size - a.years.size || b.questions.length - a.questions.length),
            mastered: questions.filter(row => masteryOf(progress, row.questionId) === 'mastered').length,
            weakIds: [...new Set(questions.map(row => String(row.questionId)).filter(id => weak(masteryOf(progress, id)) && !progress[id]?.blocked))],
        };
    }

    root.DaguanKnowledgeAnalysis = { analyze, create({ fetch, escapeHtml: esc, getProgress, openQueue, openQuestion, shouldHide, notify }) {
        let bundlePromise = null;
        const selection = { exam: '数一', from: 2017, to: 2026, mode: 'today', scope: '', query: '' };
        const btn = (action, label, id = '', primary = false) => '<button type="button" class="btn btn-sm ' + (primary ? 'btn-primary' : 'btn-secondary') +
            '" data-knowledge-action="' + action + '" data-id="' + esc(id) + '">' + label + '</button>';
        const options = (values, selected) => values.map(value => '<option value="' + esc(value) + '"' + (String(selected) === String(value) ? ' selected' : '') + '>' + esc(value) + '</option>').join('');
        const load = () => {
            bundlePromise ||= fetch('./data/knowledge_concepts.json', { cache: 'no-cache' }).then(async response => {
                if (!response.ok) throw new Error('本题库缺少考纲与真题分析数据包');
                const bundle = await response.json();
                if (!Array.isArray(bundle.concepts) || !Array.isArray(bundle.examQuestions) ||
                    !bundle.questionConcepts || !bundle.conceptQuestions) throw new Error('考纲数据格式有误');
                return { ...bundle, byId: new Map(bundle.concepts.map(item => [String(item.id), item])) };
            }).catch(error => { bundlePromise = null; throw error; });
            return bundlePromise;
        };
        const nameOf = (bundle, id) => bundle.byId.get(String(id))?.name || '考点 ' + id;
        const allIds = (bundle, id) => (bundle.conceptQuestions[String(id)] || []).map(String);

        function graph(bundle, progress) {
            const sections = new Map();
            const query = selection.query.trim().toLocaleLowerCase();
            for (const item of bundle.concepts) {
                const note = Array.isArray(item.notes) ? item.notes.join(' · ') : String(item.notes || '');
                const inScope = !selection.scope || item.exams?.includes(selection.scope);
                if (!inScope || (query && ![item.name, item.subject, item.chapter, note].join(' ').toLocaleLowerCase().includes(query))) continue;
                const subject = item.subject || '其他';
                const chapter = item.chapter || '其他';
                if (!sections.has(subject)) sections.set(subject, new Map());
                const chapters = sections.get(subject);
                if (!chapters.has(chapter)) chapters.set(chapter, []);
                chapters.get(chapter).push({ item, note });
            }
            if (!sections.size) return '<p>' + (bundle.concepts.length ? '没有匹配的考点。' : '此题库版本缺少官方考纲考点。') + '</p>';
            return [...sections].map(([subject, chapters]) => '<section class="knowledge-subject"><h2>' + esc(subject) + '</h2>' +
                [...chapters].map(([chapter, concepts]) => '<details class="knowledge-chapter"' + (query ? ' open' : '') + '><summary>' + esc(chapter) +
                    '<small>' + concepts.length + ' 项</small></summary><div class="learning-list">' +
                    concepts.map(({ item, note }) => {
                        const ids = allIds(bundle, item.id);
                        const done = ids.filter(id => masteryOf(progress, id) === 'mastered').length;
                        const pending = ids.filter(id => weak(masteryOf(progress, id))).length;
                        return '<article class="learning-list-row"><div><h3>' + esc(item.name) + '</h3>' +
                            '<p class="text-helper">' + esc((item.exams || []).join(' · ')) + (note ? '｜' + esc(note) : '') + '</p>' +
                            '<div class="knowledge-progress"><progress value="' + done + '" max="' + Math.max(ids.length, 1) + '" aria-label="已掌握"></progress>' +
                            '<span>已掌握 ' + done + ' · 待巩固 ' + pending + ' · 未开始 ' + (ids.length - done - pending) + '</span></div></div>' +
                            (ids.length ? btn('concept', '开始专项练习', String(item.id)) : '') + '</article>';
                    }).join('') + '</div></details>').join('') + '</section>').join('');
        }

        function today(bundle, result) {
            return '<div class="knowledge-totals"><span><strong>' + result.questions.length + '</strong>收录真题</span><span><strong>' + result.mastered +
                '</strong>已掌握</span><span><strong>' + result.weakIds.length + '</strong>待巩固</span></div>' +
                (result.weakIds.length ? btn('all-weak', '练习全部待巩固真题', '', true) : '<p class="text-helper">当前范围没有标为「不会」或「不熟练」的真题。</p>') +
                '<div class="learning-list">' + result.groups.filter(group => group.weakIds.size).map(group =>
                    '<article class="learning-list-row"><div><h2>' + esc(nameOf(bundle, group.id)) + '</h2><p>待巩固 ' + group.weakIds.size +
                    ' 题 · 覆盖 ' + group.years.size + ' 年 · 出现 ' + group.questions.length + ' 次</p></div>' +
                    btn('weak-concept', '练习此考点', group.id) + '</article>').join('') + '</div>';
        }

        function timeline(bundle, rows, groups) {
            const years = range(selection.from, selection.to);
            const slot = new Map(rows.map(row => [row.year + ':' + row.number, row]));
            const numbers = [...new Set(rows.map(row => row.number))].sort((a, b) => a - b);
            if (!numbers.length) return '<p>该范围没有已收录真题。</p>';
            const matrix = '<div class="knowledge-table"><table><caption>跨年考点矩阵</caption><thead><tr><th scope="col">题序</th>' +
                years.map(year => '<th scope="col">' + year + '</th>').join('') + '</tr></thead><tbody>' +
                numbers.map(number => '<tr><th scope="row">' + number + '</th>' + years.map(year => {
                    const row = slot.get(year + ':' + number);
                    return '<td>' + (row ? btn('question', esc((row.conceptIds || []).map(id => nameOf(bundle, id)).join('、') || '#' + row.questionId), row.questionId) : '·') + '</td>';
                }).join('') + '</tr>').join('') + '</tbody></table></div>';
            const tracks = groups.length ? '<div class="knowledge-table"><table class="knowledge-tracks"><caption>考点连续考查轨迹</caption><thead><tr><th scope="col">考点</th>' +
                years.map(year => '<th scope="col">' + year + '</th>').join('') + '</tr></thead><tbody>' + groups.map(group => {
                    const byYear = Map.groupBy(group.questions, row => row.year);
                    return '<tr><th scope="row">' + esc(nameOf(bundle, group.id)) + '</th>' + years.map(year => {
                        const links = byYear.get(year);
                        return '<td' + (links && byYear.has(year - 1) ? ' class="knowledge-track-connected"' : '') + '>' + (links || []).map(row =>
                            '<button type="button" class="knowledge-node" aria-label="' + year + ' 年第 ' + Number(row.number) + ' 题" data-knowledge-action="question" data-id="' + esc(row.questionId) + '">' + Number(row.number) + '</button>').join('') + '</td>';
                    }).join('') + '</tr>';
                }).join('') + '</tbody></table></div>' : '<p class="text-helper">当前只收录原卷题序，暂无可展示的考点轨迹。</p>';
            return matrix + tracks;
        }

        async function render(main, page) {
            const isGraph = page === 'knowledge';
            main.innerHTML = '<section class="learning-module"><header><h1>' + (isGraph ? '考纲知识点' : '真题分析') +
                '</h1><div class="learning-fields">' + (isGraph
                    ? '<label>考种<select data-knowledge-field="scope"><option value="">全部</option>' + options(exams, selection.scope) + '</select></label>' +
                        '<label>关键词<input type="search" data-knowledge-field="query" value="' + esc(selection.query) + '" placeholder="搜索考点"></label>'
                    : '<label>考种<select data-knowledge-field="exam">' + options(exams, selection.exam) + '</select></label>' +
                        '<label>起始年<select data-knowledge-field="from">' + options(range(2000, 2026), selection.from) + '</select></label>' +
                        '<label>结束年<select data-knowledge-field="to">' + options(range(2000, 2026), selection.to) + '</select></label>') + '</div>' +
                (isGraph ? '' : '<div class="tool-controls">' + btn('today', '今天练什么') + btn('timeline', '历年怎么考') + '</div>') +
                '</header><div data-knowledge-results aria-live="polite">正在读取题库数据…</div></section>';
            const host = main.firstElementChild, results = host.querySelector('[data-knowledge-results]');
            let bundle;
            try { bundle = await load(); }
            catch (error) { results.textContent = error.message; return; }
            if (!host.isConnected) return;
            if (bundle.source === 'local_annotations') {
                const note = host.ownerDocument.createElement('p');
                note.className = 'text-helper';
                note.textContent = '考点来自本地批注索引。官方考纲范围和官方真题考点尚未导入。';
                host.insertBefore(note, results);
            }
            let summary;
            function renderResults() {
                const progress = getProgress();
                if (isGraph) { results.innerHTML = graph(bundle, progress); return; }
                summary = analyze(bundle, selection.exam, selection.from, selection.to, progress);
                for (const mode of ['today', 'timeline']) host.querySelector('[data-knowledge-action="' + mode + '"]').setAttribute('aria-pressed', String(selection.mode === mode));
                results.innerHTML = selection.mode === 'today' ? today(bundle, summary) : timeline(bundle, summary.questions, summary.groups);
            }
            host.addEventListener('input', event => {
                const field = event.target.dataset.knowledgeField;
                if (!field) return;
                selection[field] = ['from', 'to'].includes(field) ? Number(event.target.value) : event.target.value;
                if (selection.from > selection.to) {
                    const other = field === 'from' ? 'to' : 'from';
                    selection[other] = selection[field];
                    host.querySelector('[data-knowledge-field="' + other + '"]').value = selection[field];
                }
                renderResults();
            });
            host.addEventListener('click', event => {
                const target = event.target.closest('[data-knowledge-action]');
                if (!target) return;
                const { knowledgeAction: action, id } = target.dataset;
                let work;
                if (action === 'today' || action === 'timeline') { selection.mode = action; renderResults(); }
                else if (action === 'question') work = openQuestion(id);
                else if (action === 'concept') work = openQueue(allIds(bundle, id), { title: nameOf(bundle, id), returnLabel: '考纲知识点' });
                else if (action === 'all-weak') work = openQueue(summary.weakIds, { title: '真题薄弱考点', returnLabel: '真题分析' });
                else if (action === 'weak-concept') work = openQueue([...summary.groups.find(group => group.id === id).weakIds], { title: nameOf(bundle, id), returnLabel: '真题分析' });
                Promise.resolve(work).catch(error => notify(error.message));
            });
            renderResults();
        }

        async function related(host, question) {
            if (!host || shouldHide()) return;
            const data = await load().catch(() => null);
            if (!host.isConnected || !data) return;
            const concepts = data.questionConcepts[String(question.id)] || [];
            if (!concepts.length) return;
            const progress = getProgress();
            const frequency = new Map();
            for (const id of concepts) for (const qid of allIds(data, id)) {
                if (qid !== String(question.id) && !progress[qid]?.blocked) frequency.set(qid, (frequency.get(qid) || 0) + 1);
            }
            const sorted = [...frequency].sort((a, b) => b[1] - a[1]).map(([id]) => id);
            const examIds = new Set(data.examQuestions.map(row => String(row.questionId)));
            const categories = new Map([
                ['同类巩固', sorted.filter(id => !examIds.has(id) && frequency.get(id) === concepts.length)],
                ['举一反三', sorted.filter(id => !examIds.has(id) && frequency.get(id) < concepts.length)],
                ['挑战提升', sorted.filter(id => examIds.has(id))],
            ]);
            host.innerHTML = '<div class="knowledge-related"><h3>关联考点</h3><div class="tool-controls">' +
                concepts.map(id => btn('concept', esc(nameOf(data, id)), id)).join('') + '</div>' +
                [...categories].filter(([, ids]) => ids.length).map(([label, ids]) =>
                    '<div class="tool-controls"><strong>' + label + '</strong>' + ids.slice(0, 3).map(id => btn('question', '#' + esc(id), id)).join('') + '</div>').join('') + '</div>';
            host.onclick = event => {
                const target = event.target.closest('[data-knowledge-action]');
                if (!target) return;
                const { knowledgeAction, id } = target.dataset;
                void Promise.resolve(knowledgeAction === 'question' ? openQuestion(id) : openQueue(allIds(data, id), { title: nameOf(data, id) })).catch(error => notify(error.message));
            };
        }

        return { load, render, related, invalidate() { bundlePromise = null; } };
    }};
})(typeof window === 'undefined' ? globalThis : window);
