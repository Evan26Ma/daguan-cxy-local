(function(root) {
    "use strict";
    const noteImage = /^\.\/api\/notes-lists\/attachments\/[a-f0-9]{64}\.(png|jpg|webp)$/;
    const widths = [35, 60, 85, 100];
    const sizeChoices = widths.map((width, i) => '<option value="' + width + '">' + ['小', '中', '大', '原始'][i] + ' ' + width + '%</option>').join('');
    const fileAsDataUrl = file => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('无法打开图片'));
        reader.readAsDataURL(file);
    });
    const imageFile = event => [...(event.clipboardData?.files || [])].find(file => /^image\//.test(file.type));
    const btn = (action, label) => '<button type="button" class="btn btn-secondary btn-sm" data-photo-action="' + action + '">' + label + '</button>';

    function rankImages(api, index, text) {
        const normalized = api.normalize(text).replace(/[\s\p{P}]/gu, '');
        if (normalized.length < 8) return [];
        const grams = value => {
            const out = new Set();
            for (let i = 0; i + 2 < value.length; i++) out.add(value.slice(i, i + 3));
            return out;
        };
        const needle = grams(normalized), preliminary = new Set();
        for (const fragment of text.split(/[\n。；，]/).filter(item => item.trim().length >= 8).slice(0, 6)) {
            const result = api.search(index, fragment.slice(0, 180));
            for (const hit of result.hits.slice(0, 50)) if (!hit.inExplOnly) preliminary.add(Number(hit.id));
        }
        const candidates = (preliminary.size > 4 ? [...preliminary].map(id => index.byId.get(id)) : [...index.byId.values()]).filter(Boolean);
        return candidates.map(doc => {
            const candidate = api.normalize(doc.stem || doc.t || '').replace(/[\s\p{P}]/gu, '');
            const sample = grams(candidate);
            let overlap = 0;
            for (const gram of sample) if (needle.has(gram)) overlap++;
            const similarity = 2 * overlap / (needle.size + sample.size);
            return { doc, similarity, overlap };
        }).filter(hit => hit.overlap >= 6 && hit.similarity >= .46)
            .sort((a, b) => b.similarity - a.similarity).slice(0, 5);
    }

    root.DaguanPhotoNotes = { rankImages, create({ document, fetch, escapeHtml: esc, renderMarkdown, getVisionProfile,
        openSettings, ensureIndex, openQuestion, canUse, notify, listService, parseSseChunk }) {
        let photoDialog = null;
        function renderNote(markdown) {
            const template = document.createElement('template');
            template.innerHTML = renderMarkdown(markdown);
            for (const image of template.content.querySelectorAll('img[src]')) {
                const url = (image.getAttribute('src') || '').split('?');
                if (!noteImage.test(url[0])) continue;
                const width = Number(new URLSearchParams(url[1]).get('width'));
                if (widths.includes(width)) {
                    image.classList.add('note-width-' + width);
                }
            }
            return template.innerHTML;
        }

        async function forVision(file) {
            if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片');
            if (file.size <= 2 * 1024 * 1024) return fileAsDataUrl(file);
            if (file.size > 30 * 1024 * 1024) throw new Error('图片超过 30 MiB，请先裁剪');
            const bitmap = await createImageBitmap(file);
            try {
                let scale = Math.min(1, 2300 / Math.max(bitmap.width, bitmap.height));
                const canvas = document.createElement('canvas');
                for (let i = 0; i < 7; i++) {
                    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                    const paint = canvas.getContext('2d', { alpha: false });
                    paint.fillStyle = '#fff'; paint.fillRect(0, 0, canvas.width, canvas.height);
                    paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                    const result = canvas.toDataURL('image/jpeg', .86);
                    if (result.length <= 2 * 1024 * 1024 * 4 / 3) return result;
                    scale *= .78;
                }
                throw new Error('图片压缩后仍然过大，请先裁剪');
            } finally { bitmap.close(); }
        }

        function openPhoto() {
            if (photoDialog?.open || !canUse(true)) return;
            const dialog = document.createElement('dialog');
            dialog.className = 'learning-dialog photo-search-dialog';
            dialog.innerHTML = '<header><h2>图片搜题</h2>' + btn('close', '关闭') + '</header>' +
                '<div class="tool-controls"><label class="photo-file">选取图片<input type="file" accept="image/png,image/jpeg,image/webp,image/gif"></label>' +
                '<label class="photo-file">拍照<input type="file" accept="image/*" capture="environment"></label></div>' +
                '<p class="text-helper">在此窗口粘贴截图，或上传一张题目照片。</p><img data-photo-preview alt="待搜索的题目" hidden>' +
                '<div class="tool-controls">' + btn('search', '在题库查找') + btn('solve', '让 AI 直接解答此图') + btn('settings', '配置识图模型') + '</div>' +
                '<p data-photo-status role="status"></p><div data-photo-results></div><div data-photo-conversation aria-live="polite"></div>' +
                '<form data-photo-follow hidden><label>继续追问<input name="prompt" maxlength="2000" required></label><button class="btn btn-primary" type="submit">发送</button></form>';
            document.body.appendChild(dialog); photoDialog = dialog;
            const imageEl = dialog.querySelector('[data-photo-preview]'), status = dialog.querySelector('[data-photo-status]');
            const results = dialog.querySelector('[data-photo-results]'), conversation = dialog.querySelector('[data-photo-conversation]');
            const follow = dialog.querySelector('[data-photo-follow]');
            const controls = [...dialog.querySelectorAll('[data-photo-action="search"],[data-photo-action="solve"],[data-photo-follow] button')];
            let image = null, sessionId = null, controller = null, imageEpoch = 0, pinnedProfile = null;
            const controlsState = () => controls.forEach(button => { button.disabled = !image || !!controller; });
            controlsState();
            async function select(file) {
                if (!file) return;
                const epoch = ++imageEpoch;
                controller?.abort(); controller = null; image = null; pinnedProfile = null; controlsState();
                imageEl.hidden = true; imageEl.removeAttribute('src'); results.replaceChildren(); conversation.replaceChildren(); follow.hidden = true;
                status.textContent = '正在读取图片…';
                try {
                    const url = await forVision(file);
                    if (epoch !== imageEpoch || !dialog.isConnected) return;
                    image = url; imageEl.src = image; imageEl.hidden = false;
                    sessionId = 'photo-' + root.crypto.randomUUID();
                    status.textContent = '请选择搜索或解题。'; controlsState();
                } catch (error) { if (epoch === imageEpoch) status.textContent = error.message; }
            }
            async function run(search, request = '') {
                if (!image || controller) return;
                const current = new AbortController();
                controller = current; controlsState();
                try {
                    const profile = (!search && pinnedProfile) || await getVisionProfile();
                    if (!profile) throw new Error('请先配置并选用通过识图测试的 AI 模型');
                    if (current.signal.aborted) return;
                    const payload = search ? { profileId: profile.id, image } :
                        { profileId: profile.id, question: { id: sessionId }, prompt: request || '请识别这张图片中的题目并完整解答。', images: [image], photo: true };
                    status.textContent = search ? '正在识别图片并查找原题…' : 'AI 正在解题…';
                    const response = await fetch(search ? './api/ai/photo-transcription' : './api/ai/chat',
                        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: current.signal });
                    if (!response.ok) {
                        const problem = await response.json().catch(() => ({}));
                        throw new Error(problem.error || '图片处理失败（' + response.status + '）');
                    }
                    if (search) {
                        const { text } = await response.json();
                        const index = await ensureIndex();
                        if (current.signal.aborted) return;
                        const hits = index ? rankImages(root.DaguanSearch, index, text) : [];
                        status.textContent = hits.length ? '找到了可能的原题，请核对题干。' : '没有找到高置信原题。可以让 AI 解答此图。';
                        results.innerHTML = '<details><summary>查看识别题干</summary>' + renderMarkdown(text || '未识别到题干') + '</details>' +
                            hits.map(({ doc }) => '<button type="button" class="learning-photo-result" data-photo-action="open" data-id="' + esc(doc.id) + '"><strong>#' +
                            esc(doc.id) + '</strong><span>' + esc(String(doc.stem || '').slice(0, 180)) + '</span></button>').join('');
                    } else {
                        pinnedProfile = profile;
                        if (request) { const question = document.createElement('p'); question.textContent = request; conversation.append(question); }
                        const answer = document.createElement('article');
                        conversation.append(answer);
                        const reader = response.body.getReader(), decoder = new TextDecoder();
                        let buffer = '', output = '';
                        for (;;) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            const parsed = parseSseChunk(buffer, decoder.decode(value, { stream: true }));
                            buffer = parsed.rest;
                            for (const event of parsed.events) {
                                if (event.type === 'error') throw new Error(event.error);
                                if (event.type === 'delta') output += event.content || '';
                            }
                            answer.textContent = output;
                        }
                        answer.innerHTML = renderMarkdown(output);
                        status.textContent = output ? '' : 'AI 暂未返回解答。';
                        follow.hidden = !output;
                    }
                } catch (error) { if (!current.signal.aborted) status.textContent = error.message; }
                finally { if (controller === current) { controller = null; controlsState(); } }
            }
            dialog.addEventListener('click', event => {
                const target = event.target.closest('[data-photo-action]');
                if (!target) return;
                const action = target.dataset.photoAction;
                if (action === 'close') dialog.close();
                if (action === 'settings') { dialog.close(); openSettings(); }
                if (action === 'search' || action === 'solve') void run(action === 'search');
                if (action === 'open') { dialog.close(); void openQuestion(target.dataset.id); }
            });
            dialog.addEventListener('change', event => { if (event.target.type === 'file') void select(event.target.files[0]); });
            dialog.addEventListener('paste', event => { const file = imageFile(event); if (file) { event.preventDefault(); void select(file); } });
            follow.addEventListener('submit', event => {
                event.preventDefault(); const input = follow.elements.prompt, text = input.value.trim();
                if (!text || controller) return;
                input.value = ''; void run(false, text);
            });
            dialog.addEventListener('close', () => { controller?.abort(); dialog.remove(); photoDialog = null; }, { once: true });
            dialog.showModal();
        }

        async function mountEditor(host, questionId) {
            const editor = host.querySelector('#annotation-textarea'), toolbar = host.querySelector('[data-note-tools]');
            if (!editor || !toolbar) return;
            toolbar.innerHTML = '<div class="tool-controls"><label class="photo-file">插入图片<input type="file" accept="image/png,image/jpeg,image/webp"></label>' +
                '<label>图片宽度<select data-note-width>' + sizeChoices + '</select></label>' + btn('resize', '调整选中的图片') + '</div><div data-note-tags></div>';
            const size = toolbar.querySelector('[data-note-width]');
            size.value = '60';
            let uploading = false;
            async function insert(file) {
                if (!file || uploading) return;
                uploading = true;
                try {
                    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 3 * 1024 * 1024) throw new Error('图片需为不超过 3 MiB 的 PNG、JPEG 或 WebP');
                    const result = await listService.upload(await fileAsDataUrl(file));
                    if (!editor.isConnected) return;
                    if (!noteImage.test(result.url)) throw new Error('图片地址无效');
                    editor.setRangeText('\n![笔记图片](' + result.url + '?width=' + size.value + ')\n',
                        editor.selectionStart, editor.selectionEnd, 'end');
                    editor.dispatchEvent(new Event('input', { bubbles: true })); editor.focus();
                } catch (error) { notify(error.message); }
                finally { uploading = false; }
            }
            toolbar.querySelector('input[type=file]').addEventListener('change', event => void insert(event.target.files[0]));
            editor.addEventListener('paste', event => { const file = imageFile(event); if (file) { event.preventDefault(); void insert(file); } });
            toolbar.querySelector('[data-photo-action="resize"]').onclick = () => {
                const matches = [...editor.value.matchAll(/!\[[^\]\r\n]*\]\(\.\/api\/notes-lists\/attachments\/[a-f0-9]{64}\.(?:png|jpg|webp)\?width=(?:35|60|85|100)\)/g)];
                const target = matches.find(match => editor.selectionStart <= match.index + match[0].length && editor.selectionEnd >= match.index);
                if (!target) return notify('请将光标放在要调宽的图片标记内');
                editor.setRangeText(target[0].replace(/\?width=\d+/, '?width=' + size.value), target.index, target.index + target[0].length, 'select');
                editor.dispatchEvent(new Event('input', { bubbles: true })); editor.focus();
            };
            try {
                const data = await listService.read(true);
                const tags = toolbar.querySelector('[data-note-tags]');
                if (!tags.isConnected) return;
                tags.innerHTML = '<fieldset><legend>笔记标签</legend><div class="learning-tag-group">' + Object.entries(data.tags).map(([id, tag]) =>
                    '<label><input type="checkbox" value="' + esc(id) + '"' + (data.noteTags[questionId]?.includes(id) ? ' checked' : '') + '> ' + esc(tag.name) + '</label>').join('') + '</div></fieldset>';
                tags.onchange = async event => {
                    const items = [...tags.querySelectorAll('input')];
                    items.forEach(input => { input.disabled = true; });
                    try { await listService.mutate('note-tags', { id: questionId, tags: items.filter(input => input.checked).map(input => input.value) }); }
                    catch (error) { event.target.checked = !event.target.checked; notify(error.message); }
                    finally { items.forEach(input => { input.disabled = false; }); }
                };
            } catch (error) { if (toolbar.isConnected) toolbar.querySelector('[data-note-tags]').textContent = error.message; }
        }

        async function mountFilters(host, filters, onFilter) {
            if (!host || !canUse(false)) return;
            try {
                const data = await listService.read(true);
                if (!host.isConnected) return;
                if (filters.revision !== data.revision) { await onFilter({}, data); return; }
                const tags = Object.entries(data.tags);
                host.innerHTML = '<div class="learning-fields"><label>标签<select data-note-filter><option value="">全部标签</option>' +
                    tags.map(([id, item]) => '<option value="' + esc(id) + '"' + (id === filters.tag ? ' selected' : '') + '>' + esc(item.name) + '</option>').join('') +
                    '</select></label><label>题库分类<select data-note-category><option value="">全部分类</option>' +
                    filters.categories.map(name => '<option value="' + esc(name) + '"' + (name === filters.category ? ' selected' : '') + '>' + esc(name) + '</option>').join('') +
                    '</select></label>' + btn('tags', '管理标签') + '</div>';
                host.querySelector('[data-note-filter]').onchange = event => onFilter({ tag: event.target.value }, data);
                host.querySelector('[data-note-category]').onchange = event => onFilter({ category: event.target.value }, data);
                host.querySelector('[data-photo-action="tags"]').onclick = () => manageTags(host, filters, onFilter);
            } catch (error) { if (host.isConnected) host.textContent = error.message; }
        }

        async function manageTags(host, filters, onFilter) {
            const data = await listService.read();
            const dialog = document.createElement('dialog');
            dialog.className = 'learning-dialog';
            dialog.innerHTML = '<form method="dialog"><h2>管理个人标签</h2><label>标签<select name="tag"><option value="">新建标签</option>' +
                Object.entries(data.tags).filter(([, tag]) => !tag.preset).map(([id, tag]) => '<option value="' + esc(id) + '">' + esc(tag.name) + '</option>').join('') +
                '</select></label><label>名称<input name="tagName" maxlength="40"></label><div class="tool-controls"><button class="btn btn-primary" value="save">保存</button>' +
                '<button class="btn btn-secondary" value="delete" disabled>删除选中标签</button><button class="btn btn-secondary" value="cancel">取消</button></div></form>';
            const form = dialog.querySelector('form'), select = form.elements.tag, name = form.elements.tagName;
            select.onchange = () => { name.value = data.tags[select.value]?.name || ''; form.querySelector('[value=delete]').disabled = !select.value; };
            dialog.addEventListener('close', async () => {
                const action = dialog.returnValue;
                dialog.remove();
                if (!['save', 'delete'].includes(action)) return;
                try {
                    if (action === 'delete' && !root.confirm('删除此标签并从所有笔记移除？')) return;
                    const result = await listService.mutate(action === 'save' ? 'save-tag' : 'delete-tag', { id: select.value, name: name.value });
                    onFilter({ tag: result.data.tags[filters.tag] ? filters.tag : '' }, result.data);
                } catch (error) { notify(error.message); }
            }, { once: true });
            document.body.append(dialog); dialog.showModal();
        }

        return { openPhoto, mountEditor, mountFilters, renderNote };
    }};
})(typeof window === 'undefined' ? globalThis : window);
