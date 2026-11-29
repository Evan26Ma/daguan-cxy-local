(function(root) {
    "use strict";
    root.DaguanQuestionLists = { create({ document, fetch, escapeHtml: esc, getProgress, openQueue, openQuestion, allow, notify }) {
        let data = null, officialPromise = null, queueTracker = null;
        let pageTab = 'official', editing = null;
        const button = (action, label, id = '', primary = false) => '<button type="button" class="btn btn-sm ' + (primary ? 'btn-primary' : 'btn-secondary') + '" data-list-action="' + action + '" data-id="' + esc(id) + '">' + label + '</button>';
        const call = async (suffix = '', body) => {
            const response = await fetch('./api/notes-lists' + suffix, {
                cache: 'no-store',
                ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw Object.assign(new Error(payload.error || '无法读取个人题单与笔记标签'), { status: response.status });
            return payload;
        };
        const read = async (fresh = false) => {
            if (!data || fresh) data = (await call()).data;
            return data;
        };
        const official = () => {
            officialPromise ||= fetch('./data/official_lists.json', { cache: 'no-cache' }).then(async response => {
                if (!response.ok) throw new Error('本题库缺少官方题单数据包');
                const payload = await response.json();
                if (!Array.isArray(payload.lists)) throw new Error('官方题单数据格式有误');
                return payload.lists;
            }).catch(error => { officialPromise = null; throw error; });
            return officialPromise;
        };

        let writeQueue = Promise.resolve();
        function mutate(action, fields) {
            const next = writeQueue.catch(() => {}).then(async () => {
                const current = await read();
                try {
                    const result = await call('', { action, revision: current.revision, ...fields });
                    data = result.data;
                    return result;
                } catch (error) {
                    if (error.status === 409) await read(true).catch(() => {});
                    throw error;
                }
            });
            writeQueue = next;
            return next;
        }

        function trackQuestion(questionId, questions) {
            const tracker = queueTracker;
            if (!tracker || (tracker.questions && tracker.questions !== questions)) return;
            tracker.questions = questions;
            const id = String(questionId);
            if (!tracker.ids.has(id) || id === tracker.last) return;
            tracker.last = id;
            void mutate(tracker.official ? 'official' : 'position', { id: tracker.id, questionId: id }).catch(error => { tracker.last = null; notify(error.message); });
        }

        async function start(list, isOfficial) {
            const progress = getProgress();
            const ids = (list.questionIds || []).map(String).filter(id => !progress[id]?.blocked);
            if (!ids.length) return notify('这个题单暂无可练习的题目');
            const last = (isOfficial ? data?.official[list.id]?.lastQuestionId : list.lastQuestionId);
            const previously = queueTracker;
            queueTracker = allow(false) ? { id: list.id, official: isOfficial, ids: new Set(ids), last: null } : null;
            const index = ids.indexOf(String(last));
            try {
                if (!await openQueue(ids, { title: list.title, startId: index >= 0 ? ids[index] : undefined })) queueTracker = previously;
            } catch (error) { queueTracker = previously; throw error; }
        }

        function renderEditor(host, source = {}) {
            editing = { ...source, questionIds: [...(source.questionIds || [])].map(String) };
            host.querySelector('[data-list-editor]').hidden = false;
            const container = host.querySelector('[data-list-editor]');
            container.innerHTML = '<h2>' + (editing.id ? '编辑个人题单' : '新建个人题单') + '</h2>' +
                '<label>标题<input data-list-title maxlength="40" required value="' + esc(editing.title || '') + '"></label>' +
                '<label>复习说明<textarea data-list-description maxlength="4000" rows="2">' + esc(editing.description || '') + '</textarea></label>' +
                '<label>粘贴题号<textarea data-list-import rows="2" placeholder="题号可用逗号、空格或换行分隔"></textarea></label>' +
                '<div class="tool-controls">' + button('preview', '预览并加入') + '<span data-list-feedback role="status"></span></div>' +
                '<ol class="learning-order" data-list-order></ol><div class="tool-controls">' + button('save', '保存题单', '', true) + button('cancel', '取消') + '</div>';
            renderOrder(container);
            container.querySelector('[data-list-title]').focus();
        }

        function renderOrder(container) {
            const selection = container.querySelector('[data-list-order]');
            selection.innerHTML = editing.questionIds.map((id, index) => '<li draggable="true" data-list-order-id="' + esc(id) + '">' +
                '<button type="button" class="btn btn-text btn-sm" data-list-action="open-question" data-id="' + esc(id) + '">#' + esc(id) + '</button>' +
                '<div>' + button('up', '上移', String(index)) + button('down', '下移', String(index)) + button('remove-question', '移除', String(index)) + '</div></li>').join('');
        }

        async function render(main, prefill) {
            main.innerHTML = '<section class="learning-module" data-question-lists><header><h1>题单</h1><div class="tool-controls">' +
                button('official-tab', '官方题单广场') + button('personal-tab', '个人题单') + '</div></header>' +
                '<div class="learning-list" data-list-cards aria-live="polite"><p>正在读取题单…</p></div><section class="learning-editor" data-list-editor hidden></section></section>';
            const host = main.firstElementChild;
            if (prefill) pageTab = 'personal';
            let builtIn = [], officialError = '', personalError = '';
            const [catalogResult, personalResult] = await Promise.allSettled([official(), allow(false) ? writeQueue.catch(() => {}).then(() => read(true)) : null]);
            if (!host.isConnected) return;
            if (catalogResult.status === 'fulfilled') builtIn = catalogResult.value;
            else officialError = catalogResult.reason.message;
            if (personalResult.status === 'rejected') personalError = personalResult.reason.message;
            let dragFrom = null;

            function cards() {
                host.querySelector('[data-list-action="official-tab"]').setAttribute('aria-pressed', String(pageTab === 'official'));
                host.querySelector('[data-list-action="personal-tab"]').setAttribute('aria-pressed', String(pageTab === 'personal'));
                const isOfficial = pageTab === 'official';
                const slot = host.querySelector('[data-list-cards]');
                const accessible = allow(false);
                const personal = accessible ? data : null;
                const lists = isOfficial
                    ? [...builtIn].sort((a, b) => Number(!!personal?.official[b.id]?.pinned) - Number(!!personal?.official[a.id]?.pinned))
                    : Object.values(personal?.lists || {});
                const progress = getProgress();
                slot.innerHTML = (isOfficial ? '' : accessible ? button('new', '新建个人题单', '', true) : button('unlock', '解锁个人题单')) +
                    (isOfficial && officialError ? '<p role="status">' + esc(officialError) + '</p>' : '') +
                    (!isOfficial && personalError ? '<p role="alert">' + esc(personalError) + '</p>' : '') +
                    (!isOfficial && accessible && !personalError && !lists.length ? '<p>还没有个人题单。</p>' : '') +
                    lists.map(list => {
                        const ids = list.questionIds || [];
                        const done = ids.filter(id => progress[id]?.mastery === 'mastered').length;
                        const position = isOfficial ? personal?.official[list.id] : list;
                        const status = isOfficial ? (position?.pinned ? '已置顶' : position?.joined ? '已加入' : '') : '';
                        return '<article class="learning-list-row"><div><h2>' + esc(list.title) + '</h2>' +
                            (list.description ? '<p>' + esc(list.description) + '</p>' : '') +
                            '<p class="text-helper">' + ids.length + ' 题 · 掌握 ' + done + ' / ' + ids.length +
                            (position?.lastQuestionId ? ' · 上次练到 #' + esc(position.lastQuestionId) : '') + (status ? ' · ' + status : '') + '</p></div>' +
                            '<div class="tool-controls">' + button('start', position?.lastQuestionId ? '继续刷题' : '开始刷题', list.id, true) +
                            (isOfficial ? button('join', position?.joined ? '退出题单' : '加入题单', list.id) + button('pin', position?.pinned ? '取消置顶' : '置顶', list.id)
                                : button('edit', '编辑', list.id) + button('delete', '删除', list.id)) + '</div></article>';
                    }).join('');
            }

            host.addEventListener('click', async event => {
                const target = event.target.closest('[data-list-action]');
                if (!target || target.disabled) return;
                const { listAction: action, id } = target.dataset;
                const isOfficial = pageTab === 'official';
                const list = isOfficial ? builtIn.find(item => String(item.id) === id) : data?.lists[id];
                const editor = host.querySelector('[data-list-editor]');
                target.disabled = true;
                try {
                    if (action === 'official-tab' || action === 'personal-tab') { pageTab = action === 'official-tab' ? 'official' : 'personal'; editor.hidden = true; cards(); }
                    else if (action === 'unlock') allow(true);
                    else if (action === 'start' && list) await start(list, isOfficial);
                    else if (action === 'open-question') await openQuestion(id);
                    else if (action === 'new' && allow(true)) renderEditor(host);
                    else if (action === 'edit' && list) renderEditor(host, list);
                    else if (action === 'cancel') editor.hidden = true;
                    else if (action === 'delete' && list && root.confirm('删除「' + list.title + '」？')) { await mutate('delete-list', { id }); editor.hidden = true; cards(); }
                    else if ((action === 'join' || action === 'pin') && allow(true)) {
                        const previous = data?.official[id];
                        await mutate('official', action === 'join' ? { id, joined: !previous?.joined } : { id, pinned: !previous?.pinned });
                        cards();
                    } else if (action === 'preview') {
                        const result = await call('/preview', { questionIds: editor.querySelector('[data-list-import]').value });
                        const before = editing.questionIds.length;
                        editing.questionIds = [...new Set([...editing.questionIds, ...result.questionIds])];
                        editor.querySelector('[data-list-feedback]').textContent = '新增 ' + (editing.questionIds.length - before) + ' 题，重复 ' +
                            (result.duplicates + result.questionIds.length + before - editing.questionIds.length) + ' 项' +
                            (result.invalid.length ? '，无效 ' + result.invalid.length + ' 项（' + result.invalid.slice(0, 12).join('、') + '）' : '');
                        if (!result.invalid.length) editor.querySelector('[data-list-import]').value = '';
                        renderOrder(editor);
                    } else if (action === 'up' || action === 'down' || action === 'remove-question') {
                        const from = Number(id), to = from + (action === 'up' ? -1 : 1);
                        if (action === 'remove-question') editing.questionIds.splice(from, 1);
                        else if (to >= 0 && to < editing.questionIds.length) editing.questionIds.splice(to, 0, editing.questionIds.splice(from, 1)[0]);
                        renderOrder(editor);
                    } else if (action === 'save') {
                        if (editor.querySelector('[data-list-import]').value.trim()) throw new Error('请先预览或清空待导入的题号');
                        await mutate('save-list', { id: editing.id, title: editor.querySelector('[data-list-title]').value,
                            description: editor.querySelector('[data-list-description]').value, questionIds: editing.questionIds });
                        editor.hidden = true; cards(); notify('题单已保存');
                    }
                } catch (error) { notify(error.message); }
                finally { if (target.isConnected) target.disabled = false; }
            });
            host.addEventListener('dragstart', event => {
                dragFrom = event.target.closest('[data-list-order-id]')?.dataset.listOrderId || null;
                if (dragFrom) event.dataTransfer?.setData('text/plain', dragFrom);
            });
            host.addEventListener('dragover', event => { if (dragFrom && event.target.closest('[data-list-order-id]')) event.preventDefault(); });
            host.addEventListener('dragend', () => { dragFrom = null; });
            host.addEventListener('drop', event => {
                const target = event.target.closest('[data-list-order-id]');
                if (!dragFrom || !target || !editing) return;
                event.preventDefault();
                const from = editing.questionIds.indexOf(dragFrom), to = editing.questionIds.indexOf(target.dataset.listOrderId);
                if (from >= 0 && to >= 0 && from !== to) editing.questionIds.splice(to, 0, editing.questionIds.splice(from, 1)[0]);
                renderOrder(host.querySelector('[data-list-editor]'));
            });
            cards();
            if (prefill && allow(true)) renderEditor(host, prefill);
        }

        async function addQuestion(id, showLists) {
            if (!allow(true)) return;
            const all = await read(true);
            const dialog = document.createElement('dialog');
            dialog.className = 'learning-dialog';
            dialog.innerHTML = '<form method="dialog"><h2>加入个人题单</h2><label>题单<select name="list">' +
                Object.values(all.lists).map(list => '<option value="' + esc(list.id) + '">' + esc(list.title) + '</option>').join('') +
                '<option value="">新建个人题单</option></select></label><div class="tool-controls"><button class="btn btn-primary" value="add">确定</button>' +
                '<button class="btn btn-secondary" value="cancel">取消</button></div></form>';
            document.body.appendChild(dialog);
            dialog.addEventListener('close', async () => {
                const idOfList = dialog.querySelector('select').value;
                const answer = dialog.returnValue;
                dialog.remove();
                if (answer !== 'add') return;
                if (!idOfList) { await showLists({ questionIds: [id] }); return; }
                try {
                    const list = (await read(true)).lists[idOfList];
                    if (!list) throw new Error('题单已删除');
                    await mutate('save-list', { ...list, questionIds: [...new Set([...list.questionIds, String(id)])] });
                    notify('已加入个人题单');
                } catch (error) { notify(error.message); }
            }, { once: true });
            dialog.showModal();
        }

        return { render, official, read, mutate, trackQuestion, addQuestion, upload: dataUrl => call('/attachments', { dataUrl }),
            invalidate() { officialPromise = null; data = null; queueTracker = null; } };
    }};
})(window);
