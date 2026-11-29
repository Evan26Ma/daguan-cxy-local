(function (global) {
    'use strict';

    const COLORS = {
        black: { label: '黑色', tint: '#25262a', dark: '#eee9df' },
        red: { label: '朱红', tint: '#be3936', dark: '#f47771' },
        blue: { label: '蓝色', tint: '#2863b8', dark: '#82aeff' },
        green: { label: '绿色', tint: '#287b5c', dark: '#6ed1a5' }
    };
    const PAPER_HEIGHT = 620;
    const EXTENSION = 360;
    const MAX_PAPER_HEIGHT = 8000;
    const BITMAP_SIDE_LIMIT = 4096;
    const HISTORY_LIMIT = 100;
    const DEFAULT_PAPER = { pages: ['first'], active: 'first' };
    const DEFAULT_SURFACE = { strokes: [], height: PAPER_HEIGHT, pattern: 'grid' };

    function createStore(indexedDB) {
        const memory = new Map();
        let opening;

        function open() {
            opening ??= new Promise((resolve, reject) => {
                if (!indexedDB) {
                    reject(new Error('IndexedDB is unavailable'));
                    return;
                }
                const request = indexedDB.open('daguan_handwriting_v1', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('workspaces');
                request.onsuccess = () => {
                    const db = request.result;
                    db.onversionchange = () => {
                        db.close();
                        opening = undefined;
                    };
                    resolve(db);
                };
                request.onerror = () => reject(request.error);
                request.onblocked = () => reject(new Error('Handwriting storage is blocked'));
            });
            return opening;
        }

        async function access(key, fallback, onError, update) {
            if (memory.has(key)) {
                const value = memory.get(key);
                if (!update) return value;
                const next = update(value);
                memory.set(key, next);
                return next;
            }
            try {
                const db = await open();
                return await new Promise((resolve, reject) => {
                    const transaction = db.transaction('workspaces', update ? 'readwrite' : 'readonly');
                    const store = transaction.objectStore('workspaces');
                    const request = store.get(key);
                    let result;
                    request.onsuccess = () => {
                        result = request.result ?? fallback;
                        if (update) {
                            try {
                                result = update(result);
                                store.put(result, key);
                            } catch (error) {
                                reject(error);
                                transaction.abort();
                            }
                        }
                    };
                    transaction.oncomplete = () => resolve(result);
                    transaction.onerror = transaction.onabort = () => reject(transaction.error);
                });
            } catch {
                onError();
                const value = memory.get(key) ?? fallback;
                const next = update ? update(value) : value;
                memory.set(key, next);
                return next;
            }
        }

        return { access };
    }

    function button(action, label, className = 'daguan-ink-button') {
        return `<button type="button" class="${className}" data-ink-action="${action}">${label}</button>`;
    }

    function toolsMarkup(complete = '') {
        const swatches = Object.entries(COLORS).map(([color, { label, tint }]) =>
            `<button type="button" class="daguan-ink-swatch" data-ink-color="${color}" aria-label="${label}" aria-pressed="false" title="${label}" style="--ink-swatch:${tint}"></button>`
        ).join('');
        return `<div class="daguan-ink-tools">
            <div class="daguan-ink-colors" role="group" aria-label="笔迹颜色">${swatches}${button('eraser', '橡皮')}</div>
            <label class="daguan-ink-size"><span data-ink-size-label>笔宽</span><input type="range" min="1" max="10" value="3"></label>
            <label class="daguan-ink-mode"><span class="sr-only">手写输入模式</span><select data-ink-mode>
                <option value="all">手指 / 笔都能写</option>
                <option value="pen">仅手写笔写</option>
                <option value="move">移动画布（锁定笔迹）</option>
            </select></label>
            <div class="daguan-ink-history" role="group" aria-label="笔迹编辑">
                ${button('undo', '撤销')}${button('redo', '重做')}${button('clear', '清空当前页')}${button('undo-clear', '撤销清空')}${complete}
            </div>
        </div>`;
    }

    function alterStrokes(strokes, operation, undo) {
        const { type, items } = operation;
        if ((type === 'draw' && undo) || (type === 'clear' && !undo)) {
            const removed = new Set(items.map(item => item.id));
            return strokes.filter(item => !removed.has(item.id));
        }
        const present = new Set(strokes.map(item => item.id));
        const additions = items.filter(item => !present.has(item.id));
        return type === 'draw' ? [...strokes, ...additions] : [...additions, ...strokes];
    }

    function sameSurface(left, right) {
        return left.height === right.height && left.pattern === right.pattern &&
            left.strokes.length === right.strokes.length &&
            left.strokes.every((stroke, index) => stroke.id === right.strokes[index].id);
    }

    function create({ document, indexedDB, ResizeObserver, MutationObserver, devicePixelRatio }) {
        const store = createStore(indexedDB);
        const settings = { mode: 'all', color: 'black', width: 3, eraserWidth: 24, eraser: false };
        let activeWorkspace = null;
        let sequence = 0;
        const idPrefix = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        const newId = () => `${idPrefix}-${++sequence}`;
        const paperHeight = record => Math.min(MAX_PAPER_HEIGHT, Math.max(PAPER_HEIGHT, record.height || 0));
        const node = (tag, className) => {
            const element = document.createElement(tag);
            element.className = className;
            return element;
        };

        function surface({ key, host, scroll, type, refresh, failed, restoreScroll, history = { undo: [], redo: [] } }) {
            const canvas = node('canvas', 'daguan-ink-canvas');
            canvas.dataset.inkSurface = type;
            canvas.setAttribute('aria-hidden', 'true');
            host.append(canvas);
            const context = canvas.getContext('2d');
            const { undo, redo } = history;
            let record = DEFAULT_SURFACE;
            let loaded = false;
            let disposed = false;
            let enabled = type === 'paper';
            let writeSequence = 0;
            let pointer = null;
            let width = 0;
            let height = 0;
            let dark = false;

            function paint(stroke, from, to) {
                if (!context || width <= 0 || height <= 0) return;
                const toX = point => point.x * width;
                const toY = point => type === 'sketch' ? point.y * height : point.y;
                const ink = COLORS[stroke.color] || COLORS.black;
                const tint = dark ? ink.dark : ink.tint;
                const brushSize = stroke.width * (stroke.eraser ? 1 : (0.55 + 0.9 * (from.pressure + to.pressure) / 2));
                context.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over';
                context.strokeStyle = context.fillStyle = tint;
                context.lineWidth = brushSize;
                context.lineCap = 'round';
                context.lineJoin = 'round';
                context.beginPath();
                if (from.x === to.x && from.y === to.y) {
                    context.arc(toX(to), toY(to), brushSize / 2, 0, Math.PI * 2);
                    context.fill();
                } else {
                    context.moveTo(toX(from), toY(from));
                    context.lineTo(toX(to), toY(to));
                    context.stroke();
                }
            }

            function replay(stroke) {
                if (!stroke?.points?.length) return;
                paint(stroke, stroke.points[0], stroke.points[0]);
                for (let index = 1; index < stroke.points.length; index++) paint(stroke, stroke.points[index - 1], stroke.points[index]);
            }

            function redraw() {
                if (disposed) return;
                if (type === 'paper') {
                    host.style.height = `${paperHeight(record)}px`;
                    host.dataset.inkPattern = record.pattern || 'grid';
                }
                const nextWidth = host.clientWidth;
                const nextHeight = host.clientHeight;
                if (!context || !nextWidth || !nextHeight) return;
                width = nextWidth;
                height = nextHeight;
                const ratio = Math.min(devicePixelRatio() || 1, BITMAP_SIDE_LIMIT / width, BITMAP_SIDE_LIMIT / height);
                const bitmapWidth = Math.max(1, Math.floor(width * ratio));
                const bitmapHeight = Math.max(1, Math.floor(height * ratio));
                if (canvas.width !== bitmapWidth || canvas.height !== bitmapHeight) {
                    canvas.width = bitmapWidth;
                    canvas.height = bitmapHeight;
                }
                dark = document.defaultView.getComputedStyle(host).colorScheme === 'dark';
                context.setTransform(bitmapWidth / width, 0, 0, bitmapHeight / height, 0, 0);
                context.clearRect(0, 0, width, height);
                record.strokes.forEach(replay);
                if (pointer?.stroke) replay(pointer.stroke);
            }

            function change(apply, painted = false) {
                const previous = record;
                record = apply(record);
                if (!painted) redraw();
                refresh();
                const version = ++writeSequence;
                void store.access(key, previous, failed, apply).then(saved => {
                    if (disposed || version !== writeSequence) return;
                    const changed = !sameSurface(record, saved);
                    record = saved;
                    if (changed) redraw();
                    refresh();
                });
            }

            function edit(operation, reverse = false, painted = false) {
                change(current => ({ ...current, strokes: alterStrokes(current.strokes, operation, reverse) }), painted);
            }

            function remember(operation, painted = false) {
                undo.push(operation);
                if (undo.length > HISTORY_LIMIT) undo.shift();
                redo.length = 0;
                edit(operation, false, painted);
            }

            function sample(event, bounds) {
                const y = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
                return {
                    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
                    y: type === 'sketch' ? y / bounds.height : y,
                    pressure: event.pointerType === 'pen' && event.pressure > 0 ? event.pressure : 0.5
                };
            }

            function start(event) {
                if (!enabled || !loaded || pointer || event.button !== 0) return;
                if (settings.mode === 'pen' && event.pointerType !== 'pen') return;
                if (settings.mode === 'move') {
                    if (event.pointerType === 'touch' || !scroll) return;
                    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
                    canvas.dataset.inkDragging = '';
                } else {
                    const bounds = canvas.getBoundingClientRect();
                    if (!bounds.width || !bounds.height || !context) return;
                    const point = sample(event, bounds);
                    const stroke = { id: newId(), color: settings.color, width: settings.eraser ? settings.eraserWidth : settings.width, eraser: settings.eraser, points: [point] };
                    pointer = { id: event.pointerId, bounds, stroke };
                    paint(stroke, point, point);
                }
                event.preventDefault();
                try { canvas.setPointerCapture(event.pointerId); } catch { /* Released outside the window. */ }
            }

            function extend(event) {
                if (pointer?.id !== event.pointerId) return;
                if (!pointer.stroke) {
                    scroll.scrollLeft = pointer.left + pointer.x - event.clientX;
                    scroll.scrollTop = pointer.top + pointer.y - event.clientY;
                    return;
                }
                const batch = event.getCoalescedEvents?.() || [];
                const { stroke, bounds } = pointer;
                for (const nextEvent of batch.length ? batch : [event]) {
                    const last = stroke.points.at(-1);
                    const next = sample(nextEvent, bounds);
                    if (last.x === next.x && last.y === next.y) continue;
                    stroke.points.push(next);
                    paint(stroke, last, next);
                }
            }

            function finish(event) {
                if (!pointer || (event && pointer.id !== event.pointerId)) return;
                if (event?.type === 'pointerup' && pointer.stroke) extend(event);
                const { id, stroke } = pointer;
                pointer = null;
                delete canvas.dataset.inkDragging;
                if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
                if (stroke) remember({ type: 'draw', items: [stroke] }, true);
            }

            function preventStylusPan(event) {
                if (!enabled || settings.mode !== 'pen') return;
                if (Array.from(event.changedTouches).some(touch => touch.touchType === 'stylus')) event.preventDefault();
            }

            const resize = new ResizeObserver(redraw);
            resize.observe(host);
            canvas.addEventListener('pointerdown', start);
            canvas.addEventListener('pointermove', extend);
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, finish);
            canvas.addEventListener('touchstart', preventStylusPan, { passive: false });
            canvas.addEventListener('touchmove', preventStylusPan, { passive: false });
            canvas.addEventListener('contextmenu', event => { if (enabled) event.preventDefault(); });
            canvas.addEventListener('click', event => event.stopPropagation());

            void store.access(key, record, failed).then(saved => {
                if (disposed) return;
                record = saved;
                loaded = true;
                redraw();
                if (restoreScroll) scroll.scrollTop = restoreScroll;
                refresh();
            });

            return {
                redraw,
                tools(active = enabled) {
                    enabled = active;
                    if (!enabled) finish();
                    canvas.dataset.inkInput = enabled ? settings.mode : 'off';
                    canvas.dataset.inkTool = settings.eraser ? 'eraser' : 'pen';
                },
                ready() { return loaded; },
                state() {
                    return { undo: undo.length > 0, redo: redo.length > 0, clear: record.strokes.length > 0,
                        'undo-clear': undo.at(-1)?.type === 'clear', pattern: record.pattern, extend: paperHeight(record) < MAX_PAPER_HEIGHT };
                },
                action(action, value) {
                    if (!loaded) return;
                    if (action === 'undo' || action === 'undo-clear') {
                        if (action === 'undo-clear' && undo.at(-1)?.type !== 'clear') return;
                        const operation = undo.pop();
                        if (!operation) return;
                        redo.push(operation);
                        edit(operation, true);
                    } else if (action === 'redo') {
                        const operation = redo.pop();
                        if (!operation) return;
                        undo.push(operation);
                        edit(operation);
                    } else if (action === 'clear' && record.strokes.length) {
                        remember({ type: 'clear', items: record.strokes });
                    } else if (action === 'pattern') {
                        change(current => ({ ...current, pattern: value }));
                    } else if (action === 'extend') {
                        change(current => ({ ...current, height: Math.min(MAX_PAPER_HEIGHT, paperHeight(current) + EXTENSION) }));
                    }
                },
                destroy() {
                    finish();
                    disposed = true;
                    resize.disconnect();
                    canvas.remove();
                }
            };
        }

        function syncTools(container, activeSurface) {
            const state = activeSurface?.state() || {};
            container.querySelector('[data-ink-mode]').value = settings.mode;
            container.querySelector('[data-ink-size-label]').textContent = settings.eraser ? '橡皮直径' : '笔宽';
            const size = container.querySelector('input[type=range]');
            size.min = settings.eraser ? '8' : '1';
            size.max = settings.eraser ? '64' : '10';
            size.value = settings.eraser ? settings.eraserWidth : settings.width;
            for (const swatch of container.querySelectorAll('[data-ink-color]')) {
                swatch.setAttribute('aria-pressed', String(!settings.eraser && swatch.dataset.inkColor === settings.color));
            }
            container.querySelector('[data-ink-action=eraser]').setAttribute('aria-pressed', String(settings.eraser));
            for (const action of ['undo', 'redo', 'clear', 'undo-clear']) {
                const control = container.querySelector(`[data-ink-action=${action}]`);
                control.disabled = !state[action];
                if (action === 'undo-clear') control.hidden = !state[action];
            }
        }

        function mount({ root, questionId }) {
            if (!root || questionId == null || !ResizeObserver || !MutationObserver) return;
            const key = section => JSON.stringify([String(questionId), section]);
            const previous = activeWorkspace;
            if (previous?.root === root) return;
            const continuePaper = previous?.paperOpen() === true;
            const continueSketch = previous?.questionId === String(questionId) && previous.sketchOpen();
            previous?.destroy();
            const wrapper = root.querySelector('.question-wrapper');
            const actions = wrapper?.querySelector('.question-actions');
            const stem = wrapper?.querySelector('.question-stem');
            if (!actions || !stem || !root.parentNode) return;

            wrapper.classList.add('daguan-ink-ready');
            const questionActions = node('div', 'daguan-ink-actions');
            questionActions.innerHTML = button('sketch', '圈画', 'action-btn') + button('paper', '草稿纸', 'action-btn');
            actions.append(questionActions);
            const sketchButton = questionActions.querySelector('[data-ink-action=sketch]');
            const paperButton = questionActions.querySelector('[data-ink-action=paper]');
            sketchButton.setAttribute('aria-controls', 'daguan-sketch-tools');
            paperButton.setAttribute('aria-controls', 'daguan-focus-paper');

            const sketchBar = node('div', 'daguan-sketch-bar');
            sketchBar.id = 'daguan-sketch-tools';
            sketchBar.innerHTML = toolsMarkup(button('done', '完成', 'daguan-ink-button daguan-ink-primary'));
            const sketchHost = node('div', 'daguan-sketch-host');
            const failure = node('span', 'daguan-ink-error');
            failure.setAttribute('role', 'status');
            stem.before(sketchBar, failure, sketchHost);
            for (const element of wrapper.querySelectorAll(':scope > .question-stem, :scope > .question-image, :scope > .question-options')) {
                sketchHost.append(element);
            }

            const panel = node('aside', 'daguan-focus-paper');
            panel.id = 'daguan-focus-paper';
            panel.setAttribute('aria-labelledby', 'daguan-paper-title');
            panel.innerHTML = `
                <header class="daguan-paper-head"><h2 id="daguan-paper-title">演算草稿纸</h2>${button('close-paper', '关闭草稿纸')}</header>
                ${toolsMarkup()}
                <div class="daguan-paper-pages" role="group" aria-label="草稿纸翻页">
                    ${button('previous', '上一页')}<output class="daguan-paper-page-number" aria-live="polite">1 / 1 页</output>${button('next', '下一页')}${button('add', '新建页')}
                    <label><span class="sr-only">草稿纸底纹</span><select data-ink-pattern><option value="grid">网格</option><option value="lines">横线</option><option value="blank">空白</option></select></label>
                </div>
                <div class="daguan-paper-scroll">
                    <div class="daguan-paper-surface"></div>
                </div>
                <footer class="daguan-paper-foot">${button('extend', '向下延展草稿空间')}</footer>
            `;
            root.append(panel);
            const panelError = node('span', 'daguan-ink-error');
            panelError.setAttribute('role', 'status');
            panel.querySelector('.daguan-paper-head').after(panelError);
            const paperHost = panel.querySelector('.daguan-paper-surface');
            const viewport = panel.querySelector('.daguan-paper-scroll');
            const pageView = new Map();
            let sketchOpen = continueSketch;
            let paperOpen = continuePaper;
            let disposed = false;
            let paper = DEFAULT_PAPER;
            let paperInitialized = false;
            let paperLoading;
            let currentPage = '';
            let paperSurface;
            let paperWriteSequence = 0;

            function failed() {
                const message = '浏览器暂时无法保存笔迹，刷新后将丢失。';
                failure.textContent = message;
                panelError.textContent = message;
            }

            const sketch = surface({ key: key('sketch'), host: sketchHost, scroll: wrapper.closest('.question-content'), type: 'sketch', refresh, failed });

            function refresh() {
                if (disposed) return;
                sketchBar.hidden = !sketchOpen;
                sketchButton.setAttribute('aria-expanded', String(sketchOpen));
                sketchButton.classList.toggle('active', sketchOpen);
                sketchHost.classList.toggle('is-inking', sketchOpen);
                sketch.tools(sketchOpen);
                syncTools(sketchBar, sketch);
                panel.hidden = !paperOpen;
                paperButton.setAttribute('aria-expanded', String(paperOpen));
                paperButton.classList.toggle('active', paperOpen);
                paperSurface?.tools(paperOpen);
                syncTools(panel, paperSurface);
                const pageIndex = paper.pages.indexOf(paper.active);
                panel.querySelector('.daguan-paper-page-number').value = `${pageIndex + 1} / ${paper.pages.length} 页`;
                panel.querySelector('[data-ink-action=previous]').disabled = pageIndex <= 0;
                panel.querySelector('[data-ink-action=next]').disabled = pageIndex >= paper.pages.length - 1;
                panel.querySelector('[data-ink-action=add]').disabled = !paperInitialized;
                const pattern = panel.querySelector('[data-ink-pattern]');
                pattern.value = paperSurface?.state().pattern || 'grid';
                pattern.disabled = !paperSurface?.ready();
                panel.querySelector('[data-ink-action=extend]').disabled = !paperSurface?.ready() || !paperSurface.state().extend;
            }

            function loadPage() {
                if (currentPage !== paper.active) {
                    if (currentPage) pageView.get(currentPage).scrollTop = viewport.scrollTop;
                    paperSurface?.destroy();
                    currentPage = paper.active;
                    const view = pageView.get(currentPage) || { scrollTop: 0, history: { undo: [], redo: [] } };
                    pageView.set(currentPage, view);
                    paperSurface = surface({
                        key: key(`page-${currentPage}`), host: paperHost, scroll: viewport, type: 'paper',
                        refresh, failed, history: view.history, restoreScroll: view.scrollTop
                    });
                    paperSurface.redraw();
                    viewport.scrollTop = 0;
                } else {
                    paperSurface?.redraw();
                }
                refresh();
            }

            function openPaper() {
                paperOpen = true;
                refresh();
                if (paperInitialized) {
                    loadPage();
                    return;
                }
                paperLoading ??= store.access(key('paper'), DEFAULT_PAPER, failed).then(saved => {
                    if (disposed) return;
                    paper = saved;
                    paperInitialized = true;
                    if (paperOpen) loadPage();
                });
            }

            function switchPage(update) {
                const previousPaper = paper;
                paper = update(paper);
                loadPage();
                const version = ++paperWriteSequence;
                void store.access(key('paper'), previousPaper, failed, update).then(saved => {
                    if (disposed || version !== paperWriteSequence) return;
                    paper = saved;
                    if (paperOpen) loadPage();
                });
            }

            function finishSketch() {
                sketchOpen = false;
                refresh();
                sketchButton.focus({ preventScroll: true });
            }

            function closePaper() {
                paperOpen = false;
                refresh();
                paperButton.focus({ preventScroll: true });
            }

            questionActions.addEventListener('click', event => {
                const action = event.target.closest('[data-ink-action]')?.dataset.inkAction;
                if (action === 'sketch') {
                    if (sketchOpen) finishSketch();
                    else {
                        sketchOpen = true;
                        refresh();
                    }
                }
                if (action === 'paper') paperOpen ? closePaper() : openPaper();
            });

            function bindToolbar(container, getSurface) {
                container.addEventListener('click', event => {
                    const target = event.target.closest('button');
                    if (!target || target.disabled) return;
                    const { inkAction: action, inkColor: color } = target.dataset;
                    if (color) {
                        settings.color = color;
                        settings.eraser = false;
                    } else if (action === 'eraser') settings.eraser = !settings.eraser;
                    else if (action === 'done') finishSketch();
                    else if (action === 'close-paper') closePaper();
                    else if (action === 'add') {
                        const newPage = newId();
                        switchPage(current => ({ pages: [...current.pages, newPage], active: newPage }));
                    } else if (action === 'previous' || action === 'next') {
                        const destination = paper.pages[paper.pages.indexOf(paper.active) + (action === 'previous' ? -1 : 1)];
                        if (destination) switchPage(current => ({ ...current, active: destination }));
                    } else getSurface()?.action(action);
                    refresh();
                });
                container.addEventListener('input', event => {
                    const input = event.target;
                    if (input.matches('[data-ink-mode]')) settings.mode = input.value;
                    else if (input.matches('input[type=range]')) {
                        settings[settings.eraser ? 'eraserWidth' : 'width'] = Number(input.value);
                    } else if (input.matches('[data-ink-pattern]')) getSurface()?.action('pattern', input.value);
                    refresh();
                });
            }

            bindToolbar(sketchBar, () => sketch);
            bindToolbar(panel, () => paperSurface);
            root.addEventListener('keydown', event => {
                if (event.key !== 'Escape') return;
                if (paperOpen && panel.contains(event.target)) closePaper();
                else if (sketchOpen && sketchBar.contains(event.target)) finishSketch();
                else return;
                event.preventDefault();
                event.stopPropagation();
            });

            const mounted = new MutationObserver(() => { if (!root.isConnected) activeWorkspace?.root === root && activeWorkspace.destroy(); });
            mounted.observe(root.parentNode, { childList: true });
            const theme = new MutationObserver(() => {
                sketch.redraw();
                paperSurface?.redraw();
            });
            theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
            activeWorkspace = {
                root, questionId: String(questionId), paperOpen: () => paperOpen, sketchOpen: () => sketchOpen,
                destroy() {
                    disposed = true;
                    mounted.disconnect();
                    theme.disconnect();
                    sketch.destroy();
                    paperSurface?.destroy();
                    activeWorkspace = null;
                }
            };
            refresh();
            if (paperOpen) openPaper();
        }

        return { mount };
    }

    global.DaguanHandwriting = { create };
})(typeof window === 'undefined' ? globalThis : window);
