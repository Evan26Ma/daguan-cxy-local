(function (root) {
  'use strict';
  // Exam state deliberately never passes through the ordinary learning state store.
  root.DaguanExam = { create(deps = {}) {
    const request = deps.fetch || root.fetch.bind(root);
    const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const md = value => deps.renderMarkdown ? deps.renderMarkdown(String(value ?? '')) : esc(value);
    const notify = deps.notify || (() => {});
    const allowed = (show = true) => deps.privateAllowed ? deps.privateAllowed(show) : true;
    const confirm = deps.confirm || (message => root.confirm(message));
    const OPEN_KEY = 'daguan_exam_open_v1';
    const DRAFT_PREFIX = 'daguan_exam_draft_v1:';
    const PING_KEY = 'daguan_exam_changed_v1';
    const MAX_PHOTOS = 6, MAX_BYTES = 3 * 1024 * 1024;
    let tabId;
    try {
      tabId = sessionStorage.getItem('daguan_exam_tab_v1') || root.crypto.randomUUID();
      sessionStorage.setItem('daguan_exam_tab_v1', tabId);
    } catch { tabId = String(Date.now()) + Math.random().toString(36).slice(2); }
    let host, content, session = null, paper = null, papers = [], profiles = [], customPaper = null;
    let opened = false, mode = 'catalog', dirty = {}, locationDirty = false, editSerial = 0;
    let conflict = null, notice = '', syncState = 'saved', storageFailed = false;
    let clockOffset = 0, clockAnchor = null, saveTimer, tickTimer, pollTimer, previewTimer;
    let queue = Promise.resolve(), submitting = false, pendingSubmit = false, uploading = false;
    let pendingPhotos = [], photoUrls = new Map(), dbPromise, selectedProfile = '', uploadError = '';
    let previousFocus, previousInert = false, catalogEpoch = 0, lastSubmitAttempt = 0;
    let currentIndex = 0, view = 'all', cardExpanded = false;
    const marked = new Set();
    const qid = q => String(q.id);
    const emptyEntry = () => ({ choice: [], text: '', flagged: false, attachmentIds: [] });
    const entry = id => ({ ...emptyEntry(), ...(session?.answers?.[String(id)] || {}), ...(dirty[String(id)]?.value || {}) });
    const sessionUrl = suffix => `./api/exams/sessions/${encodeURIComponent(session.id)}${suffix || ''}`;
    const draftKey = id => `${DRAFT_PREFIX}${tabId}:${id}`;
    const resolvedPhotoSet = () => pendingPhotos;
    const serial = fn => { const result = queue.catch(() => {}).then(fn); queue = result.catch(() => {}); return result; };
    const hasEdits = () => Object.keys(dirty).length > 0 || locationDirty;
    const now = () => clockAnchor ? clockAnchor.server + (performance.now() - clockAnchor.local) : Date.now() + clockOffset;
    const remaining = () => Math.max(0, Number(session?.deadline || 0) - now());
    const frozen = () => session?.status !== 'active' || pendingSubmit || remaining() <= 0;
    const profileReady = profile => !!(profile?.model && profile?.baseUrl);
    const currentProfile = () => profiles.find(p => String(p.id) === String(selectedProfile));
    const kindLabel = kind => ({ choice: '选择题', fill: '填空题', essay: '解答题' })[kind] || '解答题';
    const basisLabel = value => ({ official: '原卷分值', ocr: '原卷分值', 'exam-2021': '现行试卷结构', mixed: '逐题核对', default: '默认分值', custom: '自定分值', 'ai-reference': '参考分值' })[value] || String(value || '参考分值');
    const clock = ms => { const total = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(total / 3600)).padStart(2, '0')}:${String(Math.floor(total / 60) % 60).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`; };
    const usedTime = () => Math.max(0, Math.min(Number(session?.submittedAt) || now(), Number(session?.deadline) || now()) - Number(session?.startedAt || now()));
    const answered = id => { const a = entry(id); return a.choice.length > 0 || !!a.text.trim() || a.attachmentIds.length > 0 || pendingPhotos.some(p => p.questionId === String(id)); };
    const answeredCount = () => (session?.questions || []).filter(q => answered(q.id)).length;

    function cleanSession(value) {
      if (!value) return value;
      const active = value.status === 'active';
      return { ...value, ...(active ? { grading: undefined } : {}), answers: value.answers || {}, attachments: value.attachments || [], questions: (value.questions || []).map(q => {
        const clean = { id: q.id, no: q.no, kind: q.kind, score: q.score, scoreBasis: q.scoreBasis, stem: q.stem, source: q.source,
          multiple: q.multiple === true || q.type === 'multiple_choice', options: (q.options || []).map((o, i) => typeof o === 'object' && o !== null ? { label: o.label || String.fromCharCode(65 + i), content_md: o.content_md ?? o.content ?? o.text ?? '' } : { label: String.fromCharCode(65 + i), content_md: String(o) }) };
        return active ? clean : { ...clean, answer: q.answer, explanation: q.explanation };
      }) };
    }

    async function api(url, options = {}) {
      const start = performance.now();
      const response = await request(url, { credentials: 'include', cache: 'no-store', ...options,
        ...(options.body ? { headers: { 'Content-Type': 'application/json', ...options.headers }, body: JSON.stringify(options.body) } : {}) });
      const data = await response.json().catch(() => ({}));
      const stamp = Number(data.serverTime || data.session?.serverTime) || Date.parse(response.headers?.get('Date') || '');
      if (Number.isFinite(stamp) && stamp > 0) {
        const midpoint = (start + performance.now()) / 2;
        clockAnchor = { server: stamp, local: midpoint };
        clockOffset = stamp + (performance.now() - midpoint) - Date.now();
      }
      if (!response.ok) { const error = new Error(typeof data.error === 'string' ? data.error : data.error?.message || data.message || `请求失败（${response.status}）`); error.status = response.status; error.data = data; throw error; }
      return data;
    }

    function readDraft(id) { try { return JSON.parse(localStorage.getItem(draftKey(id)) || 'null'); } catch { return null; } }
    function persist() {
      if (!session) return;
      try {
        localStorage.setItem(draftKey(session.id), JSON.stringify({ session: cleanSession(session), dirty, locationDirty, currentIndex, view, clockOffset, pendingSubmit, savedAt: Date.now() }));
        storageFailed = false;
      } catch { storageFailed = true; syncState = 'unsynced'; }
      updateStatus();
    }
    function ping() { try { localStorage.setItem(PING_KEY, JSON.stringify({ id: session.id, revision: session.revision, nonce: Math.random() })); } catch {} }
    function setPointer(value) { try { value ? sessionStorage.setItem(OPEN_KEY, value) : sessionStorage.removeItem(OPEN_KEY); } catch {} }
    function adopt(value, { reset = false } = {}) {
      session = cleanSession(value);
      if (reset) { dirty = {}; locationDirty = false; currentIndex = Number(session.currentIndex) || 0; view = session.view === 'single' ? 'single' : 'all'; }
      currentIndex = Math.min(Math.max(0, currentIndex), Math.max(0, session.questions.length - 1));
      syncState = hasEdits() ? 'unsynced' : 'saved';
      if (session.status !== 'active') { pendingSubmit = false; stopClock(); }
      setPointer(session.id);
      persist();
    }
    function updateStatus() {
      if (!host) return;
      const el = host.querySelector('[data-exam-sync]');
      if (!el) return;
      el.textContent = conflict ? '存在冲突 · 本机草稿已保留' : storageFailed ? '本机存储已满 · 尚未安全保存' : uploading ? '照片上传中…' : pendingPhotos.length ? `未同步 · ${pendingPhotos.length} 张照片待上传` : syncState === 'saving' ? '保存中…' : syncState === 'unsynced' ? '未同步 · 文字已保存在本机' : '已保存';
      el.dataset.state = conflict || storageFailed || pendingPhotos.length || syncState === 'unsynced' ? 'unsynced' : syncState;
    }
    function edit(id, change) {
      if (frozen() || conflict) return;
      dirty[String(id)] = { value: { ...entry(id), ...change }, serial: ++editSerial };
      syncState = 'unsynced'; persist(); updateCards();
      clearTimeout(saveTimer); saveTimer = setTimeout(() => { void flush(); }, 650);
    }
    function changeLocation(index = currentIndex, nextView = view) {
      currentIndex = Math.max(0, Math.min(session.questions.length - 1, Number(index) || 0)); view = nextView;
      locationDirty = true; persist();
      clearTimeout(saveTimer); saveTimer = setTimeout(() => { void flush(); }, 650);
    }
    function preserveUnsubmittedCopy() {
      if (!session || (!hasEdits() && !pendingPhotos.length)) return;
      try {
        localStorage.setItem(`${draftKey(session.id)}:submitted:${Date.now()}`, JSON.stringify({ dirty, currentIndex, view, pendingPhotoIds: pendingPhotos.map(photo => photo.id), preservedAt: Date.now() }));
        for (const photo of pendingPhotos) localStorage.setItem(`${draftKey(session.id)}:submitted-photo:${photo.id}`, '1');
      } catch { storageFailed = true; }
    }
    function adoptLocked(latest, message) {
      if (!latest) return false;
      preserveUnsubmittedCopy();
      dirty = {}; locationDirty = false; pendingSubmit = false; conflict = null;
      adopt(latest, { reset: true });
      notice = `${message} 未同步文字已另存为本机副本，不会覆盖已交卷答案。`;
      syncState = 'unsynced';
      if (opened) renderSession();
      return true;
    }
    async function handleConflict(error) {
      let latest = error.data?.error?.current || error.data?.current || error.data?.session;
      if (!latest) { try { latest = (await api(sessionUrl())).session; } catch {} }
      if (latest?.status !== 'active') return adoptLocked(latest, '考试已交卷。');
      conflict = { latest: cleanSession(latest), message: error.message };
      syncState = 'unsynced'; persist();
      if (opened) renderSession();
      return false;
    }
    async function performFlush() {
      clearTimeout(saveTimer);
      if (!session || session.status !== 'active' || conflict) return !conflict;
      if (!hasEdits()) return true;
      const sent = { ...dirty }, sentIndex = currentIndex, sentView = view;
      syncState = 'saving'; updateStatus();
      try {
        if (!allowed(false)) throw new Error('个人功能尚未解锁');
        const data = await api(sessionUrl(), { method: 'PATCH', body: { expectedRevision: session.revision,
          answers: Object.fromEntries(Object.entries(sent).map(([id, item]) => [id,
            { choice: item.value.choice, text: item.value.text, flagged: item.value.flagged === true, attachmentIds: item.value.attachmentIds }])),
          currentIndex: sentIndex, view: sentView } });
        for (const [id, item] of Object.entries(sent)) if (dirty[id]?.serial === item.serial) delete dirty[id];
        if (currentIndex === sentIndex && view === sentView) locationDirty = false;
        adopt(data.session); ping(); return true;
      } catch (error) {
        if (error.status === 409 || error.status === 410) return handleConflict(error);
        syncState = 'unsynced'; persist(); return false;
      }
    }
    const flush = () => serial(performFlush);

    function database() {
      if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
        const open = indexedDB.open('daguan_exam_photos_v1', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('photos', { keyPath: 'id' });
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      }).catch(error => { dbPromise = null; throw error; });
      return dbPromise;
    }
    async function photoStore(operation, value) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('photos', operation === 'getAll' ? 'readonly' : 'readwrite');
        const req = tx.objectStore('photos')[operation](...(value === undefined ? [] : [value]));
        tx.oncomplete = () => resolve(req.result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
      });
    }
    async function loadPhotos() {
      revokePhotos();
      try { pendingPhotos = (await photoStore('getAll')).filter(p => p.sessionId === session.id && p.tabId === tabId).sort((a, b) => a.order - b.order); }
      catch { pendingPhotos = []; uploadError = '浏览器无法保存照片草稿，请联网后再上传。'; }
    }
    function revokePhotos() { for (const url of photoUrls.values()) URL.revokeObjectURL(url); photoUrls.clear(); }
    function photoUrl(photo) { if (!photoUrls.has(photo.id)) photoUrls.set(photo.id, URL.createObjectURL(photo.blob)); return photoUrls.get(photo.id); }
    async function compressPhoto(file) {
      if (!/^image\/(jpeg|png|webp|gif|bmp)$/i.test(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 等照片文件。');
      if (file.size > 30 * 1024 * 1024) throw new Error('原图过大，请选择小于 30 MiB 的照片。');
      const url = URL.createObjectURL(file), image = new Image();
      try {
        await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('这张照片无法读取，请另存为 JPG 后重试。')); image.src = url; });
        let scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight)), quality = .88;
        for (let attempt = 0; attempt < 8; attempt++) {
          const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
          if (blob && blob.size <= MAX_BYTES) return blob;
          scale *= .8; quality = Math.max(.5, quality - .08);
        }
        throw new Error('照片压缩后仍超过 3 MiB，请裁剪后再上传。');
      } finally { URL.revokeObjectURL(url); }
    }
    const dataUrl = blob => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });
    async function addPhotos(id, files) {
      await flush();
      if (frozen() || conflict) return;
      const count = entry(id).attachmentIds.length + pendingPhotos.filter(p => p.questionId === String(id)).length;
      if (count + files.length > MAX_PHOTOS) { notify('每题最多保存 6 张照片。'); return; }
      uploadError = '';
      try {
        for (const file of files) {
          const blob = await compressPhoto(file);
          if (frozen()) throw new Error('考试时间已到，无法再添加照片。');
          const photo = { id: root.crypto.randomUUID(), tabId, sessionId: session.id, questionId: String(id), name: file.name.replace(/\.[^.]+$/, '') + '.jpg', blob, order: Date.now() + pendingPhotos.length };
          await photoStore('put', photo); pendingPhotos.push(photo);
        }
      } catch (error) { uploadError = error.message || '照片草稿保存失败。'; notify(uploadError); }
      persist(); if (opened) renderSession();
      await serial(uploadPhotos);
    }
    async function uploadPhotos() {
      if (!session || session.status !== 'active' || conflict || !pendingPhotos.length) return !pendingPhotos.length;
      if (!(await performFlush())) return false;
      uploading = true; updateStatus();
      try {
        while (pendingPhotos.length) {
          if (!allowed(false)) throw new Error('个人功能尚未解锁');
          const photo = pendingPhotos[0];
          const data = await api(sessionUrl('/attachments'), { method: 'POST', body: { questionId: photo.questionId, name: photo.name, dataUrl: await dataUrl(photo.blob) } });
          // The attachment route has already registered the id and advanced revision.
          if (dirty[photo.questionId]) {
            const ids = dirty[photo.questionId].value.attachmentIds;
            if (!ids.includes(data.attachment.id)) ids.push(data.attachment.id);
          }
          adopt(data.session); ping();
          await photoStore('delete', photo.id); pendingPhotos.shift();
          if (photoUrls.has(photo.id)) { URL.revokeObjectURL(photoUrls.get(photo.id)); photoUrls.delete(photo.id); }
        }
        uploadError = ''; return true;
      } catch (error) {
        if (error.status === 409) await handleConflict(error);
        else uploadError = `${error.message || '照片未能上传'}；照片草稿已保存在本机，可重试。`;
        return false;
      } finally { uploading = false; persist(); if (opened) renderSession(); }
    }

    function ensureHost() {
      if (host) return;
      host = document.createElement('section'); host.className = 'exam-mode'; host.id = 'daguan-exam';
      host.setAttribute('role', 'dialog'); host.setAttribute('aria-modal', 'true'); host.setAttribute('aria-label', '模拟考试'); host.tabIndex = -1; host.hidden = true;
      host.innerHTML = '<header class="exam-topbar"><strong>模拟考试</strong><span data-exam-sync role="status"></span><button type="button" class="exam-button" data-exam-action="exit">返回学习</button></header><div class="exam-content"></div>';
      content = host.querySelector('.exam-content'); document.body.append(host);
      host.addEventListener('click', event => { void handleClick(event).catch(error => { notice = error.message || '操作失败，请重试。'; notify(notice); if (session) renderSession(); }); });
      host.addEventListener('input', event => {
        const input = event.target;
        if (input.matches('[data-exam-text]')) {
          edit(input.dataset.examText, { text: input.value });
          clearTimeout(previewTimer); previewTimer = setTimeout(() => {
            const preview = input.closest('.exam-question')?.querySelector('.exam-text-preview');
            if (preview) preview.innerHTML = input.value ? md(input.value) : '<span class="exam-muted">输入后可预览文字与公式。</span>';
          }, 180);
        }
        if (input.matches('[data-exam-score]')) updatePreflightTotal();
        if (input.matches('[data-exam-filter]')) filterCatalog(input.value);
      });
      host.addEventListener('change', event => {
        const input = event.target;
        if (input.matches('[data-exam-photos]')) { const files = Array.from(input.files || []); input.value = ''; void addPhotos(input.dataset.examPhotos, files); }
        if (input.matches('[data-exam-profile]')) { selectedProfile = input.value; updateProfileHelp(); }
      });
      host.addEventListener('keydown', event => {
        // Native typing, button activation and dialog Escape remain available.
        event.stopPropagation();
        if (event.key === 'Tab') {
          const nodes = Array.from(host.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [tabindex="0"]')).filter(el => el.getClientRects().length);
          if (nodes.length && event.shiftKey && (document.activeElement === nodes[0] || document.activeElement === host)) { event.preventDefault(); nodes.at(-1).focus(); }
          else if (nodes.length && !event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
        }
      });
    }
    function show() {
      ensureHost();
      if (!opened) { previousFocus = document.activeElement; previousInert = !!document.getElementById('app')?.inert; }
      opened = true; host.hidden = false; document.body.classList.add('exam-open');
      const app = document.getElementById('app'); if (app) app.inert = true;
      host.focus({ preventScroll: true });
    }
    async function leave() {
      if (!opened) return true;
      if (uploading || submitting) { notify('正在保存，请稍候再返回。'); return false; }
      if (session?.status === 'active') await flush();
      persist(); setPointer(''); opened = false; catalogEpoch++;
      host.hidden = true; document.body.classList.remove('exam-open');
      const app = document.getElementById('app'); if (app) app.inert = previousInert;
      clearInterval(tickTimer); clearTimeout(pollTimer); clearTimeout(saveTimer);
      previousFocus?.isConnected && previousFocus.focus?.({ preventScroll: true });
      deps.onExit?.(); return true;
    }
    async function loadProfiles() {
      if (!allowed(false)) { profiles = []; return; }
      try { profiles = (await api('./api/ai/profiles')).profiles || []; }
      catch { profiles = []; }
    }
    function profileOptions() {
      return '<option value="">稍后选择模型</option>' + profiles.map(p => `<option value="${esc(p.id)}" ${String(p.id) === String(selectedProfile) ? 'selected' : ''} ${profileReady(p) ? '' : 'disabled'}>${esc(p.name)}${p.model ? ` · ${esc(p.model)}` : '（未配置模型）'}${p.baseUrl ? '' : '（未配置 API 地址）'}</option>`).join('');
    }
    function profileControls() {
      return `<div class="exam-profile"><label>批改模型<select data-exam-profile>${profileOptions()}</select></label><div class="exam-actions"><button type="button" class="exam-button" data-exam-action="profiles">刷新模型</button><button type="button" class="exam-button" data-exam-action="settings">配置模型</button></div><p class="exam-muted" data-exam-profile-help></p></div>`;
    }
    function updateProfileHelp() {
      const el = host?.querySelector('[data-exam-profile-help]'); if (!el) return;
      const p = currentProfile(); const hasPhotos = session ? (session.attachments?.length || pendingPhotos.length) : false;
      el.textContent = !p ? '可以先考试，交卷后再选模型或稍后批改。' : p.capabilities?.vision !== 'passed' ? '题干或手写照片需要识图批改；请先让所选模型通过识图测试，也可以先保存考试。' : '交卷后使用所选模型批改；参考估分可手动复核。';
    }
    async function loadPapers() { papers = (await api('./api/exams/papers')).papers || []; return papers; }
    async function open(paperId, custom = null) {
      if (!allowed()) return false;
      if (opened && session?.status === 'active' && mode === 'session') return true;
      show(); session = null; conflict = null; dirty = {}; pendingPhotos = []; notice = ''; mode = 'catalog';
      clearInterval(tickTimer); clearTimeout(pollTimer); const epoch = ++catalogEpoch;
      content.innerHTML = '<div class="exam-intro"><h1>模拟考试</h1><p role="status">正在读取完整套卷…</p></div>';
      try {
        const [list, history] = await Promise.all([loadPapers(), api('./api/exams/sessions'), loadProfiles()]);
        if (!opened || epoch !== catalogEpoch) return false;
        selectedProfile = String(deps.getPreferredProfileId?.() || ''); if (!profileReady(currentProfile())) selectedProfile = '';
        if (custom) { await showPreflight(null, custom); return true; }
        if (paperId) return showPreflight(paperId);
        renderCatalog(list, history.sessions || []); return true;
      } catch (error) { if (opened) content.innerHTML = `<div class="exam-intro"><h1>模拟考试</h1><p role="alert">${esc(error.message)}</p><button type="button" class="exam-button" data-exam-action="catalog">重新读取</button></div>`; return false; }
    }
    function renderCatalog(list, history) {
      mode = 'catalog';
      const ranked = [...list].sort((left, right) => {
        const rank = item => /李林/.test(item.title) ? 0 : String(item.id).startsWith('mock:') ? 1 : 2;
        return rank(left) - rank(right);
      });
      content.innerHTML = `<div class="exam-intro"><h1>给自己一场完整的考试</h1><p>按原卷顺序作答。计时开始后，整卷与单题视图共用同一份作答。</p><label class="exam-filter">筛选套卷<input type="search" data-exam-filter placeholder="输入卷名，例如 李林 或 2024"></label><div class="exam-paper-list">${ranked.map(p => `<article class="exam-paper-row" data-exam-title="${esc(p.title)}"><div><h2>${esc(p.title)}</h2><p>${esc(p.questionCount)} 题 / ${esc(p.totalScore)} 分 <span class="exam-muted">${esc(basisLabel(p.scoreBasis))}</span></p></div><button type="button" class="exam-button exam-primary" data-exam-action="paper" data-id="${esc(p.id)}">开始模拟考试</button></article>`).join('') || '<p>当前没有可用的完整套卷。</p>'}<p class="exam-muted" data-exam-filter-empty hidden>没有匹配的完整套卷。</p></div>${history.length ? `<h2 class="exam-history-title">我的考试</h2><div class="exam-paper-list">${history.map(s => `<article class="exam-paper-row"><div><h3>${esc(s.title)}</h3><p>${s.status === 'active' ? '考试进行中' : '已交卷'}${s.startedAt ? ` / ${esc(new Date(s.startedAt).toLocaleString())}` : ''}</p></div><button type="button" class="exam-button" data-exam-action="resume" data-id="${esc(s.id)}">${s.status === 'active' ? '继续作答' : '查看结果'}</button></article>`).join('')}</div>` : ''}</div>`;
      updateStatus();
    }
    function filterCatalog(query) {
      const needle = String(query || '').trim().toLowerCase();
      let visible = 0;
      host.querySelectorAll('[data-exam-title]').forEach(row => {
        const match = !needle || row.dataset.examTitle.toLowerCase().includes(needle);
        row.hidden = !match;
        if (match) visible++;
      });
      const empty = host.querySelector('[data-exam-filter-empty]');
      if (empty) empty.hidden = visible > 0;
    }
    async function showPreflight(id, custom = null) {
      const data = custom ? { paper: custom.paper } : await api(`./api/exams/papers/${encodeURIComponent(id)}`);
      paper = data.paper;
      customPaper = custom ? { title: custom.title, questionIds: custom.questionIds, bankId: paper.bankId } : null;
      mode = 'preflight';
      content.innerHTML = `<div class="exam-intro exam-preflight"><button type="button" class="exam-button" data-exam-action="catalog">全部套卷</button><h1>${esc(paper.title)}</h1><p>完整模拟考试，共 ${paper.questions.length} 题。开考前可调整用时和每题分值。</p><div class="exam-preflight-layout"><section><h2>考试设置</h2><label class="exam-duration">考试时长（分钟）<input type="number" data-exam-duration min="1" max="720" step="1" value="${Number(paper.durationMinutes) || 180}" required></label><p class="exam-muted">计时会持续到交卷，刷新或离开页面不会暂停。</p><details class="exam-score-details"><summary>调整每题分值 <strong data-exam-total></strong></summary><div class="exam-score-grid">${paper.questions.map(q => `<label>第 ${esc(q.no ?? paper.questions.indexOf(q) + 1)} 题 <small>${kindLabel(q.kind)}</small><input type="number" data-exam-score="${esc(q.id)}" aria-label="第 ${esc(q.no ?? paper.questions.indexOf(q) + 1)} 题分值" min="0" max="100" step="0.01" value="${Number(q.score) || 0}" required><small>${esc(basisLabel(q.scoreBasis || paper.scoreBasis))}</small></label>`).join('')}</div></details></section><section><h2>交卷后批改</h2>${profileControls()}<p class="exam-muted">照片先保存到服务器再随试卷提交。每题可附 6 张，自动压缩至每张不超过 3 MiB。</p></section></div><div class="exam-preflight-foot"><p>考试期间只显示题目和你的作答，答案与解析在交卷后开放。</p><button type="button" class="exam-button exam-primary" data-exam-action="start">开始计时并作答</button></div></div>`;
      updatePreflightTotal(); updateProfileHelp();
    }
    function updatePreflightTotal() { const el = host?.querySelector('[data-exam-total]'); if (el) el.textContent = `共 ${Array.from(host.querySelectorAll('[data-exam-score]')).reduce((n, input) => n + (Number(input.value) || 0), 0)} 分`; }
    async function start() {
      if (!allowed() || !paper) return;
      const durationInput = host.querySelector('[data-exam-duration]'), scoreInputs = Array.from(host.querySelectorAll('[data-exam-score]'));
      if (![durationInput, ...scoreInputs].every(input => input.reportValidity())) return;
      const button = host.querySelector('[data-exam-action="start"]'); button.disabled = true;
      try {
        const data = await api('./api/exams/sessions', { method: 'POST', body: { paperId: paper.id, custom: customPaper || undefined, durationMinutes: Number(durationInput.value), scores: Object.fromEntries(scoreInputs.map(input => [input.dataset.examScore, Number(input.value)])), profileId: selectedProfile } });
        conflict = null; pendingPhotos = []; notice = ''; pendingSubmit = false; adopt(data.session, { reset: true }); mode = 'session'; renderSession(); startClock();
      } finally { if (button.isConnected) button.disabled = false; }
    }
    async function resume(id) {
      if (!allowed()) return false;
      show(); const epoch = ++catalogEpoch; mode = 'session'; notice = ''; conflict = null;
      clearInterval(tickTimer); clearTimeout(pollTimer); clearTimeout(saveTimer);
      content.innerHTML = '<div class="exam-intro"><p role="status">正在恢复试卷与计时…</p></div>';
      const draft = readDraft(id);
      let remote;
      try { remote = (await api(`./api/exams/sessions/${encodeURIComponent(id)}`)).session; }
      catch (error) {
        if (!draft?.session || [401, 403, 404].includes(error.status)) { content.innerHTML = `<div class="exam-intro"><p role="alert">${esc(error.message)}</p><button type="button" class="exam-button" data-exam-action="resume" data-id="${esc(id)}">重试恢复</button></div>`; return false; }
        remote = draft.session; clockOffset = Number(draft.clockOffset) || 0; clockAnchor = null;
        notice = '当前离线，已恢复本机文字与照片草稿；联网后继续同步。'; syncState = 'unsynced';
      }
      if (!opened || epoch !== catalogEpoch) return false;
      session = cleanSession(remote); dirty = draft?.dirty || {}; locationDirty = draft?.locationDirty || false;
      currentIndex = Number(draft?.currentIndex ?? remote.currentIndex) || 0; view = (draft?.view || remote.view) === 'single' ? 'single' : 'all'; pendingSubmit = draft?.pendingSubmit === true;
      if (draft && hasEdits() && Number(draft.session.revision) !== Number(remote.revision)) conflict = { latest: cleanSession(remote), message: '服务器试卷已由其他窗口更新。本机未同步作答已保留，请核对后载入服务器版本。' };
      if (remote.status !== 'active') { pendingSubmit = false; if (hasEdits()) notice = '此卷已交卷；本机未同步文字草稿仍保留，可在冲突内容中查看。'; }
      await loadPhotos(); await loadProfiles(); selectedProfile = String(remote.profileId || deps.getPreferredProfileId?.() || ''); if (!profileReady(currentProfile())) selectedProfile = '';
      setPointer(session.id); syncState = hasEdits() || pendingPhotos.length ? 'unsynced' : syncState === 'unsynced' ? 'unsynced' : 'saved'; persist(); renderSession();
      if (session.status === 'active') { startClock(); if (!conflict) { void flush(); void serial(uploadPhotos); } }
      else schedulePoll();
      return true;
    }
    async function restore() { let id; try { id = sessionStorage.getItem(OPEN_KEY); } catch {} return id && allowed(false) ? resume(id) : false; }

    function conflictMarkup() {
      if (!conflict) return '';
      const local = Object.entries(dirty).map(([id, d]) => `<section><h3>题号 ${esc(id)}</h3><p>${esc(d.value.choice.join('、'))}</p><pre>${esc(d.value.text)}</pre><p>${d.value.attachmentIds.length} 张已上传照片</p></section>`).join('');
      return `<aside class="exam-conflict" role="alert"><h2>另一窗口更新了试卷</h2><p>${esc(conflict.message || '本机草稿未覆盖服务器作答。')}</p><details><summary>查看本机未同步内容</summary>${local || '<p>仅阅读位置有变化。</p>'}</details><button type="button" class="exam-button" data-exam-action="resolve">保留本机备份，载入服务器作答</button></aside>`;
    }
    function renderSession() {
      if (!opened || !session) return;
      mode = 'session';
      if (session.status !== 'active') { renderResults(); return; }
      const disabled = frozen() || !!conflict;
      content.innerHTML = `<div class="exam-workspace"><div class="exam-reading"><header class="exam-paper-heading"><p>模拟试卷</p><h1>${esc(session.title)}</h1><div>${session.questions.length} 题 / ${session.questions.reduce((n, q) => n + Number(q.score || 0), 0)} 分 / ${esc(session.durationMinutes)} 分钟</div></header>${notice ? `<p class="exam-notice" role="status">${esc(notice)}</p>` : ''}${pendingSubmit ? '<p class="exam-notice" role="status">交卷处理中；未同步内容保存在本机，联网后继续提交。</p>' : ''}${conflictMarkup()}<div class="exam-view-bar" role="group" aria-label="试卷视图"><button type="button" class="exam-button" data-exam-action="view" data-view="all" aria-pressed="${view === 'all'}">整卷作答</button><button type="button" class="exam-button" data-exam-action="view" data-view="single" aria-pressed="${view === 'single'}">单题作答</button></div><div class="exam-sheet">${(view === 'all' ? session.questions : [session.questions[currentIndex]]).filter(Boolean).map(q => questionMarkup(q, disabled)).join('')}</div>${view === 'single' ? `<nav class="exam-single-nav" aria-label="题目翻页"><button type="button" class="exam-button" data-exam-action="jump" data-index="${currentIndex - 1}" ${currentIndex === 0 ? 'disabled' : ''}>上一题</button><span>第 ${currentIndex + 1} / ${session.questions.length} 题</span><button type="button" class="exam-button" data-exam-action="jump" data-index="${currentIndex + 1}" ${currentIndex >= session.questions.length - 1 ? 'disabled' : ''}>下一题</button></nav>` : ''}</div><aside class="exam-rail" aria-label="计时与答题卡"><div class="exam-time"><span>剩余时间</span><strong data-exam-clock aria-label="剩余考试时间">${clock(remaining())}</strong><span data-exam-count>${answeredCount()} / ${session.questions.length} 题已答</span></div><button type="button" class="exam-button exam-card-toggle" data-exam-action="card" aria-expanded="${cardExpanded}">答题卡</button><div class="exam-card-panel" data-expanded="${cardExpanded}"><h2>答题卡</h2><div class="exam-card-legend"><span>未答</span><span class="is-done">已答</span><span class="is-flagged">待检查</span></div><nav class="exam-card-grid" aria-label="按题号定位">${session.questions.map((q, i) => cardMarkup(q, i)).join('')}</nav><p class="exam-muted">标记待检查不会影响作答。</p></div><button type="button" class="exam-button exam-primary exam-submit" data-exam-action="submit" ${submitting || pendingSubmit || conflict || uploading ? 'disabled' : ''}>交卷</button><p class="exam-save-note">自动保存。离线时文字和待上传照片留在本机。</p></aside></div>`;
      enhanceImages(); updateStatus(); updateClock();
    }
    function cardMarkup(q, i) {
      const a = entry(q.id), done = answered(q.id);
      return `<button type="button" class="exam-card${done ? ' is-done' : ''}${a.flagged ? ' is-flagged' : ''}${currentIndex === i ? ' is-current' : ''}" data-exam-action="jump" data-index="${i}" aria-label="第 ${esc(q.no ?? i + 1)} 题，${done ? '已答' : '未答'}${a.flagged ? '，待检查' : ''}" ${currentIndex === i ? 'aria-current="true"' : ''}>${esc(q.no ?? i + 1)}${a.flagged ? '<span aria-hidden="true">*</span>' : ''}</button>`;
    }
    function updateCards() {
      if (!session || !host) return;
      const grid = host.querySelector('.exam-card-grid'); if (grid) grid.innerHTML = session.questions.map((q, i) => cardMarkup(q, i)).join('');
      const count = host.querySelector('[data-exam-count]'); if (count) count.textContent = `${answeredCount()} / ${session.questions.length} 题已答`;
    }
    function questionMarkup(q, disabled) {
      const a = entry(q.id), id = qid(q), index = session.questions.indexOf(q);
      return `<article class="exam-question" data-exam-question="${esc(id)}" id="exam-q-${index}"><header><h2><span class="exam-number">${esc(q.no ?? index + 1)}</span> ${kindLabel(q.kind)} <small>${esc(q.score)} 分</small></h2><button type="button" class="exam-button exam-flag" data-exam-action="flag" data-id="${esc(id)}" aria-pressed="${a.flagged}" ${disabled ? 'disabled' : ''}>${a.flagged ? '取消待检查' : '标记待检查'}</button></header><div class="exam-stem">${md(q.stem)}</div>${q.source ? `<p class="exam-source">${esc(q.source)}</p>` : ''}${q.kind === 'choice' ? `<div class="exam-choices" role="${q.multiple ? 'group' : 'radiogroup'}" aria-label="第 ${esc(q.no ?? index + 1)} 题选项">${q.options.map((o, i) => `<button type="button" class="exam-choice${a.choice.includes(String(o.label)) ? ' is-selected' : ''}" role="${q.multiple ? 'checkbox' : 'radio'}" aria-checked="${a.choice.includes(String(o.label))}" data-exam-action="choice" data-id="${esc(id)}" data-label="${esc(o.label)}" ${disabled ? 'disabled' : ''}><span>${esc(o.label || String.fromCharCode(65 + i))}</span>${/^见题图/.test(String(o.content_md || '').trim()) ? '' : `<div>${md(o.content_md)}</div>`}</button>`).join('')}</div>` : `<label class="exam-text-label">${q.kind === 'fill' ? '填写答案（支持 LaTeX）' : '写下解题过程（支持 LaTeX）'}<textarea rows="${q.kind === 'fill' ? 3 : 7}" data-exam-text="${esc(id)}" maxlength="20000" placeholder="公式可写成 $x^2$ 或 $$...$$" ${disabled ? 'disabled' : ''}>${esc(a.text)}</textarea></label><details class="exam-preview"><summary>文字与公式预览</summary><div class="exam-text-preview">${a.text ? md(a.text) : '<span class="exam-muted">输入后可预览文字与公式。</span>'}</div></details>${q.kind === 'essay' ? photosMarkup(q, disabled) : ''}`}</article>`;
    }
    function safePhotoUrl(url) {
      try { const resolved = new URL(deps.assetUrl ? deps.assetUrl(String(url || '')) : String(url || ''), location.href); return ['http:', 'https:', 'blob:'].includes(resolved.protocol) && resolved.origin === location.origin ? resolved.href : ''; } catch { return ''; }
    }
    function photosMarkup(q, disabled, result = false) {
      const id = qid(q), ids = entry(id).attachmentIds;
      const photos = ids.map(aid => session.attachments.find(a => String(a.id) === String(aid))).filter(Boolean);
      const pending = pendingPhotos.filter(p => p.questionId === id);
      return `<section class="exam-photos"><h3>手写照片${result ? '' : ` <small>${photos.length + pending.length} / ${MAX_PHOTOS}</small>`}</h3><div class="exam-photo-grid">${photos.map((p, i) => `<figure><img src="${esc(safePhotoUrl(p.url))}" alt="手写作答第 ${i + 1} 张" loading="lazy"><figcaption>${esc(p.name || `照片 ${i + 1}`)}</figcaption>${result ? '' : `<div class="exam-photo-actions"><button type="button" class="exam-button" data-exam-action="photo-move" data-id="${esc(id)}" data-photo="${esc(p.id)}" data-step="-1" aria-label="照片 ${i + 1} 前移" ${disabled || i === 0 ? 'disabled' : ''}>前移</button><button type="button" class="exam-button" data-exam-action="photo-move" data-id="${esc(id)}" data-photo="${esc(p.id)}" data-step="1" aria-label="照片 ${i + 1} 后移" ${disabled || i === photos.length - 1 ? 'disabled' : ''}>后移</button><button type="button" class="exam-button" data-exam-action="photo-delete" data-id="${esc(id)}" data-photo="${esc(p.id)}" aria-label="删除照片 ${i + 1}" ${disabled ? 'disabled' : ''}>删除</button></div>`}</figure>`).join('')}${pending.map((p, i) => `<figure><img src="${esc(photoUrl(p))}" alt="待上传手写照片 ${i + 1}"><figcaption>${esc(p.name)} <strong>未同步</strong></figcaption>${result ? '' : `<button type="button" class="exam-button" data-exam-action="pending-delete" data-photo="${esc(p.id)}" ${uploading ? 'disabled' : ''}>删除待上传照片</button>`}</figure>`).join('')}</div>${result ? '' : `<label class="exam-upload${disabled || photos.length + pending.length >= MAX_PHOTOS ? ' is-disabled' : ''}">添加手写照片<input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp" multiple data-exam-photos="${esc(id)}" ${disabled || photos.length + pending.length >= MAX_PHOTOS ? 'disabled' : ''}></label><p class="exam-muted">每题最多 6 张；压缩后每张不超过 3 MiB。点击照片可放大。</p>${uploadError ? `<p class="exam-notice" role="status">${esc(uploadError)}</p>` : ''}${pending.length ? '<button type="button" class="exam-button" data-exam-action="upload">重试上传</button>' : ''}`}</section>`;
    }
    function enhanceImages() { host.querySelectorAll('.exam-stem img, .exam-photos img, .exam-result-body img, .exam-text-preview img').forEach(img => { img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', `${img.alt || '题目图片'}，点击放大`); img.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openImage(img); } }); }); }
    function openImage(image) {
      if (deps.openImage) { deps.openImage(image); return; }
      let dialog = document.getElementById('exam-image-zoom');
      if (!dialog) {
        dialog = document.createElement('dialog'); dialog.id = 'exam-image-zoom'; dialog.className = 'exam-image-zoom';
        dialog.innerHTML = '<button type="button" class="exam-button">关闭图片</button><img alt="放大的题目或手写照片">';
        dialog.querySelector('button').onclick = () => dialog.close(); dialog.addEventListener('keydown', e => e.stopPropagation());
        dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); }); document.body.append(dialog);
      }
      dialog.querySelector('img').src = image.currentSrc || image.src; dialog.showModal();
    }
    function startClock() { clearInterval(tickTimer); tickTimer = setInterval(updateClock, 1000); updateClock(); }
    function stopClock() { clearInterval(tickTimer); clearTimeout(saveTimer); }
    function updateClock() {
      if (!session || session.status !== 'active') return;
      const el = host?.querySelector('[data-exam-clock]'); if (el) { el.textContent = clock(remaining()); el.classList.toggle('is-urgent', remaining() < 5 * 60 * 1000); }
      if (remaining() <= 0 && !submitting && Date.now() - lastSubmitAttempt > 10000) { void submit(true); }
    }
    async function submit(automatic = false) {
      if (!session || session.status !== 'active' || submitting || conflict) return;
      const blanks = session.questions.length - answeredCount();
      if (!automatic && !confirm(blanks ? `还有 ${blanks} 题未作答，确定交卷吗？交卷后不能继续作答。` : '确定交卷吗？交卷后不能继续作答。')) return;
      if (!allowed()) return;
      submitting = true; lastSubmitAttempt = Date.now(); if (automatic) pendingSubmit = true;
      persist();
      try {
        await serial(async () => {
          if (!(await uploadPhotos()) || !(await performFlush())) {
            if (session?.status !== 'active') return;
            throw new Error('仍有未同步内容，已保存在本机。请联网后继续交卷。');
          }
          if (session?.status !== 'active') return;
          const data = await api(sessionUrl('/submit'), { method: 'POST', body: { expectedRevision: session.revision } });
          dirty = {}; locationDirty = false; pendingSubmit = false; adopt(data.session); ping(); renderSession();
        });
        if (session.status !== 'active' && selectedProfile && profileReady(currentProfile())) await grade();
      } catch (error) {
        if (error.status === 409) await handleConflict(error);
        else { syncState = 'unsynced'; notice = error.message || '交卷尚未同步，请联网后重试。'; if (automatic) pendingSubmit = true; }
      } finally { submitting = false; persist(); if (opened) renderSession(); }
    }

    function renderResults() {
      const grading = session.grading || {}, results = grading.results || {};
      const done = session.questions.filter(q => { const r = results[qid(q)]; return r && (r.manualScore != null || (['completed', 'needs_review'].includes(r.status) && r.score != null)); });
      const review = session.questions.filter(q => results[qid(q)]?.needsReview || results[qid(q)]?.status === 'needs_review');
      const totalScore = done.reduce((n, q) => n + Number(results[qid(q)].manualScore ?? results[qid(q)].score ?? 0), 0);
      content.innerHTML = `<div class="exam-results"><header class="exam-paper-heading"><p>考试结果</p><h1>${esc(session.title)}</h1><div class="exam-result-score"><strong>${totalScore}</strong><span>/ ${session.questions.reduce((n, q) => n + Number(q.score || 0), 0)} 分${done.length < session.questions.length ? '（当前已评分）' : ''}</span></div></header><dl class="exam-result-metrics"><div><dt>总用时</dt><dd>${clock(usedTime())}</dd></div><div><dt>已作答</dt><dd>${answeredCount()} / ${session.questions.length}</dd></div><div><dt>已评分</dt><dd>${done.length}</dd></div><div><dt>待评</dt><dd>${session.questions.length - done.length}</dd></div><div><dt>待复核</dt><dd>${review.length}</dd></div></dl>${notice ? `<p class="exam-notice" role="status">${esc(notice)}</p>` : ''}${conflictMarkup()}<section class="exam-grading" aria-label="试卷批改"><h2>${({ running: '正在批改', completed: '批改完成', partial: '部分题目待重试', cancelled: '已停止批改' })[grading.status] || '选择模型后批改'}</h2><p role="status">${grading.status === 'running' ? `已处理 ${Number(grading.completed) || 0} / ${Number(grading.total) || session.questions.length} 题，关闭页面后仍会继续。` : '参考估分可逐题复核，手动调分会保留评语。'}</p>${grading.error ? `<p class="exam-notice">${esc(grading.error)}</p>` : ''}${profileControls()}<div class="exam-actions">${grading.status === 'running' ? '<button type="button" class="exam-button" data-exam-action="cancel-grade">停止批改</button>' : `<button type="button" class="exam-button exam-primary" data-exam-action="grade">${['partial', 'cancelled'].includes(grading.status) ? '重试未完成题目' : grading.status === 'completed' ? '重新批改' : '开始批改'}</button><button type="button" class="exam-button" data-exam-action="later">稍后批改</button>`}<button type="button" class="exam-button" data-exam-action="mark">将勾选题加入错题</button><span data-exam-mark-status role="status"></span></div></section><div class="exam-sheet">${session.questions.map(q => resultMarkup(q, results[qid(q)])).join('')}</div><button type="button" class="exam-button" data-exam-action="catalog">返回全部考试</button></div>`;
      enhanceImages(); updateStatus(); updateProfileHelp(); schedulePoll();
    }
    function masteryMarkup(id) {
      if (!deps.setMastery) return '';
      const selected = deps.getMastery?.(id) || 'not_started';
      const choices = [
        ['not_started', '未开始'], ['not_known', '不会'],
        ['needs_practice', '不熟练'], ['mastered', '已掌握'],
      ];
      return `<div class="exam-actions" role="group" aria-label="评估掌握程度" data-exam-mastery><span>掌握程度</span>${choices.map(([value, label]) => `<button class="exam-button" type="button" data-exam-action="mastery" data-id="${esc(id)}" data-mastery="${value}" aria-pressed="${value === selected}">${label}</button>`).join('')}<span role="status"></span></div>`;
    }

    function resultMarkup(q, r) {
      const a = entry(q.id), id = qid(q), number = q.no ?? session.questions.indexOf(q) + 1;
      const score = r?.manualScore ?? r?.score;
      const reference = r?.referenceAnswer || (/答案|过程|解答/.test(q.answer || '') && q.explanation ? '' : q.answer);
      const aiReference = r?.basis === 'ai-reference';
      return `<article class="exam-question exam-result-question" data-exam-question="${esc(id)}"><header><h2><span class="exam-number">${esc(number)}</span> ${kindLabel(q.kind)} <small>${esc(q.score)} 分</small></h2><label class="exam-mark"><input type="checkbox" data-exam-mark="${esc(id)}" ${marked.has(id) ? 'checked' : ''}> 加入错题</label></header><div class="exam-stem">${md(q.stem)}</div>${q.options.length ? `<div class="exam-result-options">${q.options.map(o => `<div><strong>${esc(o.label)}</strong> ${md(o.content_md)}</div>`).join('')}</div>` : ''}<div class="exam-result-body"><section><h3>我的作答</h3>${a.choice.length ? `<p>${esc(a.choice.join('、'))}</p>` : ''}${a.text ? md(a.text) : !a.choice.length && !a.attachmentIds.length ? '<p class="exam-muted">未作答</p>' : ''}${a.attachmentIds.length || pendingPhotos.some(p => p.questionId === id) ? photosMarkup(q, true, true) : ''}</section><section><h3>${aiReference ? 'AI 参考估分' : '参考答案'}</h3>${aiReference ? '<p class="exam-muted">本题缺少原卷答案，以下参考与估分需要复核。</p>' : ''}${reference ? md(reference) : '<p class="exam-muted">暂无参考答案，等待批改或人工复核。</p>'}</section><section><h3>原解析</h3>${q.explanation ? md(q.explanation) : '<p class="exam-muted">题库未提供原解析。</p>'}</section><section><h3>评分理由 <span class="exam-points">${score != null ? `${esc(score)} / ${esc(q.score)} 分` : '待评'}</span></h3>${r?.feedback ? md(r.feedback) : '<p class="exam-muted">等待批改。</p>'}${r?.error ? `<p class="exam-notice">${esc(r.error)}</p>` : ''}${r?.needsReview || r?.status === 'needs_review' ? '<p class="exam-notice">需要人工复核。</p>' : ''}${r?.manualComment ? `<p>人工评语：${esc(r.manualComment)}</p>` : ''}</section></div>${masteryMarkup(id)}<details class="exam-manual"><summary>手动调分与评语</summary><form data-exam-manual="${esc(id)}"><label>分数<input type="number" name="score" min="0" max="${Number(q.score) || 0}" step="0.5" value="${score != null ? Number(score) : ''}" required></label><label>评语<textarea name="comment" rows="2" maxlength="10000">${esc(r?.manualComment || '')}</textarea></label><button type="button" class="exam-button" data-exam-action="manual-score" data-id="${esc(id)}">保存调分</button></form></details></article>`;
    }
    async function grade() {
      if (!allowed() || session?.status === 'active') return;
      if (!profileReady(currentProfile())) { notice = '请选择已配置模型，或点击“配置模型”添加服务；也可以稍后批改。'; renderResults(); return; }
      const data = await serial(() => api(sessionUrl('/grade'), { method: 'POST', body: { profileId: selectedProfile } }));
      notice = ''; adopt(data.session); renderResults();
    }
    function schedulePoll() {
      clearTimeout(pollTimer);
      if (opened && session?.grading?.status === 'running') pollTimer = setTimeout(async () => {
        try {
          const data = await api(sessionUrl());
          if (!opened) return;
          const changed = JSON.stringify(data.session.grading) !== JSON.stringify(session.grading) || data.session.revision !== session.revision;
          if (changed) {
            const manual = host.querySelector('form[data-exam-manual] :focus');
            if (manual) { schedulePoll(); return; }
            adopt(data.session); renderResults();
          } else schedulePoll();
        } catch { notice = '暂时无法更新批改进度，联网后会继续读取。'; schedulePoll(); }
      }, 2000);
    }
    async function refreshSession() {
      if (!opened || !session || submitting || uploading) return;
      if (!allowed(false)) { syncState = 'unsynced'; updateStatus(); return; }
      await serial(async () => {
        if (conflict) return;
        if (session.status === 'active') {
          if (!(await uploadPhotos()) || !(await performFlush())) {
            if (session?.status === 'active') return;
            notice = '考试已到截止时间，服务器已保存的作答已交卷。未同步文字另存为本机副本。';
          }
        }
        try {
          const data = await api(sessionUrl());
          if (Number(data.session.revision) !== Number(session.revision) || data.session.status !== session.status) {
            if (hasEdits()) await handleConflict({ data: { current: data.session }, message: '另一窗口修改了试卷，请核对本机未同步作答。' });
            else { adopt(data.session, { reset: true }); renderSession(); }
          }
        } catch { if (session.status === 'active') { syncState = 'unsynced'; persist(); } }
      });
      if (session?.status === 'active') updateClock();
    }

    async function handleClick(event) {
      const image = event.target.closest?.('.exam-stem img, .exam-photos img, .exam-result-body img, .exam-text-preview img');
      if (image) { openImage(image); return; }
      const button = event.target.closest?.('[data-exam-action]'); if (!button || button.disabled) return;
      const action = button.dataset.examAction, id = button.dataset.id;
      if (action === 'exit') { await leave(); return; }
      if (action === 'catalog') { if (session?.status === 'active' && !(await leave())) return; session = null; await open(); return; }
      if (action === 'paper') { await showPreflight(id); return; }
      if (action === 'resume') { await resume(id); return; }
      if (action === 'start') { await start(); return; }
      if (action === 'mastery') {
        const panel = button.closest('[data-exam-mastery]');
        const status = panel.querySelector('[role="status"]');
        const choices = [...panel.querySelectorAll('[data-exam-action="mastery"]')];
        choices.forEach(choice => { choice.disabled = true; });
        try {
          await deps.setMastery(id, button.dataset.mastery);
          choices.forEach(choice => choice.setAttribute('aria-pressed', String(choice === button)));
          status.textContent = '评价已保存';
        } catch (error) { status.textContent = error.message || '评价保存失败'; }
        finally { choices.forEach(choice => { choice.disabled = false; }); }
        return;
      }
      if (action === 'profiles') { button.disabled = true; await loadProfiles(); const select = host.querySelector('[data-exam-profile]'); if (select) select.innerHTML = profileOptions(); updateProfileHelp(); button.disabled = false; return; }
      if (action === 'settings') { if (await leave()) deps.onConfigureModel?.(); return; }
      if (action === 'view' && session) { changeLocation(currentIndex, button.dataset.view === 'single' ? 'single' : 'all'); renderSession(); return; }
      if (action === 'jump' && session) {
        changeLocation(Number(button.dataset.index)); if (view === 'single') renderSession(); else updateCards();
        host.querySelector(`#exam-q-${currentIndex}`)?.scrollIntoView({ block: 'start', behavior: 'instant' }); return;
      }
      if (action === 'card') { cardExpanded = !cardExpanded; const panel = host.querySelector('.exam-card-panel'); if (panel) panel.dataset.expanded = String(cardExpanded); button.setAttribute('aria-expanded', String(cardExpanded)); return; }
      if (action === 'choice') {
        const q = session.questions.find(q => qid(q) === id), a = entry(id), label = button.dataset.label;
        const values = q.multiple ? a.choice.includes(label) ? a.choice.filter(c => c !== label) : [...a.choice, label] : [label];
        edit(id, { choice: values });
        button.parentElement.querySelectorAll('[data-label]').forEach(el => { const selected = entry(id).choice.includes(el.dataset.label); el.classList.toggle('is-selected', selected); el.setAttribute('aria-checked', String(selected)); }); return;
      }
      if (action === 'flag') { edit(id, { flagged: !entry(id).flagged }); const flagged = entry(id).flagged; button.setAttribute('aria-pressed', String(flagged)); button.textContent = flagged ? '取消待检查' : '标记待检查'; return; }
      if (action === 'upload') { await serial(uploadPhotos); return; }
      if (action === 'photo-delete') { edit(id, { attachmentIds: entry(id).attachmentIds.filter(a => String(a) !== button.dataset.photo) }); renderSession(); return; }
      if (action === 'photo-move') { const ids = [...entry(id).attachmentIds], index = ids.indexOf(button.dataset.photo), next = index + Number(button.dataset.step); if (index >= 0 && next >= 0 && next < ids.length) { [ids[index], ids[next]] = [ids[next], ids[index]]; edit(id, { attachmentIds: ids }); renderSession(); } return; }
      if (action === 'pending-delete') { const photo = pendingPhotos.find(p => p.id === button.dataset.photo); if (photo) { await photoStore('delete', photo.id); pendingPhotos = pendingPhotos.filter(p => p !== photo); } persist(); renderSession(); return; }
      if (action === 'resolve') {
        // Keep a separate recovery copy before the user explicitly adopts the server version.
        try { localStorage.setItem(`${draftKey(session.id)}:conflict:${Date.now()}`, JSON.stringify({ dirty, currentIndex, view })); } catch { notify('本机备份空间不足，请先复制冲突内容。'); return; }
        const latest = conflict.latest || (await api(sessionUrl())).session;
        conflict = null; pendingSubmit = false; adopt(latest, { reset: true }); notice = '已载入服务器作答；原本机文字草稿另存为冲突备份。'; renderSession(); if (session.status === 'active') startClock(); return;
      }
      if (action === 'submit') { await submit(); return; }
      if (action === 'grade') { button.disabled = true; try { await grade(); } finally { if (button.isConnected) button.disabled = false; } return; }
      if (action === 'later') { notice = '试卷已保存，可从“我的考试”重新进入批改。'; renderResults(); return; }
      if (action === 'cancel-grade') { const data = await serial(() => api(sessionUrl('/cancel-grading'), { method: 'POST' })); adopt(data.session); renderResults(); return; }
      if (action === 'manual-score') {
        if (!allowed()) return;
        const form = button.closest('form'); if (!form.reportValidity()) return;
        const data = await serial(() => api(sessionUrl('/scores'), { method: 'PATCH', body: { questionId: id, score: Number(form.elements.score.value), comment: form.elements.comment.value } }));
        adopt(data.session); renderResults(); notify('调分已保存'); return;
      }
      if (action === 'mark') {
        if (!allowed()) return;
        const ids = Array.from(host.querySelectorAll('[data-exam-mark]:checked')).map(input => input.dataset.examMark);
        if (!ids.length) { notify('请先勾选需要加入错题的题目。'); return; }
        button.disabled = true;
        try {
          for (const questionId of ids) {
            if (deps.markMistake) await deps.markMistake(questionId);
            else await api(`./api/state/questions/${encodeURIComponent(questionId)}`, { method: 'PATCH', body: { error_prone: true, favorite: true } });
            marked.add(questionId);
          }
          host.querySelector('[data-exam-mark-status]').textContent = `已加入 ${ids.length} 道错题`;
        } finally { button.disabled = false; }
      }
    }
    root.addEventListener('online', () => { void refreshSession(); });
    root.addEventListener('focus', () => { void refreshSession(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { persist(); if (opened && session?.status === 'active') void flush(); }
      else void refreshSession();
    });
    root.addEventListener('pagehide', persist);
    root.addEventListener('beforeunload', event => { persist(); if (opened && (storageFailed || uploading)) { event.preventDefault(); event.returnValue = ''; } });
    root.addEventListener('storage', event => {
      if (event.key !== PING_KEY || !opened || !session) return;
      try { const ping = JSON.parse(event.newValue); if (ping.id === session.id && Number(ping.revision) > Number(session.revision)) void refreshSession(); } catch {}
    });
    return { open, openCustom: custom => open(null, custom), resume, leave, restore, flush, isOpen: () => opened, getSession: () => session, loadPapers,
      async paperForChapter(node) {
        if (!papers.length) { try { await loadPapers(); } catch { return null; } }
        return papers.find(p => String(p.categoryId ?? p.chapterId ?? '') === String(node.id) || String(p.id) === `mock:${node.id}`) || null;
      } };
  } };
})(window);
