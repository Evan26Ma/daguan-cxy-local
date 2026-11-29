(() => {
  "use strict";

  if ("serviceWorker" in navigator && location.protocol !== "file:" && location.protocol !== "https:") {
    navigator.serviceWorker.register("./service-worker.js?v=182").catch(() => {});
  }

  const DATA = "./data";
  const PROGRESS_KEY = "daguan_local_progress_v1";
  const MODE_KEY = "daguan_local_mode_v1";
  const PICK_KEY = "daguan_local_picked_v1";
  const FAVORITE_KEY = "daguan_local_favorites_v1";
  const ANNOTATION_KEY = "daguan_question_annotations_v1";
  const UI_PREFS_KEY = window.DaguanVersions.appearanceKey;
  const SHORTCUTS_KEY = "daguan_focus_shortcuts_v1";
  const AI_PREFS_KEY = "daguan_ai_preferences_v1";
  const AI_WIDTH_KEY = "daguan_ai_drawer_width_v1";
  const UI_BACKGROUND_KEY = window.DaguanVersions.current === "old" ? "ui-background" : "ui-background-new";
  const APP_VERSION = "2026.09.27-shared-service-r1";
  const RUNTIME_SEEN_KEY = "daguan_runtime_version_seen_v1";
  const POSITION_KEY = "daguan_learning_position_v2";
  const UI_THEMES = ["official-light", "official-dark", "eye-care", "custom"];

  // 待同步日志（与新版共用同一份实现与键 daguan_pending_sync_v1）：
  // 记录“本机已写入、服务端未确认”的收藏/逐题状态与批注编辑，离线、写入失败、
  // 刷新、跨新旧版切换都不会丢掉刚写入的本地编辑，恢复在线后再补写。
  const PendingSync = typeof window !== "undefined" ? window.DaguanPendingSync || null : null;
  function pendingJournal() {
    try { return PendingSync ? PendingSync.read() : { version: 1, annotations: {}, questions: {} }; }
    catch { return { version: 1, annotations: {}, questions: {} }; }
  }
  function pendingHasAny() {
    try { return !!PendingSync && !!PendingSync.hasAny(); } catch { return false; }
  }
  const DEFAULT_UI_PREFS = Object.freeze({
    version: 1,
    theme: "official-light",
    backgroundColor: "#f5f7fa",
    aiUserColor: "#356fe5",
    aiComposePosition: "left",
    backgroundImageKey: "",
    backgroundPosition: "center",
    overlayOpacity: 0.78,
  });
  const PAGE_SIZE = 20;
  const TYPE_LABEL = {
    subjective: "主观题",
    single_choice: "单选",
    multiple_choice: "多选",
  };
  const MASTERY_LABEL = {
    not_started: "未开始",
    not_known: "不会",
    needs_practice: "不熟练",
    mastered: "已掌握",
  };
  const MASTERY_CHOICES = Object.keys(MASTERY_LABEL);
  const SHORTCUT_DEFAULTS = Object.freeze({ up: "ArrowUp", down: "ArrowDown", answer: " ", mastery1: "1", mastery2: "2", mastery3: "3", mastery4: "4", error: "e", favorite: "f", ai: "a", note: "n", copy: "c", help: "?", escape: "Escape", focus: "F6" });

  let uiPrefs = loadUiPrefs();
  let uiBackgroundUrl = "";
  let lastDialogTrigger = null;
  let previewMode = false;
  let previewUnlocked = true;

  const state = {
    manifest: null,
    videoMapping: null,
    videoQuestionIdsByTeacher: null,
    paradiyuVideoMapping: null,
    categories: [],
    catQuestions: {},
    idIndex: {},
    searchIndex: null,
    shards: new Map(),
    queue: [],
    index: 0,
    showAnswer: false,
    selected: new Set(),
    // per-question UI in list mode: { showAnswer, selected:Set }
    cardUI: new Map(),
    progress: loadProgress(),
    annotations: loadAnnotations(),
    currentCatId: null,
    chapterPathIds: [],
    chapterMenuOpen: false,
    chapterMenuRootId: null,
    crumb: "",
    filterCore: false,
    filterTodo: false,
    scope: "all", // all | core | real
    view: "home", // home | browse | search | feature
    feature: "favorites",
    mode: loadMode(), // list | single
    renderedCount: 0,
    specialQueue: null, // null | 'todo' | 'forgot'
    picked: loadPicked(),
    favorites: loadFavorites(),
    remote_activity: null,
    last_study: null,
    focusMode: false,
    focusSnapshot: null,
    aiOpen: false,
    aiTab: "chat",
    aiQuestionId: null,
    paradiyuVideoQuestionIds: null,
    aiProfiles: [],
    aiRuns: new Map(),
    aiProfileId: "",
    noteHistory: [],
  };

  const $ = (sel) => document.querySelector(sel);
  const els = {
    sidebar: $("#sidebar"),
    main: $("#main"),
    workspaceLearning: $("#workspace-learning"),
    workspaceTools: $("#workspace-tools"),
    catTree: $("#cat-tree"),
    stats: $("#stats-line"),
    crumb: $("#crumb"),
    home: $("#view-home"),
    browse: $("#view-browse"),
    searchView: $("#view-search"),
    feature: $("#view-feature"),
    homeCards: $("#home-cards"),
    search: $("#search"),
    searchResults: $("#search-results"),
    searchCount: $("#search-count"),
    listMode: $("#list-mode"),
    singleMode: $("#single-mode"),
    qFeed: $("#q-feed"),
    feedFoot: $("#feed-foot"),
    feedStatus: $("#feed-status"),
    loadMore: $("#btn-load-more"),
    browseHeading: $("#browse-heading"),
    browseSub: $("#browse-sub"),
    browseProgress: $("#browse-progress"),
    progressFill: $("#progress-fill"),
    progressLabel: $("#progress-label"),
    qPos: $("#q-pos"),
    qSource: $("#q-source"),
    qType: $("#q-type"),
    qId: $("#q-id"),
    qPath: $("#q-path"),
    qStem: $("#q-stem"),
    qOptions: $("#q-options"),
    qAnswer: $("#q-answer"),
    qExpl: $("#q-expl"),
    answerBox: $("#answer-box"),
    listStrip: $("#list-strip"),
    toast: $("#toast"),
    filterCore: $("#filter-core"),
    filterTodo: $("#filter-todo"),
    metricTotal: $("#metric-total"),
    metricSeen: $("#metric-seen"),
    metricMastered: $("#metric-mastered"),
    metricForgot: $("#metric-forgot"),
    aiDrawer: $("#ai-drawer"),
    aiMessages: $("#ai-messages"),
    aiPrompt: $("#ai-prompt"),
    aiProfileSelect: $("#ai-profile-select"),
    noteEditor: $("#question-note-editor"),
    browseNavLeading: $("#browse-nav-leading"),
    chapterPicker: $("#chapter-picker"),
    chapterTrigger: $("#chapter-trigger"),
    chapterTriggerLabel: $("#chapter-trigger-label"),
    chapterMenu: $("#chapter-menu"),
    chapterMenuTitle: $("#chapter-menu-title"),
    chapterMenuBack: $("#chapter-menu-back"),
    chapterMenuPath: $("#chapter-menu-path"),
    chapterColumns: $("#chapter-columns"),
    chapterMenuFeedback: $("#chapter-menu-feedback"),
    chapterEmpty: $("#chapter-empty-state"),
    chapterEmptyCopy: $("#chapter-empty-copy"),
    chapterSectionNav: $("#chapter-section-nav"),
    chapterProgressTop: $("#chapter-progress-top"),
    prevSection: $("#btn-prev-section"),
    nextSection: $("#btn-next-section"),
    pickBar: $("#pick-bar"),
    topbarMore: $("#topbar-more-menu"),
    moreTrigger: $("#btn-more"),
  };

  const PREVIEW_PRIVATE_SELECTORS = [
    "#nav-favorites", "#nav-todo", "#nav-forgot", "#nav-paper", "#nav-notes", "#nav-sync",
    "#btn-sync", "#btn-online-sync", "#btn-top-online-sync", "#btn-home-sync", "#btn-reset-progress",
    "#btn-toggle-favorite", "#btn-single-note", "#single-error-toggle", "#single-mastery",
  ];

  function previewPrivateAllowed(showDialog = true) {
    if (!previewMode || previewUnlocked) return true;
    if (showDialog) openPreviewAccess();
    return false;
  }

  function clearPrivatePreviewState() {
    state.progress = {};
    state.annotations = {};
    state.picked = new Set();
    state.favorites = new Set();
    state.remote_activity = null;
    state.last_study = null;
    serverStateAvailable = false;
  }

  function applyPreviewAccessUI() {
    document.body.classList.toggle("preview-mode", previewMode);
    document.body.classList.toggle("preview-locked", previewMode && !previewUnlocked);
    document.body.dataset.previewUnlocked = String(previewUnlocked);
    PREVIEW_PRIVATE_SELECTORS.forEach((selector) => {
      document.querySelectorAll(selector).forEach((element) => {
        element.dataset.private = "true";
        element.setAttribute("aria-disabled", String(previewMode && !previewUnlocked));
      });
    });
    const banner = $("#preview-access-banner");
    if (banner) {
      const visible = previewMode && !previewUnlocked;
      banner.hidden = !visible;
      banner.setAttribute("aria-hidden", String(!visible));
    }
    const status = $("#preview-access-status");
    if (status) status.textContent = !previewMode ? "普通本地模式" : previewUnlocked ? "个人功能已解锁" : "当前为只读预览模式";
    const unlock = $("#btn-preview-open");
    if (unlock) unlock.hidden = !previewMode || previewUnlocked;
    const lock = $("#btn-preview-lock");
    if (lock) lock.hidden = !previewMode || !previewUnlocked;
  }

  async function hydratePreviewAccess() {
    try {
      const response = await fetch("./api/access/status", { cache: "no-store", credentials: "include" });
      if (!response.ok) throw new Error("access status unavailable");
      const data = await response.json();
      previewMode = data.previewMode === true;
      previewUnlocked = !previewMode || data.unlocked === true;
    } catch {
      previewMode = false;
      previewUnlocked = true;
    }
    if (previewMode && !previewUnlocked) clearPrivatePreviewState();
    applyPreviewAccessUI();
  }

  function openPreviewAccess() {
    const dialog = $("#dlg-preview-access");
    if (!dialog) return;
    const input = $("#preview-access-key");
    const status = $("#preview-access-feedback");
    if (status) status.textContent = "输入访问 Token 后即可使用收藏、错题、批注和同步。";
    if (!dialog.open) dialog.showModal();
    input?.focus();
  }

  async function unlockPreview(event) {
    event?.preventDefault();
    const input = $("#preview-access-key");
    const status = $("#preview-access-feedback");
    const key = String(input?.value || "");
    if (!key) { if (status) status.textContent = "请输入访问 Token。"; return; }
    if (status) status.textContent = "正在验证…";
    try {
      const response = await fetch("./api/access/unlock", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "预览密钥不正确");
      previewMode = data.previewMode === true;
      previewUnlocked = true;
      input.value = "";
      $("#dlg-preview-access")?.close();
      applyPreviewAccessUI();
      serverStateHydrated = false;
      await hydrateServerState();
      refreshHomeSyncCard();
      renderHome();
      refreshPickUI();
      toast("个人功能已解锁");
      const entry = pendingLandingEntry;
      if (entry && getLandingEntry() === entry) await openLandingEntry(entry);
    } catch (error) {
      if (status) status.textContent = error.message || "验证失败，请重试。";
    }
  }

  async function lockPreview() {
    await fetch("./api/access/lock", { method: "POST", credentials: "include" }).catch(() => {});
    previewUnlocked = false;
    clearPrivatePreviewState();
    applyPreviewAccessUI();
    if (state.view === "feature") goHome();
    renderHome();
    toast("已回到只读预览模式");
  }

  function canonicalMastery(value) {
    if (value === "learning") return "needs_practice";
    if (value === "forgot") return "not_known";
    return Object.hasOwn(MASTERY_LABEL, value) ? value : "not_started";
  }

  function normalizeProgressEntry(value) {
    const legacy = value.mastery === "forgot" || (value.mastery === "learning" && value.legacy_mastery === "forgot");
    return { ...value, mastery: legacy ? "not_known" : canonicalMastery(value.mastery), error_prone: value.error_prone === true || legacy };
  }

  function loadProgress() {
    try {
      const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) || "{}") || {};
      const out = {};
      for (const [id, value] of Object.entries(raw.progress || raw)) {
        if (!value || typeof value !== "object") continue;
        out[String(id)] = normalizeProgressEntry(value);
      }
      return out;
    } catch {
      return {};
    }
  }

  function loadAnnotations() {
    try {
      const raw = JSON.parse(localStorage.getItem(ANNOTATION_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch { return {}; }
  }

  function loadShortcuts() {
    let loaded = {};
    try { loaded = JSON.parse(localStorage.getItem(SHORTCUTS_KEY) || "{}") || {}; }
    catch { loaded = {}; }
    if (!Object.hasOwn(loaded, "mastery4") && typeof loaded.mastery3 === "string" && loaded.mastery3 !== "3") {
      loaded.mastery4 = loaded.mastery3;
      delete loaded.mastery3;
    }
    const out = { ...SHORTCUT_DEFAULTS, ...loaded };
    // Older builds could persist an empty answer shortcut. Keep Space as the
    // stable default and accept display-style values from old local storage.
    if (!out.answer || out.answer === "Space" || out.answer === "Spacebar") out.answer = " ";
    return out;
  }

  const shortcuts = loadShortcuts();
  const SHORTCUT_LABELS = Object.freeze({ focus: "进入 / 退出沉浸模式", up: "上一题", down: "下一题", answer: "显示 / 隐藏答案", mastery1: "标记未开始", mastery2: "标记不会", mastery3: "标记不熟练", mastery4: "标记已掌握", error: "切换易错", favorite: "切换收藏", ai: "打开 AI 解答", note: "打开题目批注", copy: "复制本题 Markdown", help: "显示快捷键帮助", escape: "关闭抽屉 / 退出沉浸" });

  function shortcutDisplay(key) {
    const normalized = key === "Space" || key === "Spacebar" ? " " : key;
    if (normalized === " ") return "空格";
    if (!normalized) return "";
    if (normalized === "ArrowUp") return "↑";
    if (normalized === "ArrowDown") return "↓";
    if (normalized === "Escape") return "Esc";
    return normalized.length === 1 ? normalized.toUpperCase() : normalized;
  }

  const SHORTCUT_CODE_FALLBACK = Object.freeze({
    Space: " ",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    Escape: "Escape",
    F6: "F6",
    KeyA: "a",
    KeyC: "c",
    KeyE: "e",
    KeyF: "f",
    KeyN: "n",
    Digit1: "1",
    Digit2: "2",
    Digit3: "3",
    Digit4: "4",
    Digit4: "4",
    Slash: "?",
  });

  function shortcutEventKey(event) {
    if (event.key && event.key !== "Unidentified") return event.key;
    return SHORTCUT_CODE_FALLBACK[event.code] || event.code || "";
  }

  function shortcutMatches(actual, binding) {
    if (!actual || !binding) return false;
    return actual === binding || actual.toLowerCase?.() === binding.toLowerCase?.();
  }

  function shortcutButtonMarkup(label, action, icon = "") {
    return `${icon}<span class="action-label">${escapeHtml(label)}</span><kbd class="shortcut-hint" data-shortcut-hint="${action}">${escapeHtml(shortcutDisplay(shortcuts[action] || ""))}</kbd>`;
  }

  function renderShortcutHints() {
    document.querySelectorAll("[data-shortcut-label]").forEach((button) => {
      const hint = button.querySelector("[data-shortcut-hint]");
      if (!hint) return;
      const action = button.dataset.shortcutLabel;
      const value = shortcuts[action] || "";
      const display = shortcutDisplay(value);
      hint.textContent = display;
      hint.hidden = !value;
      if (value) {
        button.setAttribute("aria-keyshortcuts", value === " " ? "Space" : value);
        button.title = `${button.querySelector(".action-label")?.textContent || button.textContent.trim()}（快捷键：${display}）`;
      } else {
        button.removeAttribute("aria-keyshortcuts");
      }
    });
  }

  function renderShortcutSettings() {
    const root = $("#shortcut-list");
    if (!root) return;
    root.innerHTML = Object.keys(SHORTCUT_LABELS).map((action) => `<label class="shortcut-row"><span>${escapeHtml(SHORTCUT_LABELS[action])}</span><button type="button" class="shortcut-key" data-shortcut-action="${action}" aria-label="${escapeHtml(SHORTCUT_LABELS[action])}快捷键">${escapeHtml(shortcutDisplay(shortcuts[action]))}</button></label>`).join("");
    root.querySelectorAll("[data-shortcut-action]").forEach((button) => {
      button.addEventListener("keydown", (event) => {
        event.preventDefault();
        if (["Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
        const action = button.dataset.shortcutAction;
        const next = shortcutEventKey(event);
        const duplicate = Object.entries(shortcuts).find(([name, value]) => name !== action && value.toLowerCase?.() === next.toLowerCase?.());
        if (duplicate) {
          const feedback = $("#shortcut-feedback");
          if (feedback) feedback.textContent = `按键 ${shortcutDisplay(next)} 已被“${SHORTCUT_LABELS[duplicate[0]]}”占用。`;
          return;
        }
        shortcuts[action] = next;
        localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(shortcuts));
        renderShortcutSettings();
        renderShortcutHints();
        $("#shortcut-feedback")?.replaceChildren(document.createTextNode(`已绑定：${SHORTCUT_LABELS[action]} → ${shortcutDisplay(next)}`));
        button.focus();
      });
    });
  }

  function loadPicked() {
    try {
      const raw = JSON.parse(localStorage.getItem(PICK_KEY) || "[]");
      return new Set((Array.isArray(raw) ? raw : []).map(String));
    } catch {
      return new Set();
    }
  }

  function loadFavorites() {
    try {
      const raw = JSON.parse(localStorage.getItem(FAVORITE_KEY) || "[]");
      return new Set((Array.isArray(raw) ? raw : []).map(String));
    } catch {
      return new Set();
    }
  }

  function saveFavorites() {
    try {
      localStorage.setItem(FAVORITE_KEY, JSON.stringify([...state.favorites]));
    } catch {}
    refreshFavoriteUI();
    schedulePersist();
  }

  function isFavorite(id) {
    return state.favorites.has(String(id));
  }

  function setFavorite(id, on) {
    if (!previewPrivateAllowed()) return;
    const key = String(id);
    if (on && !isFavorite(key)) window.DaguanStudyActivity?.favorite(key, 'manual', studyChapterDetails());
    if (on) state.favorites.add(key);
    else state.favorites.delete(key);
    const cur = state.progress[key] || {};
    state.progress[key] = { ...cur, favorite: !!on, favorite_updated_at: Date.now(), updated_at: Date.now() };
    queueQuestionSync(key, { favorite: !!on });
    saveFavorites();
    refreshCardChrome(id);
  }

  function setErrorProne(id, on) {
    if (!previewPrivateAllowed()) return;
    const key = String(id);
    const cur = state.progress[key] || {};
    const at = Date.now();
    state.progress[key] = { ...cur, error_prone: !!on, error_prone_updated_at: at, last_practiced_at: at, updated_at: at, seen: true };
    queueQuestionSync(key, { error_prone: !!on, seen: true, last_practiced_at: at });
    saveProgress();
    refreshCardChrome(id);
    if (currentQ()?.id != null && String(currentQ().id) === key) renderSingle();
  }

  function refreshFavoriteUI() {
    document.querySelectorAll("[data-favorite-id]").forEach((el) => {
      const on = isFavorite(el.dataset.favoriteId);
      const label = el.querySelector(".action-label");
      if (label) label.textContent = on ? "已收藏" : "收藏";
      else el.textContent = on ? "已收藏" : "收藏";
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", String(on));
    });
  }

  function savePicked() {
    try {
      localStorage.setItem(PICK_KEY, JSON.stringify([...state.picked]));
    } catch {
      /* quota */
    }
    refreshPickUI();
    schedulePersist();
  }

  function isPicked(id) {
    return state.picked.has(String(id));
  }

  function setPicked(id, on) {
    if (!previewPrivateAllowed()) return;
    const key = String(id);
    if (on) state.picked.add(key);
    else state.picked.delete(key);
    savePicked();
  }

  function pickedIdsOrdered() {
    const seen = new Set();
    const out = [];
    for (const q of state.queue) {
      const id = String(q.id);
      if (state.picked.has(id) && !seen.has(id)) {
        out.push(id);
        seen.add(id);
      }
    }
    for (const id of state.picked) {
      if (!seen.has(id)) out.push(id);
    }
    return out;
  }

  function refreshPickUI() {
    const n = state.picked.size;
    const count = $("#pick-count");
    if (count) count.textContent = `已勾选 ${n} 题`;
    document.querySelectorAll("[data-pick-id]").forEach((el) => {
      el.checked = state.picked.has(String(el.dataset.pickId));
    });
    document.querySelectorAll(".q-card[data-id]").forEach((card) => {
      card.classList.toggle("is-picked", isPicked(card.dataset.id));
    });
  }

  const IDB_NAME = "daguan-math";
  const IDB_VER = 1;
  let idbPromise = null;
  let persistTimer = 0;
  let serverPersistTimer = 0;
  let serverStateHydrated = false;
  let serverStateAvailable = false;
  let serverStateSyncing = false;
  let choiceSyncWarning = false;
  let serverRevision = 0;
  const serverQuestionQueue = new Map();
  let serverQuestionTimer = 0;
  let pendingAnnotationSyncing = false;
  let pendingReplayTimer = 0;
  let pendingReplayAttempts = 0;

  function openIdb() {
    if (idbPromise) return idbPromise;
    if (!window.indexedDB) {
      idbPromise = Promise.resolve(null);
      return idbPromise;
    }
    idbPromise = new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(IDB_NAME, IDB_VER);
      } catch {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    return idbPromise;
  }

  function idbGet(key) {
    return openIdb().then(
      (db) =>
        new Promise((resolve) => {
          if (!db) return resolve(undefined);
          try {
            const req = db.transaction("kv", "readonly").objectStore("kv").get(key);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(undefined);
          } catch {
            resolve(undefined);
          }
        })
    );
  }

  function idbSet(key, value) {
    return openIdb().then(
      (db) =>
        new Promise((resolve) => {
          if (!db) return resolve();
          try {
            const transaction = db.transaction("kv", "readwrite");
            transaction.objectStore("kv").put(value, key);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => resolve();
            transaction.onabort = () => resolve();
          } catch {
            resolve();
          }
        })
    );
  }

  function idbDelete(key) {
    return openIdb().then(
      (db) =>
        new Promise((resolve) => {
          if (!db) return resolve();
          try {
            const req = db.transaction("kv", "readwrite").objectStore("kv").delete(key);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
          } catch {
            resolve();
          }
        })
    );
  }

  function loadUiPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(UI_PREFS_KEY) || "{}");
      const value = { ...DEFAULT_UI_PREFS, ...(raw && typeof raw === "object" ? raw : {}) };
      if (!UI_THEMES.includes(value.theme)) value.theme = DEFAULT_UI_PREFS.theme;
      if (!/^#[0-9a-f]{6}$/i.test(String(value.backgroundColor || ""))) {
        value.backgroundColor = DEFAULT_UI_PREFS.backgroundColor;
      }
      if (!/^#[0-9a-f]{6}$/i.test(String(value.aiUserColor || ""))) {
        value.aiUserColor = DEFAULT_UI_PREFS.aiUserColor;
      }
      if (!["drawer", "left", "right"].includes(value.aiComposePosition)) {
        value.aiComposePosition = DEFAULT_UI_PREFS.aiComposePosition;
      }
      const overlay = Number(value.overlayOpacity);
      value.overlayOpacity = Number.isFinite(overlay)
        ? Math.min(0.95, Math.max(0.55, overlay))
        : DEFAULT_UI_PREFS.overlayOpacity;
      if (!["center", "top", "bottom", "left", "right"].includes(value.backgroundPosition)) {
        value.backgroundPosition = DEFAULT_UI_PREFS.backgroundPosition;
      }
      value.backgroundImageKey = value.backgroundImageKey === UI_BACKGROUND_KEY ? UI_BACKGROUND_KEY : "";
      return value;
    } catch {
      return { ...DEFAULT_UI_PREFS };
    }
  }


  let switchingVersion = false;
  let noteSaveInFlight = null;
  let noteSaveError = null;
  let noteDirty = false;
  function saveAiDraft() {
    if (state.aiQuestionId && els.aiPrompt && previewPrivateAllowed(false)) {
      localStorage.setItem(window.DaguanVersions.draftKey(state.aiQuestionId), els.aiPrompt.value);
    }
  }
  async function setUiVersion(version) {
    const versions = window.DaguanVersions;
    if (!["new", "old"].includes(version) || version === versions.current || switchingVersion) return;
    if ((aiStreamStates.size || state.aiRuns.size) && !confirm("切换界面会结束当前 AI 生成。是否保存进度并切换？")) return;
    switchingVersion = true;
    const controls = [...document.querySelectorAll(".topbar-version-switch")];
    controls.forEach(button => { button.disabled = true; });
    try {
      saveAiDraft();
      if (previewPrivateAllowed(false)) {
      clearTimeout(noteSaveTimer);
      if (noteSaveInFlight) await noteSaveInFlight;
      if (noteDirty || (state.aiOpen && state.aiTab === "note")) await saveQuestionNote();
      if (noteSaveError) throw noteSaveError;
      clearTimeout(persistTimer);
      flushPersist();
      // These writes are strict: never navigate after a quota or permission failure.
      for (const [key, value] of [[PROGRESS_KEY, state.progress], [PICK_KEY, [...state.picked]], [FAVORITE_KEY, [...state.favorites]], [ANNOTATION_KEY, state.annotations]]) {
        localStorage.setItem(key, JSON.stringify(value));
      }
      const deadline = Date.now() + 10000;
      while (serverStateSyncing && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      if (serverStateSyncing) throw new Error("学习记录仍在保存，请稍后重试");
      clearTimeout(serverQuestionTimer);
      if (serverStateAvailable) {
        await Promise.race([flushQuestionSync(), new Promise((_, reject) => setTimeout(() => reject(new Error("保存超时，请重试")), 10000))]);
        if (serverQuestionQueue.size) throw new Error("学习记录未能保存到本地服务，请重试");
      }
      await Promise.all([idbSet("progress", state.progress), idbSet("picked", [...state.picked]), idbSet("favorites", [...state.favorites]), idbSet("annotations", state.annotations)]);
      }
      saveLearningPosition(true);
      localStorage.setItem(versions.selectionKey, version);
      const runIds = new Set([...state.aiRuns.keys(), activeAiRunId].filter(Boolean));
      aiStreamStates.forEach(stream => { stream.disposed = true; clearTimeout(stream.timer); stream.controller?.abort(); });
      await Promise.allSettled([...runIds].map(id => fetch(`./api/ai/runs/${encodeURIComponent(id)}`, { method: "DELETE", signal: AbortSignal.timeout(3000) })));
      window.location.assign(versions.targetUrl(location.href, version, true));
    } catch (error) {
      toast(`未切换界面：${error.message || "保存失败，请重试"}`);
    } finally {
      switchingVersion = false;
      controls.forEach(button => { button.disabled = false; });
    }
  }

  function saveUiPrefs() {
    try {
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify(uiPrefs));
    } catch {
      /* A full localStorage must not stop the question bank. */
    }
  }

  function iconMarkup(name) {
    return `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
  }

  function applyUiPreferences() {
    const root = document.documentElement;
    root.dataset.theme = uiPrefs.theme;
    root.style.colorScheme = uiPrefs.theme === "official-dark" ? "dark" : "light";
    root.style.setProperty("--custom-bg-color", uiPrefs.backgroundColor || DEFAULT_UI_PREFS.backgroundColor);
    root.style.setProperty("--ai-user-color", uiPrefs.aiUserColor || DEFAULT_UI_PREFS.aiUserColor);
    root.style.setProperty("--custom-overlay-opacity", String(uiPrefs.overlayOpacity));
    root.style.setProperty("--custom-background-position", uiPrefs.backgroundPosition || "center");
    root.style.setProperty("--custom-background-image", uiBackgroundUrl ? `url("${uiBackgroundUrl}")` : "none");
    updateAppearanceUI();
    applyAiComposePosition();
    const toggle = $("#btn-theme-toggle");
    if (toggle) {
      const dark = uiPrefs.theme === "official-dark";
      toggle.innerHTML = `${iconMarkup(dark ? "sun" : "moon")}<span>${dark ? "切换浅色" : "切换深色"}</span>`;
      toggle.setAttribute("aria-label", dark ? "切换浅色主题" : "切换深色主题");
      toggle.title = dark ? "切换浅色主题" : "切换深色主题";
    }
  }

  function updateAppearanceUI() {
    document.querySelectorAll("[data-theme-choice]").forEach((button) => {
      const active = button.dataset.themeChoice === uiPrefs.theme;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    const color = $("#ui-bg-color");
    const aiUserColor = $("#ui-ai-user-color");
    const aiComposePosition = $("#ui-ai-compose-position");
    const position = $("#ui-bg-position");
    const overlay = $("#ui-bg-overlay");
    const output = $("#ui-bg-overlay-value");
    if (color) color.value = uiPrefs.backgroundColor;
    if (aiUserColor) aiUserColor.value = uiPrefs.aiUserColor;
    if (aiComposePosition) aiComposePosition.value = uiPrefs.aiComposePosition;
    if (position) position.value = uiPrefs.backgroundPosition;
    if (overlay) overlay.value = String(uiPrefs.overlayOpacity);
    if (output) output.textContent = `${Math.round(uiPrefs.overlayOpacity * 100)}%`;
  }

  function setThemeFeedback(message, error = false) {
    const el = $("#ui-theme-feedback");
    if (!el) return;
    el.textContent = message;
    el.dataset.error = error ? "1" : "0";
  }

  function setUiTheme(theme) {
    if (!UI_THEMES.includes(theme)) return;
    uiPrefs.theme = theme;
    saveUiPrefs();
    applyUiPreferences();
    setThemeFeedback(`已切换到${theme === "official-light" ? "官网浅色" : theme === "official-dark" ? "官网深色" : theme === "eye-care" ? "米黄色护眼" : "自定义"}主题。`);
  }

  async function loadUiBackground() {
    if (uiPrefs.backgroundImageKey !== UI_BACKGROUND_KEY) {
      applyUiPreferences();
      return;
    }
    const value = await idbGet(UI_BACKGROUND_KEY);
    if (!(value instanceof Blob)) {
      uiPrefs.backgroundImageKey = "";
      saveUiPrefs();
      applyUiPreferences();
      return;
    }
    if (uiBackgroundUrl) URL.revokeObjectURL(uiBackgroundUrl);
    uiBackgroundUrl = URL.createObjectURL(value);
    applyUiPreferences();
  }

  async function setUiBackground(file) {
    if (!file) return;
    const allowed = ["image/png", "image/jpeg", "image/webp"];
    if (!allowed.includes(file.type)) {
      setThemeFeedback("背景图片只支持 PNG、JPG 或 WEBP。", true);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setThemeFeedback("背景图片不能超过 5MB。", true);
      return;
    }
    await idbSet(UI_BACKGROUND_KEY, file);
    if (uiBackgroundUrl) URL.revokeObjectURL(uiBackgroundUrl);
    uiBackgroundUrl = URL.createObjectURL(file);
    uiPrefs.backgroundImageKey = UI_BACKGROUND_KEY;
    uiPrefs.theme = "custom";
    saveUiPrefs();
    applyUiPreferences();
    setThemeFeedback("本地背景图片已保存，只在当前设备显示。");
  }

  async function clearUiBackground() {
    await idbDelete(UI_BACKGROUND_KEY);
    if (uiBackgroundUrl) URL.revokeObjectURL(uiBackgroundUrl);
    uiBackgroundUrl = "";
    uiPrefs.backgroundImageKey = "";
    saveUiPrefs();
    applyUiPreferences();
    setThemeFeedback("已清除本地背景图片。", false);
  }

  async function resetUiPreferences(theme = "official-light") {
    await clearUiBackground();
    uiPrefs = { ...DEFAULT_UI_PREFS, theme };
    saveUiPrefs();
    applyUiPreferences();
    setThemeFeedback(theme === "eye-care" ? "已恢复米黄色护眼主题。" : "已恢复官网浅色主题。", false);
  }

  function mergeProgress(a, b) {
    const out = { ...(a || {}) };
    for (const [id, p] of Object.entries(b || {})) {
      if (!p || typeof p !== "object") continue;
      const cur = out[id];
      if (!cur) out[id] = normalizeProgressEntry(p);
      else if (timestampOf(p.updated_at) >= timestampOf(cur.updated_at)) out[id] = normalizeProgressEntry({ ...cur, ...p });
    }
    return out;
  }

  function timestampOf(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "string" || !value.trim()) return 0;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function practiceTimestamp(progress) {
    return timestampOf(progress?.last_practiced_at || progress?.updated_at);
  }

  function flushPersist() {
    persistTimer = 0;
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(state.progress));
    } catch {
      /* quota: IndexedDB still holds it */
    }
    try {
      localStorage.setItem(PICK_KEY, JSON.stringify([...state.picked]));
    } catch {
      /* ignore */
    }
    try {
      localStorage.setItem(FAVORITE_KEY, JSON.stringify([...state.favorites]));
    } catch {
      /* ignore */
    }
    try {
      localStorage.setItem(ANNOTATION_KEY, JSON.stringify(state.annotations));
    } catch {
      /* ignore */
    }
    idbSet("progress", state.progress);
    idbSet("picked", [...state.picked]);
    idbSet("favorites", [...state.favorites]);
    idbSet("annotations", state.annotations);
    idbSet("saved_at", Date.now());
    // Node 状态文件是权威源；浏览器存储只负责离线缓存。
  }

  function schedulePersist() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(flushPersist, 240);
  }

  async function hydrateStores() {
    if (!previewPrivateAllowed(false)) return;
    try {
      const [p, pick, savedAt] = await Promise.all([
        idbGet("progress"),
        idbGet("picked"),
        idbGet("saved_at"),
      ]);
      if (!serverStateAvailable && p && typeof p === "object") state.progress = mergeProgress(state.progress, p);
      if (!serverStateAvailable && Array.isArray(pick)) {
        for (const id of pick) state.picked.add(String(id));
      }
      const favorites = await idbGet("favorites");
      if (!serverStateAvailable && Array.isArray(favorites)) {
        for (const id of favorites) state.favorites.add(String(id));
      }
      const annotations = await idbGet("annotations");
      if (!serverStateAvailable && annotations && typeof annotations === "object") state.annotations = { ...state.annotations, ...annotations };
      if (savedAt) state.savedAt = savedAt;
      flushPersist();
    } catch {
      /* stay on localStorage */
    }
  }

  async function hydrateServerState() {
    if (!previewPrivateAllowed(false)) {
      serverStateHydrated = true;
      return;
    }
    try {
      const response = await fetch("./api/state", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const remote = await response.json();
      const journal = pendingJournal();
      if (remote?.progress && typeof remote.progress === "object") state.progress = mergeProgress(remote.progress, state.progress);
      if (Array.isArray(remote?.favorites)) state.favorites = new Set(remote.favorites.map(String));
      if (Array.isArray(remote?.picked)) state.picked = new Set(remote.picked.map(String));
      if (remote?.annotations && typeof remote.annotations === "object") state.annotations = { ...remote.annotations };
      // 待同步的本地编辑（新版离线/写入失败时产生）优先于服务端旧值，不能被刷新覆盖掉。
      for (const [id, entry] of Object.entries(journal.questions || {})) {
        const patch = entry && entry.patch;
        if (!patch || !Object.keys(patch).length) continue;
        const { reviewed_at, timeZone, ...fields } = patch;
        state.progress[String(id)] = normalizeProgressEntry({ ...(state.progress[String(id)] || {}), ...fields });
        if (typeof patch.favorite === "boolean") {
          if (patch.favorite) state.favorites.add(String(id));
          else state.favorites.delete(String(id));
        }
      }
      for (const [id, entry] of Object.entries(journal.annotations || {})) {
        if (!entry || typeof entry.markdown !== "string") continue;
        const local = state.annotations[String(id)] || {};
        state.annotations[String(id)] = { ...local, markdown: entry.markdown, updated_at: entry.updated_at || new Date().toISOString() };
      }
      state.remote_activity = remote.remote_activity || null;
      state.last_study = remote.last_study || null;
      serverRevision = Number(remote.revision) || 0;
      serverStateAvailable = true;
      flushPersist();
    } catch {
      serverStateAvailable = false;
    } finally {
      serverStateHydrated = true;
      if (serverStateAvailable && serverQuestionQueue.size && !serverQuestionTimer) serverQuestionTimer = setTimeout(flushQuestionSync, 350);
      if (serverStateAvailable && pendingHasAny()) replayPendingSync();
      if (serverStateAvailable && pendingHasAny()) void replayPendingAnnotations();
      else if (!serverStateAvailable && pendingHasAny()) schedulePendingReplay();
    }
  }

  let stateEventSource = null;
  let stateEventRefreshTimer = 0;
  let stateEventsDisconnected = false;
  async function refreshStateFromServerEvent() {
    if (!serverStateHydrated || document.visibilityState !== "visible") return;
    if (serverStateSyncing) {
      if (!stateEventRefreshTimer) stateEventRefreshTimer = setTimeout(() => {
        stateEventRefreshTimer = 0;
        void refreshStateFromServerEvent();
      }, 600);
      return;
    }
    try {
      const response = await fetch("./api/state", { cache: "no-store" });
      if (!response.ok) return;
      const remote = await response.json();
      const remoteRevision = Number(remote.revision) || 0;
      if (remoteRevision <= serverRevision && serverStateAvailable) return;
      const previousProgress = state.progress;
      const previousAnnotations = state.annotations;
      state.progress = mergeProgress(remote.progress || {}, previousProgress);
      state.favorites = new Set((remote.favorites || []).map(String));
      for (const [id, entry] of Object.entries(previousProgress || {})) {
        const localAt = timestampOf(entry?.favorite_updated_at || entry?.updated_at);
        const remoteAt = timestampOf(remote.progress?.[id]?.favorite_updated_at || remote.progress?.[id]?.updated_at);
        if (localAt > remoteAt && typeof entry?.favorite === "boolean") {
          if (entry.favorite) state.favorites.add(String(id)); else state.favorites.delete(String(id));
        }
      }
      state.annotations = { ...(remote.annotations || {}) };
      for (const [id, entry] of Object.entries(previousAnnotations || {})) {
        const localAt = timestampOf(entry?.updated_at);
        const remoteAt = timestampOf(remote.annotations?.[id]?.updated_at);
        const isEditing = noteDirty && String(currentAiQuestion()?.id || "") === String(id);
        if (isEditing || localAt > remoteAt) state.annotations[id] = entry;
      }
      state.remote_activity = remote.remote_activity || null;
      state.last_study = remote.last_study || null;
      serverRevision = remoteRevision;
      flushPersist();
      updateStats();
      refreshPickUI();
      renderMasteryChips();
      renderListStrip();
      if (state.view === "home") renderHome();
      if (state.view === "browse") {
        if (state.mode === "single") renderSingle();
        else renderFeed(false);
      }
      if (!noteDirty && state.aiOpen && state.aiTab === "note") renderQuestionNote();
      refreshHomeSyncCard();
    } catch { /* EventSource will reconnect and deliver the current revision again. */ }
  }

  function connectStateEvents() {
    if (location.protocol === 'https:') {
      const timer = setInterval(() => { if (document.visibilityState === 'visible') void refreshStateFromServerEvent(); }, 5000);
      window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
      return;
    }
    if (stateEventSource || !window.EventSource || !previewPrivateAllowed(false)) return;
    stateEventSource = new EventSource("./api/state/events");
    stateEventSource.onopen = () => {
      const status = document.getElementById("local-service-status");
      if (status) status.hidden = true;
      if (stateEventsDisconnected) {
        toast("本地记录同步已恢复");
        void refreshStateFromServerEvent();
      }
      stateEventsDisconnected = false;
    };
    stateEventSource.onerror = () => {
      stateEventsDisconnected = true;
      const status = document.getElementById("local-service-status");
      if (status) {
        status.textContent = "本地服务连接中断，正在自动重连；未提交记录仍保留在本机。";
        status.hidden = false;
      }
    };
    stateEventSource.addEventListener("state", (event) => {
      const revision = Number(JSON.parse(event.data || "{}").revision) || 0;
      if (revision > serverRevision) void refreshStateFromServerEvent();
    });
    window.addEventListener("pagehide", () => stateEventSource?.close(), { once: true });
  }

  function schedulePendingReplay() {
    if (pendingReplayTimer || !pendingHasAny() || pendingReplayAttempts >= 20) return;
    pendingReplayTimer = setTimeout(async () => {
      pendingReplayTimer = 0;
      if (!pendingHasAny()) { pendingReplayAttempts = 0; return; }
      pendingReplayAttempts += 1;
      if (!serverStateAvailable) await hydrateServerState();
      else await replayPendingAnnotations();
    }, 8000);
  }

  async function replayPendingAnnotations() {
    if (!serverStateAvailable || !PendingSync || pendingAnnotationSyncing) return;
    pendingAnnotationSyncing = true;
    try {
      for (const id of Object.keys(pendingJournal().annotations || {})) {
        const entry = pendingJournal().annotations[id];
        if (!entry) continue;
        const local = state.annotations[id];
        const markdown = timestampOf(local?.updated_at) > timestampOf(entry.updated_at)
          ? String(local.markdown || "") : entry.markdown;
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await fetch(`./api/state/questions/${encodeURIComponent(id)}/annotation`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "If-Match": String(serverRevision) },
            body: JSON.stringify({ markdown, revision: serverRevision }),
            signal: AbortSignal.timeout(10000),
          });
          if (response.status === 409 && attempt === 0) {
            const conflict = await response.json().catch(() => ({}));
            if (conflict.current) serverRevision = Number(conflict.current.revision) || serverRevision;
            continue;
          }
          if (!response.ok) throw new Error(`批注补写失败（HTTP ${response.status}）`);
          serverRevision = Number((await response.json()).revision) || serverRevision;
          PendingSync.clearAnnotation(id, markdown);
          break;
        }
      }
      if (!pendingHasAny()) pendingReplayAttempts = 0;
    } catch {
      schedulePendingReplay();
    } finally {
      pendingAnnotationSyncing = false;
      if (Object.keys(pendingJournal().annotations || {}).length) schedulePendingReplay();
    }
  }

  // 把待同步日志里尚未确认的逐题编辑重新排队（离线期间的收藏/错题/掌握度编辑）
  function replayPendingSync() {
    if (!serverStateAvailable || !PendingSync) return;
    try {
      const journal = pendingJournal();
      for (const [id, entry] of Object.entries(journal.questions || {})) {
        const patch = entry && entry.patch;
        if (patch && Object.keys(patch).length) queueQuestionSync(id, patch);
      }
    } catch { /* 待同步日志不可读时不影响正常加载 */ }
  }

  function scheduleServerStatePersist() {
    // 兼容旧调用点：不再使用整份 PUT。
  }

  async function persistServerState() {
    return null;
  }

  function queueQuestionSync(id, patch) {
    const key = String(id);
    if ("mastery" in patch && !patch.reviewed_at) patch = {
      ...patch, reviewed_at: new Date().toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    serverQuestionQueue.set(key, { ...(serverQuestionQueue.get(key) || {}), ...patch });
    // 本机已写入、服务端未确认 → 记入待同步日志（内存队列刷新即丢，日志不丢）
    if (PendingSync) { try { PendingSync.queueQuestion(key, patch); } catch {} }
    if (serverStateAvailable && serverStateHydrated) {
      if (serverQuestionTimer) clearTimeout(serverQuestionTimer);
      serverQuestionTimer = setTimeout(flushQuestionSync, 350);
    }
  }

  async function flushQuestionSync() {
    serverQuestionTimer = 0;
    if (!serverStateAvailable || serverStateSyncing || !serverQuestionQueue.size) return;
    serverStateSyncing = true;
    const entries = [...serverQuestionQueue.entries()];
    serverQuestionQueue.clear();
    const requeue = () => entries.forEach(([id, patch]) => serverQuestionQueue.set(id, { ...patch, ...(serverQuestionQueue.get(id) || {}) }));
    try {
      for (const [id, patch] of entries) {
        const response = await fetch(`./api/state/questions/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "If-Match": String(serverRevision) },
          body: JSON.stringify({ ...patch, revision: serverRevision, updated_at: new Date().toISOString() }),
        });
        if (response.status === 409) {
          const conflict = await response.json().catch(() => ({}));
          if (conflict.current) {
            serverRevision = Number(conflict.current.revision) || serverRevision;
            state.progress = mergeProgress(conflict.current.progress || {}, state.progress);
            // Keep pending local edits intact; retry patches against the new revision.
          }
          requeue();
          break;
        }
        if (!response.ok) throw new Error(`状态写入失败（HTTP ${response.status}）`);
        const result = await response.json();
        serverRevision = Number(result.revision) || serverRevision;
        if (PendingSync) { try { PendingSync.clearQuestion(id, patch); } catch {} }
      }
      if (!serverQuestionQueue.size) choiceSyncWarning = false;
    } catch {
      requeue();
      if (!choiceSyncWarning && entries.some(([, patch]) => 'last_ok' in patch)) {
        choiceSyncWarning = true;
        toast('作答状态尚未同步，已保留在本机，将自动重试');
      }
    } finally {
      serverStateSyncing = false;
      if (serverQuestionQueue.size && !serverQuestionTimer) serverQuestionTimer = setTimeout(flushQuestionSync, 900);
    }
  }

  function saveProgress() {
    state.savedAt = Date.now();
    updateStats();
    schedulePersist();
  }

  function loadMode() {
    // Single-question view is now the transient immersive state. Do not
    // restore the old persisted single mode without its focus shell.
    return "list";
  }

  function saveMode() {
    localStorage.setItem(MODE_KEY, state.mode);
  }

  function updateStats() {
    if (!state.manifest) return;
    const vals = Object.values(state.progress);
    const done = vals.filter((p) => p.mastery === "mastered").length;
    const seen = vals.filter((p) => p.seen).length;
    const forgot = vals.filter((p) => p.error_prone === true).length;
    const today = isoDate(new Date());
    const activeDates = new Set(vals.map((p) => timestampOf(p.updated_at)).filter(Boolean).map((at) => isoDate(new Date(at))));
    const todayCount = vals.filter((p) => practiceTimestamp(p) && isoDate(new Date(practiceTimestamp(p))) === today).length;
    let streak = 0;
    const cursor = new Date();
    while (activeDates.has(isoDate(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    els.stats.textContent = `共 ${state.manifest.total} 题 · 看过 ${seen} · 掌握 ${done}`;
    if (els.metricTotal) {
      const exam = new Date(2026, 11, 19);
      const days = Math.max(0, Math.ceil((exam.setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000));
      els.metricTotal.textContent = String(days);
    }
    if (els.metricSeen) els.metricSeen.textContent = String(todayCount);
    if (els.metricMastered) els.metricMastered.textContent = String(streak);
    if (els.metricForgot) els.metricForgot.textContent = String(state.manifest.total || forgot);
    updateBrowseProgress();
  }

  function updateBrowseProgress() {
    if (!state.queue.length) {
      els.browseProgress.hidden = true;
      return;
    }
    let seen = 0;
    let mastered = 0;
    for (const q of state.queue) {
      const p = progressOf(q.id);
      if (p.seen || p.answered || p.mastery) seen += 1;
      if (p.mastery === "mastered") mastered += 1;
    }
    els.browseProgress.hidden = false;
    const pct = Math.round((seen / state.queue.length) * 100);
    els.progressFill.style.width = `${pct}%`;
    els.progressLabel.textContent = `看过 ${seen}/${state.queue.length} · 掌握 ${mastered}`;
  }

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => els.toast.classList.add("hidden"), 1800);
  }

  const fetchInflight = new Map();

  async function fetchJSON(path) {
    if (fetchInflight.has(path)) return fetchInflight.get(path);
    const job = (async () => {
      const res = await fetch(path, { cache: "force-cache" });
      if (!res.ok) throw new Error(`加载失败 ${path}: ${res.status}`);
      return res.json();
    })();
    fetchInflight.set(path, job);
    try {
      return await job;
    } finally {
      fetchInflight.delete(path);
    }
  }

  function prefetchUrl(href) {
    if (!href || document.querySelector(`link[rel="prefetch"][href="${href}"]`)) return;
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.href = href;
    document.head.appendChild(link);
  }

  // 题库资源按内容哈希命名（assets/<sha256>.<ext>）；原生解析图片已外置成同样的文件，
  // 这里保留真实扩展名，避免把 .jpeg 误拼成 .png 而 404。
  const ASSET_EXTENSIONS = "png|jpe?g|webp|gif";
  function assetFileName(hash, ext) {
    return `${hash}.${String(ext || "png").toLowerCase().replace(/^jpg$/, "jpeg")}`;
  }
  function assetUrl(src) {
    if (!src) return src;
    if (src.startsWith("data:")) return src;
    if (/^https?:\/\//i.test(src)) {
      try {
        const url = new URL(src);
        const match = url.pathname.match(/question-assets\/([0-9a-fA-F]{64})/);
        if (match) return `./data/assets/${match[1]}.png`;
      } catch {}
      return "./assets/missing-image.svg";
    }
    const m = String(src).match(new RegExp(`(?:^|/)assets/([0-9a-fA-F]{64})(?:\\.(${ASSET_EXTENSIONS}))?$`, "i"));
    if (m) {
      return `./data/assets/${assetFileName(m[1], m[2])}`;
    }
    if (src.startsWith("assets/")) {
      const name = src.slice("assets/".length);
      const asset = name.match(new RegExp(`^([0-9a-fA-F]{64})\\.(${ASSET_EXTENSIONS})$`, "i"));
      if (asset) return `./data/assets/${assetFileName(asset[1], asset[2])}`;
      return `./data/assets/${name.replace(/\.png$/i, "")}.png`;
    }
    return src;
  }

  const safeRender = window.DaguanSafeRender.create({ assetUrl });
function renderMarkdown(text) { return safeRender.markdown(text); }

  // 原生解析（native_solution）：题库数据里已复核的 MinerU 排版片段。
  // 只走 html 清洗，不经过 marked/KaTeX，避免破坏原生 MathML。
  function nativeSolutionFragment(question) {
    const html = question?.native_solution?.html;
    return typeof html === "string" && html.trim() ? html : "";
  }

  function nativeSolutionCaption(question) {
    const source = question?.native_solution?.source || {};
    const file = String(source.file ?? "").trim();
    const document = file.endsWith("（原始图片）") ? file : source.document;
    const detail = [document, source.label].map((value) => String(value ?? "").trim()).filter(Boolean).join("/");
    return detail ? `<p class="native-solution-source">资料解析 · ${escapeHtml(detail)}</p>` : "";
  }

  function nativeSolutionBody(question) {
    const fragment = nativeSolutionFragment(question);
    if (!fragment) return "";
    return `${safeRender.html(fragment)}${nativeSolutionCaption(question)}`;
  }

function videoExplanationMarkup(q) {
    const categoryPath = String(q?.category_path || "");
    const questionId = String(q?.id ?? "");
    const entries = Array.isArray(state.videoMapping?.questions?.[questionId])
      ? state.videoMapping.questions[questionId]
      : [];
    const links = [];
    for (const entry of entries) {
      const bvid = String(entry?.bvid || "").trim();
      const page = Number(entry?.page);
      const seconds = Number(entry?.startSeconds);
      if (!/^BV[\w]+$/.test(bvid) || !Number.isInteger(page) || page < 1 || !Number.isFinite(seconds) || seconds < 0) continue;
      const url = new URL(`https://www.bilibili.com/video/${encodeURIComponent(bvid)}/`);
      url.searchParams.set("p", String(page));
      url.searchParams.set("t", String(Math.floor(seconds)));
      const time = formatVideoTime(seconds);
      const teacher = String(entry.teacher || "视频").trim();
      const title = String(entry.title || entry.seriesTitle || bvid).trim();
      links.push(`<a class="answer-video-link" data-video-teacher="${escapeHtml(teacher)}" href="${escapeHtml(url.toString())}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`${teacher} · ${title} · ${time}`)}">${escapeHtml(teacher)} · ${escapeHtml(title)} · ${escapeHtml(time)}<span aria-hidden="true"> ↗</span></a>`);
    }

    // Keep supporting the original Paradiyu schema and its existing linear algebra scope.
    const legacyMapping = state.paradiyuVideoMapping;
    if (categoryPath.startsWith("线性代数")) {
      const legacyEntry = legacyMapping?.questions?.[questionId];
      const seconds = Number(legacyEntry?.startSeconds);
      const videoUrl = String(legacyMapping?.videoUrl || "").trim();
      if (legacyEntry && Number.isFinite(seconds) && seconds >= 0 && videoUrl) {
        try {
          const url = new URL(videoUrl);
          url.searchParams.set("t", String(Math.floor(seconds)));
          const time = formatVideoTime(seconds);
          const title = String(legacyEntry.title || "").trim();
          links.unshift(`<a class="answer-video-link" data-video-teacher="帕拉迪宇" href="${escapeHtml(url.toString())}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(title || "在新标签页打开视频讲解")}">帕拉迪宇 · ${escapeHtml(time)}${title ? ` · ${escapeHtml(title)}` : ""}<span aria-hidden="true"> ↗</span></a>`);
        } catch { /* Ignore malformed legacy video URLs without breaking answers. */ }
      }
    }
    if (!links.length) return "";
    return `<div class="answer-block answer-video-block"><h3>视频讲解</h3><div class="answer-video-links">${links.join("")}</div></div>`;
  }

  function formatVideoTime(seconds) {
    const total = Math.floor(Number(seconds));
    if (!Number.isFinite(total) || total < 0) return "";
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remainder = total % 60;
    return hours
      ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
      : `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }

  function indexLectureVideoQuestions(mapping) {
    const index = {};
    for (const [questionId, entries] of Object.entries(mapping?.questions || {})) {
      for (const entry of Array.isArray(entries) ? entries : []) {
        const teacher = entry?.teacher;
        if (!teacher) continue;
        (index[teacher] ||= new Set()).add(String(questionId));
      }
    }
    return index;
  }

  function videoTeacherMatches(id, teacher, annotation) {
    const questionId = String(id);
    if (teacher === "帕拉迪宇讲过") {
      if (state.videoQuestionIdsByTeacher?.["帕拉迪宇"]?.has(questionId)) return true;
      return annotation?.chapter === "线性代数" && (state.paradiyuVideoQuestionIds || new Set()).has(questionId);
    }
    const teacherName = teacher.replace(/讲过$/, "");
    return Boolean(state.videoQuestionIdsByTeacher?.[teacherName]?.has(questionId));
  }

  function setView(name) {
    if (name !== "home") $("#legacy-welcome-card")?.remove();
    if (name !== "browse" && state.chapterMenuOpen) closeChapterMenu({ restoreFocus: false });
    state.view = name;
    els.home.classList.toggle("hidden", name !== "home");
    els.browse.classList.toggle("hidden", name !== "browse");
    els.searchView.classList.toggle("hidden", name !== "search");
    els.feature?.classList.toggle("hidden", name !== "feature");
    document.body.dataset.view = name;
    const toolsWorkspace = name === "feature" && state.feature === "tools";
    els.workspaceLearning?.classList.toggle("active", !toolsWorkspace);
    els.workspaceTools?.classList.toggle("active", toolsWorkspace);
    els.workspaceLearning?.setAttribute("aria-current", toolsWorkspace ? "false" : "page");
    els.workspaceTools?.setAttribute("aria-current", toolsWorkspace ? "page" : "false");
    document.querySelectorAll(".side-link").forEach((el) => {
      const specialNav = state.specialQueue === "todo" ? "mastery" : state.specialQueue === "forgot" ? "retest" : "";
      const active =
        (name === "home" && el.dataset.nav === "home") ||
        (name === "feature" && el.dataset.nav === state.feature) ||
        (name === "browse" && specialNav && el.dataset.nav === specialNav);
      el.classList.toggle("active", active);
    });
    updateChapterHeader();
  }

  function applyModeUI() {
    const list = state.mode === "list";
    const emptyChapter = state.view === "browse" && !state.specialQueue && !state.queue.length;
    els.listMode.classList.toggle("hidden", !list || emptyChapter);
    els.singleMode.classList.toggle("hidden", list || emptyChapter);
    setChapterEmptyState(emptyChapter);
    document.querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === state.mode);
    });
    document.body.dataset.mode = state.mode;
    updateChapterHeader();
  }

  function applyMode(mode) {
    if (mode !== "list" && mode !== "single") return;
    state.mode = mode;
    saveMode();
    applyModeUI();
    if (state.view === "browse" && state.queue.length) {
      if (mode === "list") renderFeed(true);
      else renderSingle();
    }
  }

  function setMode(mode) {
    if (mode !== "list" && mode !== "single") return;
    if (mode === "single") {
      enterFocusMode();
      return;
    }
    if (state.focusMode) {
      exitFocusMode();
      return;
    }
    applyMode(mode);
  }

  function findCat(id, nodes = state.categories, trail = []) {
    for (const n of nodes) {
      const t = trail.concat(n);
      if (String(n.id) === String(id)) return t;
      const hit = findCat(id, n.children || [], t);
      if (hit) return hit;
    }
    return null;
  }

  function categoryChildren(node, isRoot = false) {
    const children = Array.isArray(node?.children) ? node.children : [];
    if (isRoot && ["836", "2500"].includes(String(node.id))) {
      return children.filter((child) => child.name === "数三");
    }
    return children;
  }

  function isCategoryLeaf(node) {
    return categoryChildren(node).length === 0;
  }

  function flattenCategoryLeaves(nodes = state.categories, trail = [], isRoot = true, output = []) {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (isRoot && String(node.id) === "orphan") continue;
      const nextTrail = trail.concat(node);
      const children = categoryChildren(node, isRoot);
      if (children.length) flattenCategoryLeaves(children, nextTrail, false, output);
      else if (String(node.id) !== "orphan") output.push({ node, trail: nextTrail });
    }
    return output;
  }

  function categoryLeafEntry(id) {
    return flattenCategoryLeaves().find((entry) => String(entry.node.id) === String(id)) || null;
  }

  function chapterRootForTrail(trail) {
    return trail?.[1] || trail?.[0] || null;
  }

  function chapterLeavesFor(id) {
    const trail = findCat(id);
    if (!trail?.length) return [];
    const root = chapterRootForTrail(trail);
    if (!root) return [];
    return flattenCategoryLeaves([root], trail.slice(0, trail.indexOf(root)), false);
  }

  function chapterPathIdsFor(id) {
    return (findCat(id) || []).map((node) => String(node.id));
  }

  function chapterPathNames(ids = state.chapterPathIds) {
    const names = [];
    let nodes = state.categories;
    for (const id of ids) {
      const node = (Array.isArray(nodes) ? nodes : []).find((item) => String(item.id) === String(id));
      if (!node) break;
      names.push(node.name === "模拟哥专区" ? "模拟卷" : node.name);
      nodes = categoryChildren(node, names.length === 1);
    }
    return names;
  }

  function chapterScopedQuestionIds(id) {
    return state.catQuestions[String(id)] || [];
  }

  function setChapterEmptyState(visible, copy = "父级章节只用于展开目录，选择最末级小节后开始刷题。") {
    const empty = Boolean(visible);
    els.chapterEmpty?.classList.toggle("hidden", !empty);
    els.pickBar?.classList.toggle("hidden", empty);
    if (els.chapterEmptyCopy) els.chapterEmptyCopy.textContent = copy;
    if (empty) {
      els.listMode?.classList.add("hidden");
      els.singleMode?.classList.add("hidden");
    }
  }

  function updateChapterHeader() {
    const browsingLeaf = state.view === "browse" && state.currentCatId != null && !state.specialQueue;
    const browsePage = state.view === "browse";
    els.browseNavLeading?.classList.toggle("hidden", state.view !== "browse");
    els.chapterPicker?.classList.toggle("hidden", !browsePage);
    if (els.chapterTrigger) els.chapterTrigger.disabled = !browsePage;
    if (els.chapterTriggerLabel) {
      const entry = browsingLeaf ? categoryLeafEntry(state.currentCatId) : null;
      els.chapterTriggerLabel.textContent = entry?.node?.name || (state.specialQueue === "forgot" ? "错题复测" : state.specialQueue === "todo" ? "掌握地图" : "选择小节");
    }

    const showSectionNav = browsingLeaf && state.queue.length > 0;
    if (els.chapterSectionNav) els.chapterSectionNav.hidden = !showSectionNav;
    if (!showSectionNav) return;

    const leaves = chapterLeavesFor(state.currentCatId);
    const currentIndex = leaves.findIndex((entry) => String(entry.node.id) === String(state.currentCatId));
    const completed = state.queue.filter((question) => {
      const progress = progressOf(question.id);
      return progress.seen === true || progress.mastery !== "not_started";
    }).length;
    if (els.chapterProgressTop) els.chapterProgressTop.textContent = `${completed} / ${state.queue.length}`;
    if (els.prevSection) els.prevSection.disabled = currentIndex <= 0;
    if (els.nextSection) els.nextSection.disabled = currentIndex < 0 || currentIndex >= leaves.length - 1;
  }

  function syncChapterScopeUI() {
    document.querySelectorAll("[data-chapter-scope]").forEach((button) => {
      button.classList.toggle("active", button.dataset.chapterScope === state.scope);
      button.setAttribute("aria-pressed", String(button.dataset.chapterScope === state.scope));
    });
  }

  function renderChapterMenu() {
    if (!els.chapterColumns) return;
    const columns = document.createDocumentFragment();
    let nodes = state.categories.filter((node) => String(node.id) !== "orphan");
    let path = [];
    let depth = 0;
    while (nodes.length) {
      const columnDepth = depth;
      const columnPath = path.slice();
      const column = document.createElement("div");
      column.className = "chapter-column";
      column.setAttribute("role", "listbox");
      column.dataset.chapterDepth = String(columnDepth);
      column.setAttribute("aria-label", columnDepth === 0 ? "学科" : `${columnPath[columnPath.length - 1]?.name || "章节"}下级`);
      const heading = document.createElement("div");
      heading.className = "chapter-column-title";
      heading.textContent = columnDepth === 0 ? "学科" : columnPath[columnPath.length - 1]?.name || "章节";
      column.appendChild(heading);

      const selectedId = state.chapterPathIds[columnDepth];
      let selectedNode = null;
      nodes.forEach((node) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "chapter-item";
        button.setAttribute("role", "option");
        button.dataset.chapterId = String(node.id);
        const children = categoryChildren(node, columnDepth === 0);
        const branch = children.length > 0;
        button.classList.toggle("has-children", branch);
        button.classList.toggle("active", String(node.id) === String(selectedId));
        button.setAttribute("aria-selected", String(String(node.id) === String(selectedId)));
        if (branch) button.setAttribute("aria-expanded", String(String(node.id) === String(selectedId)));

        const label = document.createElement("span");
        label.className = "chapter-item-label";
        label.textContent = node.name === "模拟哥专区" ? "模拟卷" : node.name;
        button.appendChild(label);
        const count = Number(node.question_count || chapterScopedQuestionIds(node.id).length || 0);
        if (count > 0) {
          const countEl = document.createElement("small");
          countEl.className = "chapter-item-count";
          countEl.textContent = String(count);
          button.appendChild(countEl);
        }
        if (branch) button.insertAdjacentHTML("beforeend", '<svg class="ui-icon chapter-item-chevron" aria-hidden="true"><use href="#icon-chevron"></use></svg>');
        button.addEventListener("click", () => {
          state.chapterPathIds = state.chapterPathIds.slice(0, columnDepth).concat(String(node.id));
          if (branch) {
            state.chapterMenuRootId = String(node.id);
            renderChapterMenu();
          } else {
            selectChapterLeaf(node, columnPath.concat(node));
          }
        });
        column.appendChild(button);
        if (String(node.id) === String(selectedId)) selectedNode = node;
      });
      columns.appendChild(column);
      if (!selectedNode || !categoryChildren(selectedNode, columnDepth === 0).length) break;
      path = path.concat(selectedNode);
      nodes = categoryChildren(selectedNode, columnDepth === 0);
      depth += 1;
    }
    els.chapterColumns.replaceChildren(columns);
    syncChapterScopeUI();
    if (els.chapterMenuPath) {
      const names = chapterPathNames();
      const fragment = document.createDocumentFragment();
      const addPathButton = (label, length, current = false) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "chapter-path-button";
        button.textContent = label;
        button.dataset.chapterPathLength = String(length);
        if (current) button.setAttribute("aria-current", "page");
        button.addEventListener("click", () => setChapterPathLength(length));
        fragment.appendChild(button);
      };
      addPathButton("学科", 0, names.length === 0);
      names.forEach((name, index) => {
        const separator = document.createElement("span");
        separator.className = "chapter-path-separator";
        separator.textContent = "/";
        separator.setAttribute("aria-hidden", "true");
        fragment.appendChild(separator);
        addPathButton(name, index + 1, index === names.length - 1);
      });
      els.chapterMenuPath.replaceChildren(fragment);
    }
    if (els.chapterMenuBack) els.chapterMenuBack.disabled = state.chapterPathIds.length === 0;
    if (els.chapterMenuTitle) {
      const names = chapterPathNames();
      els.chapterMenuTitle.textContent = names[names.length - 1] || "选择一个小节";
    }
    requestAnimationFrame(() => {
      if (els.chapterColumns) els.chapterColumns.scrollLeft = els.chapterColumns.scrollWidth;
      const activeItems = [...(els.chapterColumns?.querySelectorAll(".chapter-item.active") || [])];
      const active = activeItems[activeItems.length - 1];
      active?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  function setChapterPathLength(length, { focus = true } = {}) {
    const nextLength = Math.max(0, Math.min(state.chapterPathIds.length, Number(length) || 0));
    state.chapterPathIds = state.chapterPathIds.slice(0, nextLength);
    state.chapterMenuRootId = state.chapterPathIds[state.chapterPathIds.length - 1] || null;
    renderChapterMenu();
    if (!focus) return;
    requestAnimationFrame(() => {
      const last = els.chapterColumns?.lastElementChild;
      const selected = last?.querySelector(".chapter-item.active");
      (selected || last?.querySelector(".chapter-item"))?.focus();
    });
  }

  function openChapterMenu(rootId = null) {
    if (!els.chapterMenu || !state.categories.length) return;
    state.chapterMenuOpen = true;
    const baseId = rootId != null ? rootId : state.currentCatId;
    state.chapterPathIds = baseId != null ? chapterPathIdsFor(baseId) : [];
    state.chapterMenuRootId = baseId == null ? null : String(baseId);
    els.chapterMenu.classList.remove("hidden");
    els.chapterTrigger?.setAttribute("aria-expanded", "true");
    renderChapterMenu();
    requestAnimationFrame(() => {
      const last = els.chapterColumns?.lastElementChild;
      const selected = last?.querySelector(".chapter-item.active");
      (selected || last?.querySelector(".chapter-item"))?.focus();
    });
  }

  function closeChapterMenu({ restoreFocus = true } = {}) {
    state.chapterMenuOpen = false;
    els.chapterMenu?.classList.add("hidden");
    els.chapterTrigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) els.chapterTrigger?.focus();
  }

  function closeMoreMenu({ restoreFocus = false } = {}) {
    els.topbarMore?.classList.add("hidden");
    els.moreTrigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) els.moreTrigger?.focus();
  }

  function focusChapterItem(column, index) {
    const items = [...(column?.querySelectorAll(".chapter-item") || [])];
    if (!items.length) return;
    const next = items[Math.max(0, Math.min(items.length - 1, index))];
    next.focus();
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function handleChapterMenuKeydown(event) {
    if (!state.chapterMenuOpen) return;
    const active = event.target.closest?.(".chapter-item");
    const columns = [...(els.chapterColumns?.querySelectorAll(".chapter-column") || [])];
    const currentColumn = active?.closest(".chapter-column") || columns[columns.length - 1];
    const items = [...(currentColumn?.querySelectorAll(".chapter-item") || [])];
    const currentIndex = Math.max(0, items.indexOf(active));

    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const targetIndex = event.key === "ArrowDown" ? currentIndex + 1 : event.key === "ArrowUp" ? currentIndex - 1 : event.key === "Home" ? 0 : items.length - 1;
      focusChapterItem(currentColumn, targetIndex);
      return;
    }
    if (event.key === "ArrowRight" && active?.classList.contains("has-children")) {
      event.preventDefault();
      active.click();
      requestAnimationFrame(() => focusChapterItem(els.chapterColumns?.lastElementChild, 0));
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (state.chapterPathIds.length) {
        setChapterPathLength(state.chapterPathIds.length - 1);
      }
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      if (active) {
        event.preventDefault();
        active.click();
      }
    }
  }

  async function selectChapterLeaf(node, trail) {
    if (!isCategoryLeaf(node)) return;
    if (els.chapterMenuFeedback) els.chapterMenuFeedback.textContent = "加载小节题目…";
    const ok = await openCategory(node.id, null, { fromChapterMenu: true, silent: true });
    if (ok) closeChapterMenu({ restoreFocus: false });
    else if (els.chapterMenuFeedback) els.chapterMenuFeedback.textContent = "当前题库范围下没有可用题目，请切换“完整 / 核心 / 真题”。";
  }

  function findAdjacentChapter(delta, acrossSubject = false) {
    if (!state.currentCatId || state.specialQueue) return null;
    const leaves = acrossSubject ? flattenCategoryLeaves([(findCat(state.currentCatId) || [])[0]].filter(Boolean)) : chapterLeavesFor(state.currentCatId);
    const currentIndex = leaves.findIndex((entry) => String(entry.node.id) === String(state.currentCatId));
    if (currentIndex < 0) return null;
    for (let index = currentIndex + delta; index >= 0 && index < leaves.length; index += delta) {
      const entry = leaves[index];
      if ((state.catQuestions[String(entry.node.id)] || []).length) return entry;
    }
    return null;
  }

  async function goToAdjacentChapter(delta, { acrossSubject = false, atEnd = false } = {}) {
    if (!state.currentCatId || state.specialQueue) return false;
    const leaves = acrossSubject ? flattenCategoryLeaves([(findCat(state.currentCatId) || [])[0]].filter(Boolean)) : chapterLeavesFor(state.currentCatId);
    const currentIndex = leaves.findIndex((entry) => String(entry.node.id) === String(state.currentCatId));
    if (currentIndex < 0) return false;
    for (let index = currentIndex + delta; index >= 0 && index < leaves.length; index += delta) {
      const entry = leaves[index];
      const ok = await openCategory(entry.node.id, null, { silent: true });
      if (ok) {
        if (atEnd) {
          state.index = state.queue.length - 1;
          renderSingle();
          recordCurrentVisit();
          queueLastStudyPosition();
        }
        return true;
      }
    }
    toast(delta < 0 ? "已经是本章第一节" : "已经是本章最后一节");
    updateChapterHeader();
    return false;
  }

  function progressOf(id) {
    return state.progress[String(id)] || {};
  }

  function cardState(id) {
    const key = String(id);
    if (!state.cardUI.has(key)) {
      state.cardUI.set(key, { showAnswer: false, selected: new Set() });
    }
    return state.cardUI.get(key);
  }

  function setMastery(id, mastery) {
    if (!previewPrivateAllowed()) return;
    const key = String(id);
    const cur = state.progress[key] || {};
    const at = Date.now();
    const nextMastery = canonicalMastery(mastery);
    if (nextMastery !== "not_started") window.DaguanStudyActivity?.study(key, studyChapterDetails());
    state.progress[key] = { ...cur, mastery: nextMastery, error_prone: nextMastery === "not_known" || cur.error_prone === true, seen: true, last_practiced_at: at, updated_at: at, mastery_updated_at: at };
    delete state.progress[key].legacy_mastery;
    queueQuestionSync(key, { mastery: nextMastery, seen: true, last_practiced_at: at });
    saveProgress();
    refreshCardChrome(id);
    if (state.mode === "single") {
      renderMasteryChips();
      renderListStrip();
    }
    updateChapterHeader();
  }

  function toggleBlocked(id) {
    if (!previewPrivateAllowed()) return;
    const key = String(id);
    const cur = state.progress[key] || {};
    const blocked = cur.blocked !== true;
    const at = Date.now();
    state.progress[key] = { ...cur, blocked, blocked_updated_at: at, updated_at: at };
    saveProgress();
    queueQuestionSync(key, { blocked });
    renderMasteryChips();
    renderBlockedSettings();
    if (state.view === "browse" && state.mode === "list" && !state.specialQueue) renderFeed(true);
  }

  function renderBlockedSettings() {
    const list = $("#legacy-blocked-questions");
    if (!list) return;
    list.replaceChildren();
    for (const [id, entry] of Object.entries(state.progress)) {
      if (entry.blocked !== true) continue;
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.className = "btn ghost";
      button.type = "button";
      button.textContent = `恢复题号 ${id}`;
      button.addEventListener("click", () => toggleBlocked(id));
      row.append(button);
      list.append(row);
    }
    if (!list.childElementCount) {
      const row = document.createElement("li");
      row.textContent = "暂无已拉黑题目。";
      list.append(row);
    }
  }

  function markSeen(id) {
    // 预览访客可以浏览和作答；自动记录“已看”不应把进入题目变成权限门槛。
    if (!previewPrivateAllowed(false)) return;
    const key = String(id);
    const cur = state.progress[key] || {};
    const at = Date.now();
    const lastPractice = timestampOf(cur.last_practiced_at);
    const practicedToday = lastPractice && isoDate(new Date(lastPractice)) === isoDate(new Date(at));
    if (!cur.seen || !practicedToday) {
      state.progress[key] = { ...cur, seen: true, last_practiced_at: at, updated_at: at };
      queueQuestionSync(key, { seen: true, last_practiced_at: at });
      saveProgress();
      refreshCardChrome(id);
      updateChapterHeader();
    }
  }

  function studyChapterDetails() {
    return { chapter_id: state.currentCatId, chapter_name: state.crumb || '未分类' };
  }

  function markAnswered(id, ok, automaticSingle = false) {
    // 预览模式下作答仍可进行，只是不保存私人刷题记录。
    if (!previewPrivateAllowed(false)) return;
    const key = String(id);
    const cur = state.progress[key] || {};
    const at = Date.now();
    window.DaguanStudyActivity?.answer(key, !!ok, automaticSingle, studyChapterDetails());
    if (automaticSingle && !ok && !isFavorite(key)) window.DaguanStudyActivity?.favorite(key, 'automatic', studyChapterDetails());
    const autoPatch = automaticSingle ? ChoiceGrading.patch(ok, cur, isFavorite(key), at) : {};
    if (automaticSingle && autoPatch.favorite) state.favorites.add(key);
    state.progress[key] = {
      ...cur,
      seen: true,
      answered: true,
      last_ok: !!ok,
      last_practiced_at: at,
      updated_at: at,
      mastery: cur.mastery || "needs_practice",
      error_prone: ok ? cur.error_prone === true : true,
      ...autoPatch,
    };
    queueQuestionSync(key, { error_prone: state.progress[key].error_prone === true, seen: true, answered: true, last_ok: !!ok, last_practiced_at: at, ...autoPatch });
    if (automaticSingle) {
      saveFavorites();
      if (!serverStateAvailable) toast('作答状态尚未同步，已保留在本机，将自动重试');
    }
    saveProgress();
    refreshCardChrome(id);
    updateChapterHeader();
  }

  function refreshCardChrome(id) {
    const card = els.qFeed?.querySelector(`.q-card[data-id="${CSS.escape(String(id))}"]`);
    if (!card) {
      updateBrowseProgress();
      return;
    }
    const p = progressOf(id);
    card.dataset.mastery = p.mastery || "not_started";
    if (p.seen) card.dataset.seen = "1";
    const badge = card.querySelector(".mastery-badge");
    if (badge) {
      const m = p.mastery || "not_started";
      badge.textContent = MASTERY_LABEL[m] || m;
      badge.dataset.mastery = m;
    }
    const errorBadge = card.querySelector(".attention-mark");
    if (errorBadge) errorBadge.classList.toggle("hidden", p.error_prone !== true);
    card.querySelector("[data-error-toggle]")?.classList.toggle("active", p.error_prone === true);
    card.querySelectorAll(".chip[data-mastery]").forEach((el) => {
      el.classList.toggle("active", el.dataset.mastery === (p.mastery || "not_started"));
    });
    updateBrowseProgress();
  }

  const shardInflight = new Map();

  async function ensureShard(name) {
    if (state.shards.has(name)) return state.shards.get(name);
    if (shardInflight.has(name)) return shardInflight.get(name);
    const meta = state.manifest.shards[name];
    if (!meta) throw new Error("未知分片: " + name);
    const job = (async () => {
      const list = await fetchJSON(`${DATA}/${meta.file}`);
      const map = new Map(list.map((q) => [q.id, q]));
      state.shards.set(name, map);
      return map;
    })();
    shardInflight.set(name, job);
    try {
      return await job;
    } finally {
      shardInflight.delete(name);
    }
  }

  let indexesReady = null;

  function ensureIndexes() {
    if (state.idIndex && Object.keys(state.idIndex).length) return Promise.resolve();
    if (!indexesReady) {
      indexesReady = Promise.all([
        fetchJSON(`${DATA}/category_questions.json`),
        fetchJSON(`${DATA}/id_index.json`),
      ]).then(([catQuestions, idIndex]) => {
        state.catQuestions = catQuestions;
        state.idIndex = idIndex;
      });
    }
    return indexesReady;
  }

  function prefetchCategory(catId) {
    ensureIndexes().then(() => {
      const ids = state.catQuestions[String(catId)] || [];
      const names = new Set();
      for (const id of ids) {
        const n = state.idIndex[String(id)];
        if (n) names.add(n);
      }
      for (const name of names) {
        const meta = state.manifest && state.manifest.shards[name];
        if (meta) prefetchUrl(`${DATA}/${meta.file}`);
      }
    }).catch(() => {});
  }

  function questionMarkdown(q) {
    const parts = [];
    if (q.stem) parts.push(String(q.stem).trim());
    const opts = q.options || [];
    if (opts.length) {
      parts.push(
        opts
          .map((opt, i) => {
            const lab = opt.label || String.fromCharCode(65 + i);
            return `${lab}. ${opt.content_md || ""}`.trimEnd();
          })
          .join("\n")
      );
    }
    if (q.answer) parts.push(`答案\n${String(q.answer).trim()}`);
    if (q.explanation) parts.push(`解析\n${String(q.explanation).trim()}`);
    return parts.filter(Boolean).join("\n\n") + "\n";
  }

  async function copyQuestionMarkdown(q) {
    if (!q) return;
    const ok = await copyText(questionMarkdown(q));
    toast(ok ? "已复制题目和答案" : "复制失败");
  }

  function favHas(id) {
    const f = state.favorites;
    if (!f) return false;
    if (typeof f.has === "function") return f.has(String(id));
    return (Array.isArray(f) ? f : []).some((x) => String(x) === String(id));
  }
  function sourceMeta(q) {
    const src = String(q.source || "");
    const exam = /数学一|数一/.test(src) ? "数一" : /数学二|数二/.test(src) ? "数二" : /数学三|数三/.test(src) ? "数三" : null;
    const y = src.match(/(19|20)\d{2}/);
    let srcType = "讲义习题";
    if (/880/.test(src)) srcType = "880题";
    else if (/660/.test(src)) srcType = "660题";
    else if (/模拟/.test(src)) srcType = "模拟卷";
    else if (/(真题|历年)/.test(src) || (exam && y)) srcType = "真题";
    return { exam, src: srcType, year: y ? Number(y[0]) : null, type: String(q.type || "").trim() };
  }
  function isRealExamQuestion(q) {
    return /历年真题/.test(String(q?.category_path || ""))
      || /(?:19|20)\d{2}\s*(?:年)?\s*(?:数学|数)[一二三]/.test(String(q?.source || ""));
  }
  function sourceTaxonomy() {
    return (typeof window !== "undefined" && window.DaguanSourceTaxonomy) || null;
  }
  function sourceIndexOf(id) {
    if (!state.questionSources) return undefined;
    return state.questionSources.get(String(id));
  }
  async function loadQuestionSourceIndex() {
    if (state.questionSources !== undefined) return state.questionSources;
    state.questionSources = null;
    try {
      const list = state.searchIndex || (await fetchJSON(`${DATA}/search_index.json`));
      const map = new Map();
      for (const item of Array.isArray(list) ? list : []) {
        if (item && item.id !== undefined) map.set(String(item.id), String(item.source || ""));
      }
      state.questionSources = map.size ? map : null;
    } catch {
      state.questionSources = null;
    }
    return state.questionSources;
  }
  // 细目（sys:/book:）与旧版粗桶（真题/880题/…）都要能命中：先按原文细目判，再回退旧值。
  function advSourceMatch(selected, id, A) {
    const coarse = A ? A.src : null;
    const taxonomy = sourceTaxonomy();
    const src = sourceIndexOf(id);
    if (taxonomy && src !== undefined) {
      if (taxonomy.matches(selected, src)) return true;
      return coarse ? selected.includes(coarse) : false;
    }
    return selected.includes(coarse);
  }
  function buildSourceFacet(annotations) {
    const taxonomy = sourceTaxonomy();
    if (!taxonomy || !state.questionSources) return null;
    const systemCounts = new Map();
    const bookCounts = new Map();
    for (const id of Object.keys(annotations || {})) {
      const src = sourceIndexOf(id);
      if (src === undefined) continue;
      let result;
      try {
        result = taxonomy.classify(src);
      } catch {
        continue;
      }
      for (const s of new Set(result.systems || [])) systemCounts.set(s, (systemCounts.get(s) || 0) + 1);
      for (const b of new Set(result.books || [])) bookCounts.set(b, (bookCounts.get(b) || 0) + 1);
    }
    const options = [];
    for (const group of taxonomy.options()) {
      const count = systemCounts.get(group.system.id) || 0;
      if (!count) continue;
      options.push({ name: group.key, label: `${group.system.emoji ? group.system.emoji + " " : ""}${group.system.label}`, count, depth: 0 });
      const subs = (group.books || [])
        .map((entry) => ({ name: entry.key, label: entry.book.label, count: bookCounts.get(entry.book.id) || 0, depth: 1 }))
        .filter((option) => option.count > 0)
        .sort((a, b) => b.count - a.count);
      options.push(...subs);
    }
    return options.length ? { dim: "题源", options } : null;
  }
  function advFilterActive() {
    const f = state.advFilter || {};
    return Object.values(f).some((arr) => (arr || []).length);
  }
  function annExam(v) {
    return v.exam ? "数学" + String(v.exam).slice(-1) : null;
  }
  function advFilterMatchAnnot(id, A) {
    const f = state.advFilter || {};
    if (!advFilterActive()) return true;
    if (!A) return false;
    const videoTeachers = f["视频讲解"] || [];
    if (videoTeachers.length && !videoTeachers.some((teacher) => videoTeacherMatches(id, teacher, A))) return false;
    if ((f["快捷入口"] || []).length && !f["快捷入口"].includes(A.src)) return false;
    if ((f["题源"] || []).length && !advSourceMatch(f["题源"], id, A)) return false;
    if ((f["章节"] || []).length && !f["章节"].includes(A.chapter)) return false;
    if ((f["知识点"] || []).length && !(A.kps || []).some((k) => f["知识点"].includes(k))) return false;
    if ((f["题型"] || []).length) {
      const t = A.luna_type || A.type;
      const primary = (A.kps || [])[0] || null;
      if (!f["题型"].includes(t) && !(primary && f["题型"].includes(primary))) return false;
    }
    if ((f["解题方法"] || []).length && !(A.methods || []).some((k) => f["解题方法"].includes(k))) return false;
    if ((f["考试类别"] || []).length && !f["考试类别"].includes(annExam(A))) return false;
    if ((f["题目形式"] || []).length && !f["题目形式"].includes(A.format)) return false;
    if ((f["难度"] || []).length && !f["难度"].includes(A.difficulty)) return false;
    if ((f["掌握状态"] || []).length) {
      const p = progressOf(id);
      const tags = [p.mastery];
      if (p.error_prone) tags.push("易错");
      if (favHas(id)) tags.push("已收藏");
      const mapped = { ...MASTERY_LABEL, learning: "不熟练" };
      const norm = f["掌握状态"].map((t) => mapped[t] || t);
      if (!norm.some((t) => tags.includes(t))) return false;
    }
    return true;
  }
  function advFilterMatch(q) {
    const A = state.bankTags && state.bankTags.annotations ? state.bankTags.annotations[String(q.id)] : null;
    return advFilterMatchAnnot(q.id, A || { src: sourceMeta(q).src, chapter: null, kps: [], type: null, methods: [], exam: sourceMeta(q).exam, format: null, difficulty: null });
  }
  function masteryFacetCounts() {
    const c = { "未开始": 0, "不会": 0, "不熟练": 0, "已掌握": 0, "易错": 0, "已收藏": 0 };
    const ann = (state.bankTags && state.bankTags.annotations) || {};
    for (const id of Object.keys(ann)) {
      const p = progressOf(id);
      c[MASTERY_LABEL[p.mastery]] += 1;
      if (p.error_prone) c["易错"] += 1;
      if (favHas(id)) c["已收藏"] += 1;
    }
    return c;
  }
  function renderFilterFacet(dim) {
    const box = $("#filter-options");
    if (!box) return;
    document.querySelectorAll("#filter-tabs .filter-tab").forEach((b) => b.classList.toggle("active", b.textContent === dim));
    const facet = (state._facets || []).find((x) => x.dim === dim);
    if (!facet) return;
    box.innerHTML = "";
    for (const o of facet.options) {
      const lab = document.createElement("label");
      lab.className = o.depth ? "filter-option filter-option-sub" : "filter-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.dataset.dim = dim;
      input.dataset.name = o.name;
      input.checked = ((state.advFilter || {})[dim] || []).includes(o.name);
      const label = document.createElement("span");
      label.textContent = o.label || o.name;
      const count = document.createElement("small");
      count.textContent = o.count;
      lab.append(input, label, count);
      box.appendChild(lab);
    }
  }
  function onFilterOptionChange(event) {
    const input = event.target;
    if (!input.dataset || !input.dataset.dim) return;
    const dim = input.dataset.dim;
    state.advFilter = state.advFilter || {};
    const arr = new Set(state.advFilter[dim] || []);
    if (input.checked) arr.add(input.dataset.name);
    else arr.delete(input.dataset.name);
    state.advFilter[dim] = Array.from(arr);
    updateFilterCount();
  }
  async function loadAnnotationsData() {
    const tryJson = async (url) => {
      const res = await fetch(url);
      const txt = await res.text();
      window.__fraw = { url: url.slice(-30), status: res.status, head: txt.slice(0, 120) };
      if (!res.ok) return null;
      const j = JSON.parse(txt);
      return j && j.annotations && Object.keys(j.annotations).length ? j : null;
    };
    for (const u of ["./data/annotations.json?v=5", "./data/annotations.json"]) {
      try { const j = await tryJson(u); if (j) return j; } catch (e) { window.__ferr = String(e); }
    }
    return await new Promise((resolve) => {
      try {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "./data/annotations.json?t=" + Date.now(), true);
        xhr.onload = () => { try { const j = JSON.parse(xhr.responseText); resolve(j.annotations && Object.keys(j.annotations).length ? j : null); } catch { resolve(null); } };
        xhr.onerror = () => resolve(null);
        xhr.send();
      } catch { resolve(null); }
    });
  }
  async function loadParadiyuVideoData() {
    try {
      const res = await fetch("./data/paradiyu-linear-video.json");
      if (!res.ok) return new Set();
      const data = await res.json();
      state.paradiyuVideoMapping = data;
      return new Set((Array.isArray(data.questionIds) ? data.questionIds : []).map(String));
    } catch {
      return new Set();
    }
  }
  async function loadLectureVideoData() {
    try {
      const res = await fetch("./data/lecture-video-mappings.json");
      if (!res.ok) return { schemaVersion: 1, questions: {} };
      return await res.json();
    } catch {
      return { schemaVersion: 1, questions: {} };
    }
  }
  async function openFilterDialog() {
    if (!state.bankTags || !state.paradiyuVideoQuestionIds || !state.videoQuestionIdsByTeacher) {
      const [bankTags, paradiyuVideoQuestionIds, videoMapping] = await Promise.all([
        state.bankTags ? Promise.resolve(state.bankTags) : loadAnnotationsData(),
        state.paradiyuVideoQuestionIds ? Promise.resolve(state.paradiyuVideoQuestionIds) : loadParadiyuVideoData(),
        state.videoQuestionIdsByTeacher ? Promise.resolve(state.videoMapping) : loadLectureVideoData(),
      ]);
      state.bankTags = bankTags;
      state.paradiyuVideoQuestionIds = paradiyuVideoQuestionIds;
      state.videoMapping = videoMapping || { schemaVersion: 1, questions: {} };
      state.videoQuestionIdsByTeacher = indexLectureVideoQuestions(state.videoMapping);
      window.__fdbg = { hasAnn: !!state.bankTags, keys: state.bankTags ? Object.keys(state.bankTags.annotations || {}).length : -1, facets: state.bankTags ? (state.bankTags.facets || []).length : -1 };
    }
    if (!state.advFilter) {
      try { state.advFilter = JSON.parse(localStorage.getItem("daguan_adv_filter_v1") || "{}"); } catch { state.advFilter = {}; }
    }
    {
      const DIMS = ["快捷入口", "题源", "章节", "知识点", "题型", "解题方法", "考试类别", "题目形式", "难度", "视频讲解", "掌握状态"];
      const clean = {};
      for (const d of DIMS) {
        if (Array.isArray(state.advFilter[d]) && state.advFilter[d].length) clean[d] = state.advFilter[d];
      }
      state.advFilter = clean;
    }
    document.querySelectorAll("#btn-adv-filter, #btn-adv-filter-top").forEach((btn) => btn.classList.toggle("active", advFilterActive()));
    window.__fdbg = { hasAnn: !!state.bankTags, keys: state.bankTags ? Object.keys(state.bankTags.annotations || {}).length : -1, facets: state.bankTags ? (state.bankTags.facets || []).length : -1 };
    await loadQuestionSourceIndex();
    const tabs = $("#filter-tabs");
    if (tabs && !tabs.childElementCount && state.bankTags) {
      const facets = (state.bankTags.facets || []).map((x) => x);
      const annotations = state.bankTags.annotations || {};
      const sourceFacet = buildSourceFacet(annotations);
      if (sourceFacet) {
        const sourceIndex = facets.findIndex((x) => x.dim === "题源");
        if (sourceIndex >= 0) facets[sourceIndex] = sourceFacet;
        else facets.push(sourceFacet);
      }
      const countVideoTeacher = (teacher) => [...(state.videoQuestionIdsByTeacher?.[teacher] || [])].filter((id) => annotations[id]).length;
      const paradiyuIds = new Set([...(state.videoQuestionIdsByTeacher?.["帕拉迪宇"] || [])]);
      for (const id of state.paradiyuVideoQuestionIds || []) {
        if (annotations[id]?.chapter === "线性代数") paradiyuIds.add(String(id));
      }
      const paradiyuCount = [...paradiyuIds].filter((id) => annotations[id]).length;
      facets.push({ dim: "视频讲解", options: [
        { name: "帕拉迪宇讲过", count: paradiyuCount },
        { name: "李艳芳讲过", count: countVideoTeacher("李艳芳") },
        { name: "汤家凤讲过", count: countVideoTeacher("汤家凤") },
        { name: "没咋了讲过", count: countVideoTeacher("没咋了") },
        { name: "喻老讲过", count: countVideoTeacher("喻老") },
        { name: "拉普拉丝儿讲过", count: countVideoTeacher("拉普拉丝儿") },
        { name: "千羽讲过", count: countVideoTeacher("千羽") },
        { name: "郭伟讲过", count: countVideoTeacher("郭伟") },
        { name: "唐祥祥讲过", count: countVideoTeacher("唐祥祥") },
        { name: "锋哥讲过", count: countVideoTeacher("锋哥") },
        { name: "夜雨讲过", count: countVideoTeacher("夜雨") },
        { name: "小吴学长讲过", count: countVideoTeacher("小吴学长") },
        { name: "姜晓千讲过", count: countVideoTeacher("姜晓千") },
        { name: "陈汉讲过", count: countVideoTeacher("陈汉") },
        { name: "处江湖之远呀讲过", count: countVideoTeacher("处江湖之远呀") },
        { name: "焦导JLU讲过", count: countVideoTeacher("焦导JLU") },
        { name: "一只柠檬讲过", count: countVideoTeacher("一只柠檬") },
        { name: "吃尽天下面讲过", count: countVideoTeacher("吃尽天下面") },
      ] });
      const mc = masteryFacetCounts();
      facets.push({ dim: "掌握状态", options: Object.entries(mc).map(([name, count]) => ({ name, count })) });
      state._facets = facets;
      for (const f of facets) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "filter-tab";
        b.textContent = f.dim;
        b.addEventListener("click", () => renderFilterFacet(f.dim));
        tabs.appendChild(b);
      }
      renderFilterFacet(facets[0].dim);
    }
    openSheet("dlg-filter");
    updateFilterCount();
    const box = $("#filter-options");
    if (box && !box.dataset.bound) {
      box.dataset.bound = "1";
      box.addEventListener("change", onFilterOptionChange);
      box.addEventListener("click", (e) => {
        const t = e.target;
        window.__fclick = { tag: t.tagName, dim: t.dataset ? t.dataset.dim : undefined, name: t.dataset ? t.dataset.name : undefined, x: Math.round(e.clientX), y: Math.round(e.clientY) };
      }, true);
    }
  }
  async function updateFilterCount() {
    const el = $("#f-match-count");
    if (!el) return;
    const ann = (state.bankTags && state.bankTags.annotations) || {};
    let n = 0;
    for (const [id, A] of Object.entries(ann)) {
      if (advFilterMatchAnnot(id, A)) n += 1;
    }
    el.textContent = String(n);
  }
  function persistAdvFilter() {
    localStorage.setItem("daguan_adv_filter_v1", JSON.stringify(state.advFilter || {}));
    document.querySelectorAll("#btn-adv-filter, #btn-adv-filter-top").forEach((btn) => btn.classList.toggle("active", advFilterActive()));
  }
  async function applyFilterDialog() {
    persistAdvFilter();
    closeSheet("dlg-filter");
    if (state.currentCatId != null) await openCategory(state.currentCatId, null, { silent: true });
    else toast(advFilterActive() ? "筛选已生效，进入小节后按条件过滤" : "筛选已清空");
  }
  function clearFilterDialog() {
    state.advFilter = {};
    persistAdvFilter();
    renderFilterFacet(document.querySelector("#filter-tabs .filter-tab.active")?.textContent || "快捷入口");
    updateFilterCount();
    if (state.currentCatId != null) openCategory(state.currentCatId, null, { silent: true });
  }
  async function getQuestion(id) {
    const name = state.idIndex[String(id)];
    if (!name) return null;
    const map = await ensureShard(name);
    return map.get(Number(id)) || map.get(id) || null;
  }

  async function loadQueueQuestions(ids) {
    const byShard = new Map();
    for (const id of ids) {
      const name = state.idIndex[String(id)];
      if (!name) continue;
      if (!byShard.has(name)) byShard.set(name, []);
      byShard.get(name).push(id);
    }
    await Promise.all([...byShard.keys()].map((n) => ensureShard(n)));
    const out = [];
    for (const id of ids) {
      const q = await getQuestion(id);
      if (q) out.push(q);
    }
    return out;
  }

  function filterQuestions(qs) {
    return qs.filter((q) => {
      if ((state.filterCore || state.scope === "core") && !q.is_core) return false;
      if (state.scope === "real" && !isRealExamQuestion(q)) return false;
      if (state.filterTodo) {
        const p = progressOf(q.id);
        if (p.mastery === "mastered") return false;
      }
      if (!advFilterMatch(q)) return false;
      return true;
    });
  }

  function renderTree(nodes = state.categories, depth = 0) {
    const frag = document.createDocumentFragment();
    const list = Array.isArray(nodes) ? nodes : [];
    const chinese = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
    let childIndex = 0;
    for (const n of list) {
      if (depth === 0 && String(n.id) === "orphan") continue;
      const wrap = document.createElement("div");
      wrap.className = "cat-node";
      wrap.dataset.id = n.id;
      wrap.dataset.depth = String(depth);

      const root = depth === 0;
      const sourceChildren = Array.isArray(n.children) ? n.children : [];
      const children = root && ["836", "2500"].includes(String(n.id))
        ? sourceChildren.filter((child) => child.name === "数三")
        : sourceChildren;
      const hasKids = root && children.length > 0;
      const row = document.createElement("div");
      row.className = "cat-line";

      const twisty = root ? document.createElement("button") : null;
      if (twisty) {
        twisty.type = "button";
        twisty.className = "cat-twisty";
        twisty.textContent = hasKids ? "⌄" : "";
        twisty.disabled = !hasKids;
        twisty.setAttribute("aria-label", "展开/折叠");
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cat-row";
      btn.dataset.catId = n.id;
      if (String(state.currentCatId) === String(n.id)) btn.classList.add("active");
      const label = root ? (n.name === "模拟哥专区" ? "模拟卷" : n.name) : `${chinese[childIndex] ? `（${chinese[childIndex]}）` : ""}${escapeHtml(n.name)}`;
      btn.innerHTML = `<span class="cat-name">${root ? escapeHtml(label) : label}</span>`;

      const kids = document.createElement("div");
      kids.className = "cat-children";
      if (hasKids) kids.appendChild(renderTree(children, depth + 1));

      if (twisty) {
        twisty.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!hasKids) return;
          const collapsed = kids.classList.toggle("collapsed");
          twisty.textContent = collapsed ? "›" : "⌄";
        });
      }
      if (root) {
        btn.addEventListener("click", () => {
          if (!hasKids) return;
          const collapsed = kids.classList.toggle("collapsed");
          if (twisty) twisty.textContent = collapsed ? "›" : "⌄";
        });
      } else {
        btn.addEventListener("pointerenter", () => prefetchCategory(n.id), { once: true });
        btn.addEventListener("click", () => openCategory(n.id));
      }

      if (twisty) row.append(btn, twisty);
      else row.append(btn);
      wrap.append(row);
      if (hasKids) wrap.append(kids);
      frag.appendChild(wrap);
      if (!root) childIndex += 1;
    }
    return frag;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function paintTree() {
    els.catTree.innerHTML = "";
    els.catTree.appendChild(renderTree(state.categories, 0));
  }

  function renderHome() {
    els.homeCards.innerHTML = "";
    for (const n of state.categories) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "home-card";
      const done = countMasteredInCat(n.id);
      const total = n.question_count || 0;
      const pct = total ? Math.round((done / total) * 100) : 0;
      b.innerHTML = `
        <div class="home-card-top">
          <strong>${escapeHtml(n.name)}</strong>
          <span class="home-card-count">${total} 题</span>
        </div>
        <div class="home-card-bar"><i style="width:${pct}%"></i></div>
        <span class="home-card-meta">${done ? `已掌握 ${done}` : "尚未开始"}</span>`;
      b.addEventListener("pointerenter", () => prefetchCategory(n.id), { once: true });
      b.addEventListener("click", () => openCategory(n.id));
      els.homeCards.appendChild(b);
    }
    renderHeroProgress();
    renderActivityHeatmap();
    updateStats();
  }

  function showLegacyWelcomeOnce() {
    if (localStorage.getItem("daguan_welcome_once_v2") === "1") return;
    localStorage.setItem("daguan_welcome_once_v2", "1");
    const card = document.createElement("section");
    card.className = "guide-card-entry home-welcome";
    card.id = "legacy-welcome-card";
    card.innerHTML = `<div><strong>欢迎来到大观园</strong><p>先从科目选一章做题；需要时打开页面内教程。</p></div><div class="guide-actions"><button type="button" class="btn primary" id="legacy-welcome-guide">查看教程</button><button type="button" class="btn" id="legacy-welcome-dismiss">我先自己看看</button></div>`;
    els.home.prepend(card);
    card.querySelector("#legacy-welcome-guide").addEventListener("click", () => openFeaturePage("usage-guide"));
    card.querySelector("#legacy-welcome-dismiss").addEventListener("click", () => card.remove());
  }

  function renderActivityHeatmap() {
    const grid = $("#heatmap-grid");
    if (!grid) return;
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = new Date(end);
    start.setDate(start.getDate() - 10 * 7 - end.getDay());
    const counts = new Map();
    const remoteCounts = extractActivityCounts(state.remote_activity);
    for (const [date, count] of remoteCounts) counts.set(date, count);
    for (const progress of Object.values(state.progress)) {
      const time = practiceTimestamp(progress);
      if (!time) continue;
      const date = new Date(time);
      if (Number.isNaN(date.getTime())) continue;
      const key = isoDate(date);
      if (!counts.has(key)) counts.set(key, (counts.get(key) || 0) + 1);
    }
    const summary = $("#heatmap-summary");
    if (summary) summary.textContent = `已记录 ${[...counts.values()].filter((count) => count > 0).length} 个作答日`;
    const fragment = document.createDocumentFragment();
    for (let week = 0; week < 11; week += 1) {
      for (let day = 0; day < 7; day += 1) {
        const date = new Date(start);
        date.setDate(start.getDate() + week * 7 + day);
        const count = counts.get(isoDate(date)) || 0;
        const cell = document.createElement("i");
        cell.className = "heatmap-cell";
        cell.dataset.level = count >= 8 ? "4" : count >= 5 ? "3" : count >= 3 ? "2" : count >= 1 ? "1" : "0";
        cell.title = `${isoDate(date)} · ${count} 题`;
        fragment.appendChild(cell);
      }
    }
    grid.replaceChildren(fragment);
  }

  function extractActivityCounts(value) {
    const counts = new Map();
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(visit); return; }
      for (const [key, value] of Object.entries(node)) {
        const dateMatch = String(key).match(/^\d{4}-\d{2}-\d{2}$/);
        if (dateMatch) {
          const count = typeof value === "number" ? value : Number(value?.count ?? value?.total ?? value?.practice_count ?? 0);
          if (Number.isFinite(count)) counts.set(key, count);
        } else if (value && typeof value === "object") {
          const date = String(value.date ?? value.day ?? value.activity_date ?? "");
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            const count = Number(value.count ?? value.total ?? value.practice_count ?? value.questions ?? 0);
            if (Number.isFinite(count)) counts.set(date, count);
          }
          visit(value);
        }
      }
    };
    visit(value);
    return counts;
  }

  function renderHeroProgress() {
    const chapter = $("#hero-chapter");
    const date = $("#hero-date");
    if (!chapter || !date) return;
    const records = Object.values(state.progress);
    const latest = records.reduce((current, item) => timestampOf(item.updated_at) > timestampOf(current?.updated_at) ? item : current, null);
    const savedTrail = state.last_study?.category_id != null ? findCat(state.last_study.category_id) : null;
    const savedLeaf = savedTrail?.[savedTrail.length - 1];
    const canResume = Boolean(savedLeaf && isCategoryLeaf(savedLeaf) && state.last_study?.question_id != null);
    const startButton = $("#btn-start");
    if (startButton) {
      startButton.textContent = canResume ? "继续" : "练习这一节";
      startButton.title = canResume ? "从上次刷题的位置继续" : "从推荐章节开始练习";
    }
    const resumeLeaf = (() => {
      if (canResume) return savedLeaf;
      const current = state.currentCatId ? findCat(state.currentCatId) : null;
      const node = current?.[current.length - 1];
      if (node && isCategoryLeaf(node)) return node;
      return flattenCategoryLeaves()[0]?.node || null;
    })();
    if (resumeLeaf) state.heroRecommendCatId = resumeLeaf.id;
    chapter.textContent = state.crumb && state.crumb !== "选择左侧分类开始" ? state.crumb : (resumeLeaf ? resumeLeaf.name : "选择一个章节开始学习");
    date.textContent = latest?.updated_at ? `最近作答 ${isoDate(new Date(timestampOf(latest.updated_at)))}；完成官网同步后可跨设备接续。` : "进度已自动保存在本机；完成官网同步后可跨设备接续。";
    const exam = new Date(2026, 11, 19);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((exam - today) / 86400000);
    const daysEl = $("#exam-days");
    if (daysEl) daysEl.textContent = days > 0 ? `还有 ${days} 天` : days === 0 ? "就是今天" : "已结束";
  }

  function hasSavedLearningPosition() {
    return Boolean(
      state.last_study?.category_id != null &&
      state.last_study?.question_id != null &&
      findCat(state.last_study.category_id)?.length
    );
  }

  async function resumeSavedLearningPosition() {
    if (!hasSavedLearningPosition()) return false;
    const trail = findCat(state.last_study.category_id);
    const leaf = trail?.[trail.length - 1];
    if (!leaf || !isCategoryLeaf(leaf)) return false;
    if (state.focusMode) exitFocusMode();
    applyMode("list");
    const opened = await openCategory(leaf.id, state.last_study.question_id, { silent: true });
    if (!opened) return false;
    if (state.last_study.mode === "single") {
      setMode("single");
      queueLastStudyPosition();
    }
    return true;
  }

  function countMasteredInCat(catId) {
    const ids = state.catQuestions[String(catId)] || [];
    let n = 0;
    for (const id of ids) {
      if (progressOf(id).mastery === "mastered") n += 1;
    }
    return n;
  }

  async function openCategory(catId, startId = null, { silent = false } = {}) {
    await ensureIndexes();
    const trail = findCat(catId) || [];
    const node = trail[trail.length - 1];
    if (!node) {
      if (!silent) toast("章节不存在");
      return false;
    }

    if (!isCategoryLeaf(node)) {
      state.specialQueue = null;
      state.currentCatId = null;
      state.chapterPathIds = trail.map((item) => String(item.id));
      state.chapterMenuRootId = String(node.id);
      state.crumb = trail.map((item) => item.name).join(" / ") || "练习";
      state.queue = [];
      state.index = 0;
      setView("browse");
      els.crumb.textContent = `${state.crumb} · 请选择小节`;
      els.browseHeading.textContent = state.crumb;
      els.browseSub.textContent = "选择最末级小节开始刷题";
      paintTree();
      setNavActive(null);
      applyModeUI();
      openChapterMenu(node.id);
      return false;
    }

    const ids = (state.catQuestions[String(node.id)] || []).filter(id => progressOf(id).blocked !== true);
    if (!ids.length) {
      if (!silent) toast("该小节暂无题目");
      return false;
    }

    const title = trail.map((item) => item.name).join(" / ") || "练习";
    els.crumb.textContent = title + " · 加载中…";
    let qs = await loadQueueQuestions(ids);
    qs = filterQuestions(qs);
    if (!qs.length) {
      if (!silent) toast("当前题库范围下没有可用题目");
      return false;
    }

    state.specialQueue = null;
    state.currentCatId = String(node.id);
    state.chapterPathIds = trail.map((item) => String(item.id));
    state.chapterMenuRootId = String(node.id);
    state.crumb = title;
    beginBrowse(qs, title, startId);
    queueLastStudyPosition();
    return true;
  }

  async function loadRetestSummary() {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const response = await fetch(`./api/retest?${new URLSearchParams({ timeZone })}`, { cache: "no-store" });
    if (!response.ok) throw new Error("暂时无法读取复测计划");
    return response.json();
  }

  async function openSpecial(kind, retestIds = null) {
    await ensureIndexes();
    if (kind === "retest" && !retestIds) {
      try { retestIds = (await loadRetestSummary()).due.map(row => row.id); }
      catch (error) { toast(error.message); return; }
    }
    const ids = retestIds || Object.keys(state.progress).filter((id) => {
      const p = state.progress[id];
      if (p.blocked === true) return false;
      if (kind === "todo") return p.mastery && p.mastery !== "mastered";
      if (kind === "forgot") return p.error_prone === true;
      return false;
    });

    // also include seen-but-not-mastered for todo if none marked
    if (kind === "todo" && !ids.length) {
      for (const [id, p] of Object.entries(state.progress)) {
        if (p.seen && p.mastery !== "mastered" && p.blocked !== true) ids.push(id);
      }
    }

    const title = kind === "retest" ? "到期复测" : kind === "forgot" ? "易错题" : "未掌握";
    state.crumb = title;
    els.crumb.textContent = title + " · 加载中…";

    if (!ids.length) {
      toast(kind === "retest" ? "当前没有到期的复测题" : kind === "forgot" ? "还没有标记易错的题" : "还没有未掌握的题");
      els.crumb.textContent = title;
      setView("home");
      return;
    }

    let qs = await loadQueueQuestions(ids.filter(id => progressOf(id).blocked !== true));
    qs = filterQuestions(qs);
    if (!qs.length) {
      toast("筛选后没有题目");
      setView("home");
      return;
    }
    state.specialQueue = kind;
    state.currentCatId = null;
    paintTree();
    setNavActive(kind);
    beginBrowse(qs, title, null);
  }

  function setNavActive(kind) {
    const navKind = kind === "todo" ? "mastery" : kind === "forgot" ? "retest" : kind;
    document.querySelectorAll(".side-link").forEach((el) => {
      const nav = el.dataset.nav;
      el.classList.toggle(
        "active",
        (kind === null && nav === "home" && state.view === "home") ||
          (navKind && nav === navKind)
      );
    });
  }

  function beginBrowse(qs, title, startId) {
    state.queue = qs;
    state.index = 0;
    state.cardUI = new Map();
    state.renderedCount = 0;
    state.showAnswer = false;
    state.selected = new Set();

    if (startId != null) {
      const i = qs.findIndex((q) => Number(q.id) === Number(startId));
      if (i >= 0) state.index = i;
    }
    clearAiForQuestion(state.queue[state.index] || null);
    recordCurrentVisit();

    setView("browse");
    applyModeUI();
    els.crumb.textContent = `${title} · ${qs.length} 题`;
    els.browseHeading.textContent = title;
    els.browseSub.textContent = `共 ${qs.length} 题` + (state.mode === "list" ? " · 列表连续浏览" : " · 沉浸单题");
    updateBrowseProgress();

    if (state.mode === "list") {
      // if jumping to a specific id, ensure it's in the first batch window
      if (startId != null && state.index > 0) {
        state.renderedCount = 0;
        renderFeed(true);
        // expand pages until target is rendered
        while (state.renderedCount <= state.index && state.renderedCount < state.queue.length) {
          appendFeedPage();
        }
        requestAnimationFrame(() => {
          const el = els.qFeed.querySelector(`.q-card[data-id="${CSS.escape(String(startId))}"]`);
          if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      } else {
        renderFeed(true);
      }
    } else {
      renderSingle();
    }
    let historyScrollTimer;
    els.main.onscroll = () => {
      if (state.view !== "browse" || state.mode !== "list") return;
      clearTimeout(historyScrollTimer);
      historyScrollTimer = setTimeout(() => {
        const cards = [...els.qFeed.querySelectorAll(".q-card")];
        const top = els.main.getBoundingClientRect().top + 100;
        const card = cards.filter(item => item.getBoundingClientRect().top <= top).at(-1) || cards[0];
        const index = card ? state.queue.findIndex(question => String(question.id) === card.dataset.id) : -1;
        if (index < 0 || index === state.index) return;
        state.index = index;
        recordCurrentVisit();
        queueLastStudyPosition();
      }, 180);
    };

    if (window.innerWidth <= 900) els.sidebar.classList.remove("open");
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
    updateChapterHeader();
  }

  function currentQ() {
    return state.queue[state.index] || null;
  }

  function recordCurrentVisit() {
    const question = currentQ();
    if (question) void window.DaguanVisitHistory?.visit(question.id, state.currentCatId == null ? null : state.chapterPathIds?.[0] || null, state.currentCatId);
  }

  /* ---------- LIST MODE ---------- */

  function renderFeed(reset) {
    window.DaguanStudyActivity?.beginFeed(state.queue.map(q => q.id));
    if (reset) {
      els.qFeed.innerHTML = "";
      state.renderedCount = 0;
      feedLoading = false;
    }
    ensureFeedSentinel();
    appendFeedPage();
    refreshPickUI();
  }

  let feedLoading = false;
  let feedSentinelObs = null;
  let chapterTransitioning = false;

  function ensureFeedSentinel() {
    let tip = document.getElementById("feed-sentinel");
    if (!tip) {
      tip = document.createElement("div");
      tip.id = "feed-sentinel";
      tip.className = "feed-sentinel";
      tip.setAttribute("aria-hidden", "true");
      els.feedFoot.before(tip);
    }
    if (!feedSentinelObs && "IntersectionObserver" in window) {
      feedSentinelObs = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          if (state.view !== "browse" || state.mode !== "list") return;
          if (els.loadMore.disabled || feedLoading) return;
          appendFeedPage();
        },
        { root: null, rootMargin: "240px 0px", threshold: 0 }
      );
      feedSentinelObs.observe(tip);
    }
    return tip;
  }

  function appendFeedPage() {
    if (feedLoading) return false;
    const start = state.renderedCount;
    const end = Math.min(state.queue.length, start + PAGE_SIZE);
    if (start >= end) {
      if (start > 0) {
        els.feedStatus.textContent = "已全部加载";
        els.loadMore.disabled = true;
      }
      return false;
    }

    feedLoading = true;
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      if (state.currentCatId && !state.specialQueue && progressOf(state.queue[i].id).blocked === true) continue;
      frag.appendChild(buildCard(state.queue[i], i));
    }
    els.qFeed.appendChild(frag);
    state.renderedCount = end;

    const remain = state.queue.length - end;
    els.loadMore.disabled = remain <= 0;
    els.feedStatus.textContent =
      remain > 0
        ? `已显示 ${end} / ${state.queue.length} · 还有 ${remain} 题`
        : `共 ${state.queue.length} 题 · 已全部显示`;

    observeCards();
    ensureFeedSentinel();
    renderShortcutHints();

    // unlock after paint; next page only when sentinel intersects again
    requestAnimationFrame(() => {
      setTimeout(() => {
        feedLoading = false;
      }, 280);
    });
    return true;
  }

  let cardObserver = null;
  function observeCards() {
    if (!("IntersectionObserver" in window)) {
      // fallback: mark all rendered
      els.qFeed.querySelectorAll(".q-card").forEach((c) => markSeen(c.dataset.id));
      return;
    }
    if (!cardObserver) {
      cardObserver = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (e.isIntersecting) {
              markSeen(e.target.dataset.id);
              cardObserver.unobserve(e.target);
            }
          }
        },
        { root: null, rootMargin: "80px", threshold: 0.2 }
      );
    }
    els.qFeed.querySelectorAll(".q-card:not([data-observed])").forEach((c) => {
      c.dataset.observed = "1";
      cardObserver.observe(c);
    });
  }

  function buildCard(q, index) {
    const ui = cardState(q.id);
    const p = progressOf(q.id);
    const mastery = p.mastery || "not_started";
    const li = document.createElement("li");
    li.className = "q-card dg-question-card";
    li.dataset.id = q.id;
    li.dataset.mastery = mastery;
    if (p.seen) li.dataset.seen = "1";
    li.id = `q-${q.id}`;

    const picked = isPicked(q.id);
    if (picked) li.classList.add("is-picked");

    const head = document.createElement("div");
    head.className = "q-card-head";
    head.innerHTML = `
      <div class="q-card-index">
        <label class="pick-check" title="勾选导出">
          <input type="checkbox" data-pick-id="${escapeHtml(q.id)}" ${picked ? "checked" : ""} />
        </label>
        <span class="q-num">${escapeHtml(index + 1)}</span>
        <span class="mastery-badge" data-mastery="${escapeHtml(mastery)}">${escapeHtml(MASTERY_LABEL[mastery])}</span>
        <button type="button" class="attention-mark ${p.error_prone ? "" : "hidden"}" data-error-toggle="${escapeHtml(q.id)}" aria-pressed="${p.error_prone === true}">易错</button>
      </div>
      <div class="q-card-meta">${escapeHtml(q.source || "未知来源")} · ${escapeHtml(TYPE_LABEL[q.type] || q.type || "题目")} · #${escapeHtml(q.id)}</div>`;
    head.querySelector("[data-pick-id]").addEventListener("change", (e) => {
      setPicked(q.id, e.target.checked);
    });

    head.querySelector("[data-error-toggle]")?.addEventListener("click", () => setErrorProne(q.id, !progressOf(q.id).error_prone));

    const path = document.createElement("div");
    path.className = "q-path";
    path.textContent = q.category_path || "";

    const stem = document.createElement("div");
    stem.className = "md q-stem";
    stem.innerHTML = renderMarkdown(q.stem);

    const options = Array.isArray(q.options) && q.options.length ? document.createElement("div") : null;
    if (options) {
      options.className = "question-options dg-question__choices";
      renderOptionsInto(options, q, ui);
    }

    const actions = document.createElement("div");
    actions.className = "q-actions";
    const ansBtn = document.createElement("button");
    ansBtn.type = "button";
    ansBtn.className = "btn primary";
    ansBtn.dataset.shortcutLabel = "answer";
    ansBtn.innerHTML = shortcutButtonMarkup(ui.showAnswer ? "隐藏答案" : "显示答案", "answer");
    ansBtn.addEventListener("click", () => {
      ui.showAnswer = !ui.showAnswer;
      if (ui.showAnswer) {
        if (previewPrivateAllowed(false)) window.DaguanStudyActivity?.reveal(q.id);
        const ok = gradeChoice(q, ui.selected);
        if (ok != null) markAnswered(q.id, ok);
        else markSeen(q.id);
      }
      // re-render this card body parts
      rebuildCardBody(li, q, index);
    });

    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    focusBtn.className = "btn secondary";
    focusBtn.dataset.shortcutLabel = "focus";
    focusBtn.innerHTML = shortcutButtonMarkup("进入沉浸", "focus");
    focusBtn.title = "在沉浸模式中打开本题";
    focusBtn.addEventListener("click", () => {
      state.index = index;
      recordCurrentVisit();
      setMode("single");
    });

    const aiBtn = document.createElement("button");
    aiBtn.type = "button";
    aiBtn.className = "btn ai-action";
    aiBtn.dataset.shortcutLabel = "ai";
    aiBtn.innerHTML = shortcutButtonMarkup("AI 解答", "ai", iconMarkup("spark"));
    aiBtn.addEventListener("click", () => openAiForQuestion(q));

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn ghost";
    copyBtn.dataset.shortcutLabel = "copy";
    copyBtn.innerHTML = shortcutButtonMarkup("复制题目和答案", "copy");
    copyBtn.title = "复制本题源 Markdown";
    copyBtn.addEventListener("click", () => copyQuestionMarkdown(q));

    const favoriteBtn = document.createElement("button");
    favoriteBtn.type = "button";
    favoriteBtn.className = "btn ghost";
    favoriteBtn.dataset.shortcutLabel = "favorite";
    favoriteBtn.dataset.favoriteId = String(q.id);
    favoriteBtn.innerHTML = shortcutButtonMarkup(isFavorite(q.id) ? "已收藏" : "收藏", "favorite");
    favoriteBtn.setAttribute("aria-pressed", String(isFavorite(q.id)));
    if (isFavorite(q.id)) favoriteBtn.classList.add("active");
    favoriteBtn.addEventListener("click", () => setFavorite(q.id, !isFavorite(q.id)));

    const noteBtn = document.createElement("button");
    noteBtn.type = "button";
    noteBtn.className = "btn ghost";
    noteBtn.dataset.shortcutLabel = "note";
    noteBtn.innerHTML = shortcutButtonMarkup("批注", "note", iconMarkup("note"));
    noteBtn.addEventListener("click", () => openNoteForQuestion(q));

    actions.append(ansBtn, focusBtn, aiBtn, copyBtn, favoriteBtn, noteBtn);

    const masteryRow = document.createElement("div");
    masteryRow.className = "mastery-row dg-mastery-control";
    masteryRow.innerHTML = `<span class="mastery-label">掌握程度</span>`;
    for (const [index, key] of MASTERY_CHOICES.entries()) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.dataset.shortcutLabel = `mastery${index + 1}`;
      chip.dataset.mastery = key;
      chip.innerHTML = shortcutButtonMarkup(MASTERY_LABEL[key], chip.dataset.shortcutLabel);
      if (key === mastery) chip.classList.add("active");
      chip.addEventListener("click", () => setMastery(q.id, key));
      masteryRow.appendChild(chip);
    }
    const blockMenu = document.createElement("details");
    blockMenu.innerHTML = '<summary>更多</summary>';
    const blockButton = document.createElement("button");
    blockButton.type = "button";
    blockButton.className = "chip";
    blockButton.textContent = progressOf(q.id).blocked ? "取消拉黑" : "拉黑本题";
    blockButton.addEventListener("click", () => {
      toggleBlocked(q.id);
      blockMenu.open = false;
      blockButton.textContent = progressOf(q.id).blocked ? "取消拉黑" : "拉黑本题";
    });
    blockMenu.append(blockButton);
    masteryRow.append(blockMenu);
    const errorToggle = document.createElement("button");
    errorToggle.type = "button";
    errorToggle.className = "chip danger";
    errorToggle.dataset.shortcutLabel = "error";
    errorToggle.dataset.errorToggle = q.id;
    errorToggle.innerHTML = shortcutButtonMarkup("易错", "error");
    errorToggle.setAttribute("aria-pressed", String(p.error_prone === true));
    if (p.error_prone === true) errorToggle.classList.add("active");
    errorToggle.addEventListener("click", () => setErrorProne(q.id, !progressOf(q.id).error_prone));
    masteryRow.appendChild(errorToggle);

    const answerBox = document.createElement("div");
    answerBox.className = "answer-box" + (ui.showAnswer ? "" : " hidden");
    if (ui.showAnswer) {
      const nativeBody = nativeSolutionBody(q);
      answerBox.innerHTML = `
        <div class="answer-block">
          <h3>答案</h3>
          <div class="md">${renderMarkdown(q.answer || "（无答案）")}</div>
        </div>
        <div class="answer-block">
          <h3>解析</h3>
          ${nativeBody ? `<div class="native-solution">${nativeBody}</div>` : `<div class="md">${renderMarkdown(q.explanation || "（无解析）")}</div>`}
        </div>
        ${videoExplanationMarkup(q)}`;
    }

    li.append(head, path, stem, ...(options ? [options] : []), actions, masteryRow, answerBox);
    prepareNativeImageZoom(li);
    refreshFavoriteUI();
    return li;
  }

  function rebuildCardBody(li, q, index) {
    const next = buildCard(q, index);
    li.replaceWith(next);
    next.dataset.observed = "1";
    // keep in view roughly
  }

  function renderOptionsInto(container, q, ui) {
    container.innerHTML = "";
    const opts = q.options || [];
    const multi = q.type === "multiple_choice";
    opts.forEach((opt, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "opt";
      const lab = opt.label || String.fromCharCode(65 + i);
      const L = lab.toUpperCase();
      b.innerHTML = `<span class="opt-lab">${escapeHtml(lab)}</span><div class="md">${renderMarkdown(opt.content_md || "")}</div>`;
      if (ui.selected.has(L)) b.classList.add("selected");
      if (ui.showAnswer && q.correct_labels && q.correct_labels.length) {
        if (q.correct_labels.map((x) => String(x).toUpperCase()).includes(L)) b.classList.add("correct");
        else if (ui.selected.has(L)) b.classList.add("wrong");
      }
      b.addEventListener("click", () => {
        if (ChoiceGrading.answer(q)) {
          const unchanged = ui.selected.size === 1 && ui.selected.has(L);
          if (unchanged && ui.showAnswer) return;
          ui.selected = new Set([L]);
          if (!unchanged) markAnswered(q.id, ChoiceGrading.grade(q, ui.selected), true);
          if (previewPrivateAllowed(false)) window.DaguanStudyActivity?.reveal(q.id);
          ui.showAnswer = true;
          const card = container.closest('.q-card');
          const idx = state.queue.findIndex(x => String(x.id) === String(q.id));
          if (card) rebuildCardBody(card, q, idx >= 0 ? idx : 0);
          return;
        }
        if (multi) {
          if (ui.selected.has(L)) ui.selected.delete(L);
          else ui.selected.add(L);
        } else {
          ui.selected = new Set([L]);
        }
        if (ui.selected.has(L) && previewPrivateAllowed(false)) window.DaguanStudyActivity?.study(q.id, studyChapterDetails());
        // update selection styles without full rebuild when answer hidden
        if (!ui.showAnswer) {
          container.querySelectorAll(".opt").forEach((el) => el.classList.remove("selected"));
          if (multi) {
            // rebuild simple
            renderOptionsInto(container, q, ui);
          } else {
            b.classList.add("selected");
          }
        } else {
          const card = container.closest(".q-card");
          const idx = state.queue.findIndex((x) => Number(x.id) === Number(q.id));
          if (card) rebuildCardBody(card, q, idx >= 0 ? idx : 0);
        }
      });
      container.appendChild(b);
      decorateSingleChoiceOption(b, q, L, ui.selected, ui.showAnswer);
    });
    ChoiceGrading.feedback(container, ui.showAnswer ? ChoiceGrading.grade(q, ui.selected) : null);
  }

  /* ---------- SINGLE MODE ---------- */

  function renderSingle() {
    const q = currentQ();
    if (!q) return;
    window.DaguanStudyActivity?.beginSingle(q.id);
    clearAiForQuestion(q);
    const p = progressOf(q.id);
    markSeen(q.id);

    els.qPos.textContent = `${state.index + 1} / ${state.queue.length}`;
    els.qSource.textContent = q.source || "未知来源";
    els.qType.textContent = TYPE_LABEL[q.type] || q.type || "题目";
    els.qId.textContent = `#${q.id}`;
    $("#q-single-num").textContent = state.index + 1;
    $("#q-card-meta").textContent = `${q.source || "未知来源"} · ${TYPE_LABEL[q.type] || q.type || "题目"} · #${q.id}`;
    const badge = $("#single-mastery-badge");
    if (badge) { badge.textContent = MASTERY_LABEL[p.mastery || "not_started"]; badge.dataset.mastery = p.mastery || "not_started"; }
    $("#single-error-badge")?.classList.toggle("hidden", p.error_prone !== true);
    els.qPath.textContent = q.category_path || "";
    els.qStem.innerHTML = renderMarkdown(q.stem);

    els.qOptions.innerHTML = "";
    els.qOptions.className = "question-options dg-question__choices";
    const opts = q.options || [];
    const multi = q.type === "multiple_choice";
    opts.forEach((opt, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "opt";
      const lab = opt.label || String.fromCharCode(65 + i);
      b.innerHTML = `<span class="opt-lab">${escapeHtml(lab)}</span><div class="md">${renderMarkdown(opt.content_md || "")}</div>`;
      if (state.selected.has(lab.toUpperCase())) b.classList.add("selected");
      b.addEventListener("click", () => {
        const L = lab.toUpperCase();
        if (ChoiceGrading.answer(q)) {
          const unchanged = state.selected.size === 1 && state.selected.has(L);
          if (unchanged && state.showAnswer) return;
          state.selected = new Set([L]);
          if (!unchanged) markAnswered(q.id, ChoiceGrading.grade(q, state.selected), true);
          if (previewPrivateAllowed(false)) window.DaguanStudyActivity?.reveal(q.id);
          state.showAnswer = true;
          renderSingle();
          return;
        }
        if (multi) {
          if (state.selected.has(L)) state.selected.delete(L);
          else state.selected.add(L);
        } else {
          state.selected = new Set([L]);
        }
        if (state.selected.has(L) && previewPrivateAllowed(false)) window.DaguanStudyActivity?.study(q.id, studyChapterDetails());
        renderSingle();
      });
      if (state.showAnswer && q.correct_labels && q.correct_labels.length) {
        const L = lab.toUpperCase();
        if (q.correct_labels.map((x) => String(x).toUpperCase()).includes(L)) b.classList.add("correct");
        else if (state.selected.has(L)) b.classList.add("wrong");
      }
      els.qOptions.appendChild(b);
      decorateSingleChoiceOption(b, q, lab.toUpperCase(), state.selected, state.showAnswer);
    });
    ChoiceGrading.feedback(els.qOptions, state.showAnswer ? ChoiceGrading.grade(q, state.selected) : null);

    els.answerBox.classList.toggle("hidden", !state.showAnswer);
    if (state.showAnswer) {
      els.qAnswer.innerHTML = renderMarkdown(q.answer || "（无答案）");
      const nativeBody = nativeSolutionBody(q);
      els.qExpl.innerHTML = nativeBody
        ? `<div class="native-solution">${nativeBody}</div>`
        : renderMarkdown(q.explanation || "（无解析）");
      prepareNativeImageZoom(els.qExpl);
      const videoLink = document.querySelector("#answer-box .answer-video-block");
      const videoMarkup = videoExplanationMarkup(q);
      if (videoMarkup) {
        if (videoLink) videoLink.outerHTML = videoMarkup;
        else els.answerBox.insertAdjacentHTML("beforeend", videoMarkup);
      } else {
        videoLink?.remove();
      }
      const answerButton = $("#btn-toggle-answer");
      if (answerButton) answerButton.innerHTML = shortcutButtonMarkup("隐藏答案", "answer");
    } else {
      const answerButton = $("#btn-toggle-answer");
      if (answerButton) answerButton.innerHTML = shortcutButtonMarkup("显示答案", "answer");
    }

    $("#btn-prev").disabled = state.index <= 0 && !findAdjacentChapter(-1, true);
    $("#btn-next").disabled = state.index >= state.queue.length - 1 && (!state.currentCatId || state.specialQueue);
    const favoriteButton = $("#btn-toggle-favorite");
    if (favoriteButton) {
      favoriteButton.dataset.favoriteId = String(q.id);
      refreshFavoriteUI();
    }
    renderMasteryChips();
    const errorToggle = $("#single-error-toggle");
    if (errorToggle) {
      errorToggle.classList.toggle("active", p.error_prone === true);
      errorToggle.setAttribute("aria-pressed", String(p.error_prone === true));
    }
    renderListStrip();
    updateBrowseProgress();
    renderShortcutHints();
  }

  function decorateSingleChoiceOption(button, q, label, selected, showAnswer) {
    button.setAttribute('aria-pressed', String(selected.has(label)));
    const correct = ChoiceGrading.answer(q);
    if (!correct || !showAnswer || !selected.size || (label !== correct && !selected.has(label))) return;
    const tag = document.createElement('span');
    tag.className = 'choice-option-tag';
    tag.textContent = label === correct ? '正确答案' : '你的选择';
    button.appendChild(tag);
  }

  function gradeChoice(q, selectedSet) {
    if (q.type !== 'multiple_choice' && !ChoiceGrading.answer(q)) return null;
    const labels = (q.correct_labels || []).map((x) => String(x).toUpperCase());
    if (!labels.length || !selectedSet.size) return null;
    const sel = [...selectedSet].sort().join(",");
    const ans = [...labels].sort().join(",");
    return sel === ans;
  }

  function renderMasteryChips() {
    const q = currentQ();
    if (!q) return;
    const cur = progressOf(q.id).mastery || "not_started";
    document.querySelectorAll("#single-mastery .chip[data-mastery]").forEach((el) => {
      el.classList.toggle("active", el.dataset.mastery === cur);
    });
    const button = $("#legacy-block-toggle");
    if (button) button.textContent = progressOf(q.id).blocked ? "取消拉黑" : "拉黑本题";
  }

  function renderListStrip() {
    const max = 80;
    const start = Math.max(0, Math.min(state.index - 20, state.queue.length - max));
    const end = Math.min(state.queue.length, start + max);
    els.listStrip.innerHTML = "";
    for (let i = start; i < end; i++) {
      const q = state.queue[i];
      const p = progressOf(q.id);
      if (p.blocked && state.currentCatId && !state.specialQueue) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dot";
      b.textContent = String(i + 1);
      if (i === state.index) b.classList.add("current");
      if (p.mastery === "mastered") b.classList.add("mastered");
      else if (p.error_prone === true || p.last_ok === false) b.classList.add("bad");
      else if (p.seen || p.answered) b.classList.add("done");
      b.addEventListener("click", () => {
        state.index = i;
        recordCurrentVisit();
        state.showAnswer = false;
        state.selected = new Set();
        renderSingle();
      });
      els.listStrip.appendChild(b);
    }
  }

  async function go(delta) {
    let next = state.index + delta;
    while (state.currentCatId && !state.specialQueue && next >= 0 && next < state.queue.length &&
           progressOf(state.queue[next].id).blocked === true) next += delta;
    if ((next >= state.queue.length || next < 0) && state.currentCatId && !state.specialQueue) {
      if (chapterTransitioning) return;
      chapterTransitioning = true;
      try {
        const completedId = state.currentCatId;
        const completedName = (findCat(completedId) || []).at(-1)?.name;
        const opened = await goToAdjacentChapter(delta, { acrossSubject: true, atEnd: delta < 0 });
        if (delta > 0) window.DaguanSectionCelebration?.show(completedName, completedId);
        if (opened) {
          state.showAnswer = false;
          state.selected = new Set();
          if (state.focusSnapshot) {
            state.focusSnapshot.index = state.index;
            state.focusSnapshot.scrollY = 0;
          }
          queueLastStudyPosition();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      } finally {
        chapterTransitioning = false;
      }
      return;
    }
    if (next < 0 || next >= state.queue.length) return;
    state.index = next;
    recordCurrentVisit();
    state.showAnswer = false;
    state.selected = new Set();
    renderSingle();
    queueLastStudyPosition();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function shuffleQueue() {
    if (state.queue.length < 2) {
      toast("当前没有可打乱的题目");
      return;
    }
    const curId = currentQ()?.id;
    for (let i = state.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
    }
    if (curId != null) {
      const i = state.queue.findIndex((q) => q.id === curId);
      state.index = i >= 0 ? i : 0;
    } else state.index = 0;
    state.showAnswer = false;
    state.selected = new Set();
    state.cardUI = new Map();
    if (state.mode === "list") renderFeed(true);
    else renderSingle();
    toast("已打乱顺序");
  }

  function expandAllAnswers() {
    if (state.mode !== "list") {
      if (previewPrivateAllowed(false)) window.DaguanStudyActivity?.reveal(currentQ()?.id);
      state.showAnswer = true;
      renderSingle();
      return;
    }
    const cards = els.qFeed.querySelectorAll(".q-card");
    cards.forEach((card) => {
      const id = card.dataset.id;
      if (previewPrivateAllowed(false)) window.DaguanStudyActivity?.reveal(id);
      const ui = cardState(id);
      ui.showAnswer = true;
      const q = state.queue.find((x) => String(x.id) === String(id));
      if (!q) return;
      const idx = state.queue.indexOf(q);
      rebuildCardBody(card, q, idx);
    });
    toast("已展开当前页答案");
  }

  async function ensureSearchIndex() {
    if (state.searchIndex) return state.searchIndex;
    state.searchIndex = await fetchJSON(`${DATA}/search_index.json`);
    return state.searchIndex;
  }

  async function runSearch(q) {
    const query = q.trim();
    if (!query) {
      setView(state.queue.length ? "browse" : "home");
      return;
    }
    const idx = await ensureSearchIndex();
    const ql = query.toLowerCase();
    const asNum = /^\d+$/.test(query) ? Number(query) : null;
    const hits = [];
    for (const item of idx) {
      if (asNum != null && Number(item.id) === asNum) {
        hits.unshift(item);
        continue;
      }
      const blob = `${item.id} ${item.source || ""} ${item.path || ""} ${item.stem || ""}`.toLowerCase();
      if (blob.includes(ql)) hits.push(item);
      if (hits.length >= 80) break;
    }
    setView("search");
    els.searchCount.textContent = `(${hits.length})`;
    els.searchResults.innerHTML = "";
    if (!hits.length) {
      els.searchResults.innerHTML = `<p class="muted">没有匹配结果</p>`;
      return;
    }
    for (const h of hits) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "search-item";
      b.innerHTML = `
        <label class="pick-check" title="勾选导出">
          <input type="checkbox" data-pick-id="${h.id}" ${isPicked(h.id) ? "checked" : ""} />
        </label>
        <div class="s-top">
          <span>#${h.id}</span>
          <span>${escapeHtml(h.source || "")}</span>
          <span>${escapeHtml(TYPE_LABEL[h.type] || h.type || "")}</span>
          <span>${escapeHtml(h.path || "")}</span>
        </div>
        <div class="s-stem">${escapeHtml(stripMd(h.stem || ""))}</div>`;
      b.querySelector(".pick-check").addEventListener("click", (e) => e.stopPropagation());
      b.querySelector("[data-pick-id]").addEventListener("change", (e) => {
        setPicked(h.id, e.target.checked);
      });
      b.addEventListener("click", async () => {
        const top = (h.path || "未分类").split(" / ")[0];
        const cat = state.categories.find((c) => c.name === top) || state.categories[0];
        const catId = findCatIdByPath(h.path) || (cat && cat.id);
        await openCategory(catId, h.id);
      });
      els.searchResults.appendChild(b);
    }
  }

  function stripMd(s) {
    return String(s)
      .replace(/\$\$[\s\S]+?\$\$/g, " ")
      .replace(/\$[^$]+\$/g, " ")
      .replace(/[#>*_`\[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function findCatIdByPath(path) {
    if (!path) return null;
    const parts = path.split(" / ").map((x) => x.trim()).filter(Boolean);
    let nodes = state.categories;
    let last = null;
    for (const part of parts) {
      const hit = nodes.find((n) => n.name === part);
      if (!hit) break;
      last = hit;
      nodes = hit.children || [];
    }
    return last ? last.id : null;
  }

  function goHome() {
    if (state.focusMode) exitFocusMode();
    else if (state.mode === "single") applyMode("list");
    closeChapterMenu({ restoreFocus: false });
    closeMoreMenu({ restoreFocus: false });
    setView("home");
    state.currentCatId = null;
    state.chapterPathIds = [];
    state.chapterMenuRootId = null;
    state.specialQueue = null;
    state.queue = [];
    state.index = 0;
    els.crumb.textContent = "选择左侧分类开始";
    paintTree();
    setNavActive(null);
    $("#nav-home")?.classList.add("active");
    renderHome();
  }

  function formatDate(d = new Date()) {
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }

  function isoDate(d = new Date()) {
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function safeFilename(s) {
    return String(s || "题目")
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/\s+/g, "")
      .slice(0, 40) || "题目";
  }

  function progressBuckets() {
    const mastered = [];
    const forgot = [];
    const learning = [];
    for (const [id, p] of Object.entries(state.progress)) {
      if (p.mastery === "mastered") mastered.push(id);
      else if (p.error_prone === true) forgot.push(id);
      else if (p.mastery === "needs_practice" || p.mastery === "not_known") learning.push(id);
    }
    return { mastered, forgot, learning };
  }

  function featureShell(title, description, actions, body) {
    return `
      <header class="feature-header">
        <div><p class="eyebrow">学习区</p><h1>${escapeHtml(title)}</h1><p class="muted">${escapeHtml(description)}</p></div>
        <div class="feature-actions">${actions || ""}</div>
      </header>
      ${body}`;
  }

  function featureStat(label, value, hint, icon) {
    return `<div class="feature-stat"><span class="feature-stat-icon">${iconMarkup(icon)}</span><div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(hint)}</small></div></div>`;
  }

  function categoryProgressMarkup() {
    return state.categories.map((category) => {
      const total = Number(category.question_count || 0);
      const mastered = countMasteredInCat(category.id);
      const percent = total ? Math.min(100, Math.round((mastered / total) * 100)) : 0;
      return `<div class="feature-row"><div><strong>${escapeHtml(category.name)}</strong><span class="muted">${mastered} / ${total} 题已掌握</span></div><div class="feature-progress"><i style="width:${percent}%"></i></div><b>${percent}%</b></div>`;
    }).join("");
  }

  async function openFavoritesQueue() {
    const ids = [...state.favorites];
    if (!ids.length) {
      toast("收藏本还是空的");
      return;
    }
    await ensureIndexes();
    const qs = filterQuestions(await loadQueueQuestions(ids));
    if (!qs.length) {
      toast("收藏题目暂时无法加载");
      return;
    }
    state.specialQueue = null;
    state.currentCatId = null;
    beginBrowse(qs, "收藏本", null);
  }

  function renderFeaturePage(kind) {
    if (!els.feature) return;
    const inlineSync = $("#dlg-online-sync");
    if (inlineSync?.parentElement === els.feature || inlineSync?.closest("#view-feature")) {
      inlineSync.removeAttribute("open");
      inlineSync.classList.remove("legacy-sync-inline");
      document.body.appendChild(inlineSync);
    }
    const buckets = progressBuckets();
    const favoriteCount = state.favorites.size;
    const total = state.manifest?.total || 0;
    const notes = localStorage.getItem("daguan_feature_notes_v1") || "";
    let html = "";

    if (kind === "favorites") {
      html = featureShell(
        "收藏本",
        "把值得再次推敲的题目集中在这里。",
        `<button type="button" class="btn primary" id="feature-open-favorites" ${favoriteCount ? "" : "disabled"}>开始复习</button>`,
        `<section class="feature-panel"><div class="feature-stat-grid">${featureStat("已收藏", String(favoriteCount), "道题目", "star")}${featureStat("题库总量", String(total), "本地可用", "book")}</div>${favoriteCount ? `<div class="feature-list-note">你的收藏会和本机进度一起保存，断网也能使用。</div>` : `<div class="empty-state"><span class="empty-icon">${iconMarkup("star")}</span><h2>暂无收藏题目</h2><p>在题目卡片上点击星标，就能把题目加入收藏本。</p></div>`}</section>`
      );
    } else if (kind === "mastery") {
      html = featureShell(
        "掌握地图",
        "查看各章节的学习进度，找到下一步最值得投入的地方。",
        `<button type="button" class="btn primary" id="feature-practice-mastery">练习未掌握题</button>`,
        `<div class="feature-stat-grid three">${featureStat("已掌握", String(buckets.mastered.length), "道题", "chart")}${featureStat("学习中", String(buckets.learning.length), "道题", "book")}${featureStat("易错", String(buckets.forgot.length), "道题", "gauge")}</div><section class="feature-panel"><div class="feature-panel-heading"><div><h2>章节掌握度</h2><p class="muted">每次标记掌握后，地图会即时更新。</p></div><span class="panel-total">${total ? `${buckets.mastered.length} / ${total}` : "—"}</span></div><div class="feature-rows">${categoryProgressMarkup() || `<div class="empty-state compact"><p>题库分类加载中…</p></div>`}</div></section>`
      );
    } else if (kind === "retest") {
      html = featureShell(
        "错题复测",
        "先独立作答，再重新评价掌握程度。",
        '<button type="button" class="btn primary" id="feature-start-retest" disabled>开始复测</button>',
        '<section class="feature-panel" id="legacy-retest-status" role="status">正在读取复测计划…</section>'
      );
    } else if (kind === "paper") {
      html = featureShell(
        "智能组卷",
        "按考试范围和题量生成一份适合当下状态的练习卷。",
        `<button type="button" class="btn primary" id="feature-generate-paper">生成试卷</button>`,
        `<section class="feature-panel"><div class="feature-controls"><label><span>考试范围</span><select id="feature-paper-scope"><option>数学一</option><option>数学二</option><option>数学三</option><option>全部题库</option></select></label><label><span>题目数量</span><input id="feature-paper-count" type="number" min="5" max="50" value="20" /></label><label><span>难度偏好</span><select id="feature-paper-level"><option>均衡</option><option>基础优先</option><option>重点突破</option></select></label></div><div id="feature-paper-result" class="paper-preview"><span class="empty-icon">${iconMarkup("file")}</span><h2>准备好开始了吗？</h2><p>选择范围后点击生成试卷，系统会从本地题库中组合练习。</p></div></section>`
      );
    } else if (kind === "notes") {
      html = featureShell(
        "题目笔记",
        "记录解题思路、易错点和下一次复习时要提醒自己的话。",
        `<button type="button" class="btn primary" id="feature-save-notes">保存笔记</button>`,
        `<section class="feature-panel note-panel"><div class="note-toolbar"><span class="muted">本机保存 · ${notes ? "已记录内容" : "还没有内容"}</span><span class="note-status" id="feature-note-status"></span></div><textarea id="feature-notes-editor" placeholder="写下今天的学习笔记…">${escapeHtml(notes)}</textarea></section>`
      );
    } else if (kind === "learning-records") {
      html = featureShell(
        "学习记录",
        "按时间回看你的刷题轨迹和掌握变化。",
        `<button type="button" class="btn" id="feature-records-home">回到学习区</button>`,
        `<section class="feature-panel"><div class="feature-stat-grid three">${featureStat("已作答", String(Object.keys(state.progress).length), "道题", "trend")}${featureStat("已掌握", String(buckets.mastered.length), "道题", "flame")}${featureStat("连续学习", buckets.mastered.length || buckets.learning.length ? "进行中" : "待开始", "学习状态", "calendar")}</div><div class="empty-state compact"><p>更详细的每日记录会随着刷题自动积累。</p></div></section>`
      );
    } else if (kind === "usage-guide") {
      html = featureShell("使用教程", "选一个任务，边看边操作。", "", `<div class="guide-page legacy-guide-page"><nav class="guide-step-nav" aria-label="教程任务"><button data-legacy-guide="usage" data-step="1">1 选题做题</button><button data-legacy-guide="usage" data-step="2">2 复习与批注</button><button data-legacy-guide="usage" data-step="3">3 备份与同步</button></nav><button class="btn" id="legacy-usage-restart">从头再看</button><section class="guide-panel" data-legacy-panel="usage" data-step="1"><h2>找到一章开始练习</h2><p>从首页选择科目，打开章节与小节。做完一题再展开答案和解析；有视频的题目还能查看讲解。</p><button class="btn primary" id="legacy-guide-library">去选题</button></section><section class="guide-panel" data-legacy-panel="usage" data-step="2"><h2>标记并回看</h2><p>在题目中收藏、标记易错或掌握，写下批注；再从收藏本、错题复测和题目笔记回看。</p><button class="btn primary" id="legacy-guide-review">去收藏本</button></section><section class="guide-panel" data-legacy-panel="usage" data-step="3"><h2>备份后再同步</h2><p>在进度工具下载 JSON 备份；官网同步会先读取并展示两边变化，你确认后才写入。</p><button class="btn primary" id="legacy-guide-sync">打开官网同步向导</button><button class="btn" id="legacy-guide-backup">打开本机备份</button></section></div>`);
    } else if (kind === "sync-guide") {
      html = featureShell("官网同步中心", "支持直接扫描大观园官方微信二维码绑定账号，先预览差异、手动确认后同步。", "", `<div class="guide-page legacy-guide-page" id="legacy-sync-inline"><nav class="guide-step-nav" aria-label="官网同步步骤"><button data-legacy-guide="sync" data-step="1">1 微信扫码</button><button data-legacy-guide="sync" data-step="2">2 只读检查</button><button data-legacy-guide="sync" data-step="3">3 核对变化</button><button data-legacy-guide="sync" data-step="4">4 确认写入</button></nav><button class="btn" id="legacy-sync-restart">重新扫码 / 切换账号</button><p id="legacy-sync-step-note" role="status"></p><section class="guide-panel" data-legacy-panel="sync" data-step="1"><h2>微信扫码连接大观园官网</h2><p>打开手机微信扫描下方官方二维码直接登录（未关注服务号时按提示关注即可自动绑定）。登录凭证仅保存在本机服务。</p><div class="legacy-qr-stage" id="legacy-qr-box"><div class="legacy-qr-frame"><img id="legacy-qr-image" alt="大观园官网微信扫码登录二维码" hidden><span id="legacy-qr-placeholder">正在加载二维码…</span></div><div class="legacy-qr-meta"><strong id="legacy-qr-hint" role="status" aria-live="polite">正在向大观园官网请求微信二维码…</strong><button type="button" class="btn" id="legacy-qr-refresh">刷新二维码</button></div></div><details class="legacy-code-fallback"><summary>扫码不便？改用公众号登录码</summary><div class="remote-form-grid"><label>登录码<input id="legacy-sync-code" type="password" autocomplete="one-time-code"></label><label>账号<input id="legacy-sync-user" type="text" autocomplete="username"></label><label>密码<input id="legacy-sync-pass" type="password" autocomplete="current-password"></label></div><button class="btn primary" id="legacy-sync-login" style="margin-top:10px;">使用登录码验证</button></details><p id="legacy-sync-login-status" role="status"></p></section><section class="guide-panel" data-legacy-panel="sync" data-step="2"><h2>只读检查两边进度</h2><p>点击下方「检查同步内容」会读取本地和官网状态；此时不会写入。首次同步也先走这一步。</p></section><section class="guide-panel" data-legacy-panel="sync" data-step="3"><h2>核对变化与冲突</h2><p>展开章节和题号明细，检查更新方向。若有冲突，可在高级选项更改策略并重新检查。</p><button class="btn primary" id="legacy-sync-reviewed">已核对，下一步</button></section><section class="guide-panel" data-legacy-panel="sync" data-step="4"><h2>确认写入</h2><p>只有点击「确认同步」才会应用。同步前会保留快照；失败后重新检查再试。</p></section><div id="legacy-sync-mount"></div></div>`);
    } else if (kind === "remote-guide") {
      html = featureShell("外网浏览器访问", "在自己的手机或电脑上使用同一份学习记录。关闭窗口留在托盘时继续，退出应用即断开。", "", `<div class="guide-page legacy-guide-page"><div class="guide-card-entry"><div><strong>先保护访问入口</strong><p>设置至少 12 位外网访问密码，再开启临时地址或配置固定域名。</p></div><div class="guide-actions"><input id="legacy-remote-password" type="password" placeholder="新访问密码" autocomplete="new-password" aria-label="新访问密码"><input id="legacy-remote-old-password" type="password" placeholder="修改时输入原密码" autocomplete="current-password" aria-label="原密码"><button class="btn" id="legacy-remote-save-password">设置 / 修改密码</button><button class="btn" id="legacy-remote-revoke">撤销全部登录</button></div></div><div class="guide-card-entry"><div><strong>临时随机地址</strong><p>开启后会验证公网登录页，验证通过才显示可复制地址。</p></div><div class="guide-actions"><button class="btn primary" id="legacy-remote-quick">开启临时地址</button><button class="btn" id="legacy-remote-stop">断开连接</button><a id="legacy-remote-url" target="_blank" rel="noopener noreferrer" hidden></a></div></div><nav class="guide-step-nav" aria-label="固定域名配置步骤"><button data-legacy-guide="remote" data-step="1">1 接入域名</button><button data-legacy-guide="remote" data-step="2">2 准备令牌</button><button data-legacy-guide="remote" data-step="3">3 创建并检查</button><button data-legacy-guide="remote" data-step="4">4 取得地址</button></nav><button class="btn" id="legacy-remote-restart">从头再看</button><section class="guide-panel" data-legacy-panel="remote" data-step="1"><h2>接入自己的域名</h2><p>由你购买域名并添加到 Cloudflare。按照控制台给出的名称服务器，到购买平台修改 NS；Cloudflare 显示「活动」后继续。</p><div class="guide-diagram"><span>域名购买平台<br><small>修改 NS</small></span><b>→</b><span>Cloudflare<br><small>状态：活动</small></span><b>→</b><span>大观园<br><small>下一步连接</small></span></div><span id="legacy-cloudflare-link-slot"></span><label class="guide-check"><input id="legacy-domain-ready" type="checkbox">我已看到域名状态为「活动」</label><button class="btn primary" id="legacy-domain-next">下一步</button></section><section class="guide-panel" data-legacy-panel="remote" data-step="2"><h2>准备限权 API 令牌</h2><ol><li>账户首页复制 Account ID；域名概览复制 Zone ID。</li><li>在 API 令牌创建自定义令牌，只给 Account · Cloudflare Tunnel · Edit 和 Zone · DNS · Edit，区域限定为该域名。</li><li>令牌只用于本次创建，不长期保存。请勿使用 Global API Key。</li></ol><button class="btn primary" id="legacy-token-next">下一步</button></section><section class="guide-panel" data-legacy-panel="remote" data-step="3"><h2>创建并检查</h2><p>下方显示创建 Tunnel、设置路由、添加 DNS 和公网验证的真实阶段。</p><div class="remote-form-grid"><label>你接入的域名<input id="legacy-remote-zone" placeholder="example.com"></label><label>想用的子域名<input id="legacy-remote-subdomain" placeholder="study"></label><label>Account ID<input id="legacy-remote-account-id" placeholder="从账户首页复制"></label><label>Zone ID<input id="legacy-remote-zone-id" placeholder="从域名概览复制"></label><label class="remote-token-field">限权 API 令牌<input id="legacy-remote-api-token" type="password" placeholder="本次创建后不保存" autocomplete="off"></label></div><div class="guide-actions"><button class="btn primary" id="legacy-remote-setup">创建固定地址</button><button class="btn" id="legacy-remote-download">下载 cloudflared</button><button class="btn" id="legacy-remote-recheck">重新检查</button></div></section><section class="guide-panel" data-legacy-panel="remote" data-step="4"><h2>取得地址与管理连接</h2><p id="legacy-remote-result">正在检查配置…</p><div class="guide-actions"><a class="btn primary" id="legacy-remote-named-url" target="_blank" rel="noopener noreferrer" hidden>打开固定地址</a><button class="btn" id="legacy-remote-enable">连接 / 恢复</button><button class="btn" id="legacy-remote-disable">停用</button></div><p>停用只断开本机连接，Cloudflare 上的 Tunnel 和 DNS 保留。</p></section><div class="guide-stage" id="legacy-remote-stage" role="status" aria-live="polite">等待操作</div></div>`);
    } else {
      html = featureShell(
        "工具区",
        "把题库之外的准备工作，收进一个清爽的工作台。",
        "",
        `<div class="tool-card-grid"><button type="button" class="tool-card" id="feature-open-tutorial"><span>${iconMarkup("book")}</span><strong>使用教程</strong><small>按任务一步步操作</small></button><button type="button" class="tool-card" id="feature-open-sync-guide"><span>${iconMarkup("book")}</span><strong>官网同步向导</strong><small>登录、检查、核对并确认</small></button><button type="button" class="tool-card" id="feature-open-remote"><span>${iconMarkup("cloud-upload")}</span><strong>外网访问向导</strong><small>临时地址与固定域名</small></button><button type="button" class="tool-card" id="feature-open-appearance"><span>${iconMarkup("palette")}</span><strong>界面设置</strong><small>调整主题、背景和阅读体验</small></button></div>`
      );
    }

    els.feature.innerHTML = html;
    const featureEyebrow = els.feature.querySelector(".eyebrow");
    if (featureEyebrow) featureEyebrow.textContent = kind === "tools" ? "工具区" : "学习区";
    if (kind === "favorites") $("#feature-open-favorites")?.addEventListener("click", openFavoritesQueue);
    if (kind === "mastery") $("#feature-practice-mastery")?.addEventListener("click", () => openSpecial("todo"));
    if (kind === "retest") {
      const button = $("#feature-start-retest");
      const panel = $("#legacy-retest-status");
      void loadRetestSummary().then(summary => {
        if (!panel.isConnected) return;
        const due = [...summary.due].sort((a, b) => a.dueDay.localeCompare(b.dueDay));
        panel.innerHTML = `<div class="feature-stat-grid">${featureStat("待复测", String(due.length), "道题", "gauge")}${featureStat("今日已完成", String(summary.completed.length), "道题", "calendar")}</div>`;
        button.disabled = !due.length;
        button.addEventListener("click", () => openSpecial("retest", due.map(row => row.id)));
      }).catch(error => { if (panel.isConnected) panel.textContent = error.message; });
    }
    if (kind === "paper") {
      $("#feature-generate-paper")?.addEventListener("click", () => {
        const count = Math.max(5, Math.min(50, Number($("#feature-paper-count")?.value || 20)));
        const scope = $("#feature-paper-scope")?.value || "全部题库";
        const level = $("#feature-paper-level")?.value || "均衡";
        const result = $("#feature-paper-result");
        if (result) result.innerHTML = `<span class="paper-ready-icon">${iconMarkup("check")}</span><h2>试卷已生成</h2><p>${escapeHtml(scope)} · ${count} 题 · ${escapeHtml(level)}难度</p><button type="button" class="btn primary" id="feature-paper-start">开始作答</button>`;
        $("#feature-paper-start")?.addEventListener("click", () => {
          const first = state.categories[0];
          if (first) openCategory(first.id);
          else toast("题库还在加载中");
        });
      });
    }
    if (kind === "notes") {
      $("#feature-save-notes")?.addEventListener("click", () => {
        const value = $("#feature-notes-editor")?.value || "";
        localStorage.setItem("daguan_feature_notes_v1", value);
        const status = $("#feature-note-status");
        if (els.noteEditor?.value === markdown) noteDirty = false;
    if (status) status.textContent = "已保存";
        toast("笔记已保存");
      });
    }
    if (kind === "learning-records") $("#feature-records-home")?.addEventListener("click", goHome);
    if (kind === "tools") {
      $("#feature-open-tutorial")?.addEventListener("click", () => openFeaturePage("usage-guide"));
      $("#feature-open-sync-guide")?.addEventListener("click", () => openFeaturePage("sync-guide"));
      $("#feature-open-remote")?.addEventListener("click", () => openFeaturePage("remote-guide"));
      $("#feature-open-appearance")?.addEventListener("click", () => openSheet("dlg-appearance"));
    }
    if (kind === "usage-guide" || kind === "sync-guide" || kind === "remote-guide") {
      const guide = kind === "usage-guide" ? "usage" : kind === "sync-guide" ? "sync" : "remote";
      if (guide === "remote") els.feature.querySelector(".legacy-guide-page").dataset.firstOpen = String(localStorage.getItem("daguan_legacy_remote_step_v1") === null);
      els.feature.querySelectorAll(`[data-legacy-guide="${guide}"]`).forEach(button => button.addEventListener("click", () => setLegacyGuideStep(guide, Number(button.dataset.step))));
      setLegacyGuideStep(guide, Number(localStorage.getItem(`daguan_legacy_${guide}_step_v1`)) || 1);
    }
    if (kind === "usage-guide") {
      $("#legacy-usage-restart")?.addEventListener("click", () => setLegacyGuideStep("usage", 1));
      $("#legacy-guide-library")?.addEventListener("click", () => { state.crumb = "选择一个小节"; setView("browse"); applyMode("list"); openChapterMenu(); legacyGuideFocus("#chapter-menu"); });
      $("#legacy-guide-review")?.addEventListener("click", () => { openFeaturePage("favorites"); legacyGuideFocus("#feature-open-favorites"); });
      $("#legacy-guide-sync")?.addEventListener("click", () => { openFeaturePage("sync-guide"); legacyGuideFocus("#legacy-sync-login"); });
      $("#legacy-guide-backup")?.addEventListener("click", () => { refreshSyncStats(); openSheet("dlg-sync"); legacyGuideFocus("#btn-download-progress"); });
    }
    if (kind === "sync-guide") {
      const dialog = $("#dlg-online-sync");
      $("#legacy-sync-mount")?.appendChild(dialog);
      dialog.classList.add("legacy-sync-inline");
      dialog.setAttribute("open", "");
      $("#legacy-sync-restart")?.addEventListener("click", () => { setLegacyGuideStep("sync", 1); void startLegacyInlineQr(); });
      $("#legacy-qr-refresh")?.addEventListener("click", () => void startLegacyInlineQr());
      $("#legacy-sync-reviewed")?.addEventListener("click", () => setLegacyGuideStep("sync", 4));
      $("#legacy-sync-login")?.addEventListener("click", async () => {
        const code = $("#legacy-sync-code").value.trim(), username = $("#legacy-sync-user").value.trim(), password = $("#legacy-sync-pass").value;
        const feedback = $("#legacy-sync-login-status");
        if (!code && !(username && password)) { feedback.textContent = "请输入登录码，或同时填写账号和密码。"; return; }
        feedback.textContent = "正在验证登录…";
        try { stopLegacyQrFlow(); await syncRequest("login", { code, username, password }); $("#legacy-sync-code").value = ""; $("#legacy-sync-pass").value = ""; feedback.textContent = "登录成功。"; setLegacyGuideStep("sync", 2); refreshHomeSyncCard(); }
        catch (error) { feedback.textContent = `登录失败：${error.message || String(error)}`; }
      });
      void syncRequest("status").then(status => {
        if (!status.authenticated) {
          setLegacyGuideStep("sync", 1);
          void startLegacyInlineQr();
        } else if (!reconcilePreview && Number(localStorage.getItem("daguan_legacy_sync_step_v1")) > 2) {
          setLegacyGuideStep("sync", 2);
        }
      }).catch(error => { $("#legacy-sync-step-note").textContent = `连接检查失败：${error.message || String(error)}`; });
    }
    if (kind === "remote-guide") bindLegacyRemoteGuide();
  }

  function bindLegacyRemoteGuide() {
    const api = window.daguanDesktop?.remoteAccess;
    const stage = $("#legacy-remote-stage");
    $("#legacy-cloudflare-link-slot")?.replaceChildren($("#cloudflare-dashboard-link")?.content.cloneNode(true));
    $("[data-legacy-panel='remote'][data-step='2'] h2")?.insertAdjacentHTML("afterend", '<div class="guide-diagram guide-diagram-stacked"><span>账户首页 <strong>Account ID</strong></span><span>域名概览 <strong>Zone ID</strong></span><span>API 令牌 <strong>仅本次使用</strong></span></div>');
    $("[data-legacy-panel='remote'][data-step='3'] h2")?.insertAdjacentHTML("afterend", '<div class="guide-diagram remote-stage-diagram"><span data-legacy-phase="tunnel">创建 Tunnel</span><span data-legacy-phase="route">设置路由</span><span data-legacy-phase="dns">添加 DNS</span><span data-legacy-phase="probe">验证公网登录页</span></div>');
    $("[data-legacy-panel='remote'][data-step='4'] h2")?.insertAdjacentHTML("afterend", '<div class="guide-diagram"><span>手机或另一台电脑</span><b>→</b><span>你的固定域名</span><b>→</b><span>本机安全网关</span></div>');
    if (!api) { stage.textContent = "外网访问管理只在本机桌面版开放。"; return; }
    let startedHere = false, wasConnected = false, firstOpen = $(".legacy-guide-page")?.dataset.firstOpen === "true";
    const render = status => {
      if (!$("#legacy-remote-stage")) return;
      const connected = status.state === "connected", named = connected && status.mode === "named";
      stage.textContent = status.error ? `${status.phase || "操作失败"}：${status.error}` : status.phase || (connected ? "公网登录页已验证" : "尚未连接");
      const phase = /Tunnel/.test(status.phase) ? "tunnel" : /路由/.test(status.phase) ? "route" : /DNS/.test(status.phase) ? "dns" : /公网|Cloudflare/.test(status.phase) ? "probe" : "";
      document.querySelectorAll("[data-legacy-phase]").forEach(item => { item.dataset.active = String(item.dataset.legacyPhase === phase); });
      const quick = $("#legacy-remote-url"); quick.hidden = !(connected && status.mode === "quick"); if (!quick.hidden) { quick.href = status.url; quick.textContent = status.url; }
      $("#legacy-remote-result").textContent = !status.configured ? "还没有固定域名配置。" : named ? `公网登录页已验证：${status.url}` : `${status.hostname} · ${status.phase || (status.enabled ? "正在连接" : "已停用")}。地址尚未验证可访问。`;
      const namedUrl = $("#legacy-remote-named-url"); namedUrl.hidden = !named; if (named) namedUrl.href = status.url;
      $("#legacy-remote-setup").disabled = status.configured;
      $("#legacy-remote-enable").disabled = !status.configured || named;
      $("#legacy-remote-disable").disabled = !status.configured || !status.enabled;
      if (status.configured && firstOpen) { setLegacyGuideStep("remote", 4); firstOpen = false; }
      if (connected && !wasConnected && startedHere) { if (named) setLegacyGuideStep("remote", 4); if (!matchMedia("(prefers-reduced-motion: reduce)").matches) { stage.classList.add("guide-celebrate"); setTimeout(() => stage.classList.remove("guide-celebrate"), 1900); } }
      wasConnected = connected;
    };
    const refresh = async () => { try { render(await api("status")); } catch (error) { stage.textContent = error.message || String(error); } };
    const invoke = async (action, input) => {
      startedHere = true; stage.textContent = "正在执行，请看当前阶段…";
      try { const result = await api(action, input); render(result); await refresh(); if (result.operationError) stage.textContent = `${result.phase || "操作失败"}：${result.operationError}`; else if (action === "download") stage.textContent = "cloudflared 已下载并校验。"; }
      catch (error) { stage.textContent = error.message || String(error); }
    };
    $("#legacy-remote-restart").onclick = () => { firstOpen = false; setLegacyGuideStep("remote", 1); };
    $("#legacy-domain-next").onclick = () => { if (!$("#legacy-domain-ready").checked) { $("#legacy-domain-ready").focus(); return; } setLegacyGuideStep("remote", 2); };
    $("#legacy-token-next").onclick = () => setLegacyGuideStep("remote", 3);
    $("#legacy-remote-save-password").onclick = () => { const password = $("#legacy-remote-password").value, oldPassword = $("#legacy-remote-old-password").value; $("#legacy-remote-password").value = ""; $("#legacy-remote-old-password").value = ""; void invoke("password", { password, oldPassword }); };
    $("#legacy-remote-revoke").onclick = () => void invoke("revoke");
    $("#legacy-remote-quick").onclick = () => void invoke("quick:start");
    $("#legacy-remote-stop").onclick = () => void invoke("stop");
    $("#legacy-remote-download").onclick = () => void invoke("download");
    $("#legacy-remote-recheck").onclick = () => void refresh();
    $("#legacy-remote-setup").onclick = () => { const input = { zone: $("#legacy-remote-zone").value.trim(), subdomain: $("#legacy-remote-subdomain").value.trim(), accountId: $("#legacy-remote-account-id").value.trim(), zoneId: $("#legacy-remote-zone-id").value.trim(), apiToken: $("#legacy-remote-api-token").value }; if (Object.values(input).some(value => !value)) { stage.textContent = "请填写域名、子域名、两个 ID 和限权令牌。"; return; } $("#legacy-remote-api-token").value = ""; void invoke("named:setup", input); };
    $("#legacy-remote-enable").onclick = () => void invoke("named:enable");
    $("#legacy-remote-disable").onclick = () => void invoke("named:disable");
    void refresh();
    const timer = setInterval(() => { if (!$("#legacy-remote-stage")) { clearInterval(timer); return; } void refresh(); }, 1500);
  }

  function setLegacyGuideStep(kind, requested) {
    const count = kind === "usage" ? 3 : 4;
    const step = Math.max(1, Math.min(count, requested || 1));
    localStorage.setItem(`daguan_legacy_${kind}_step_v1`, String(step));
    document.querySelectorAll(`[data-legacy-panel="${kind}"]`).forEach(panel => { panel.hidden = Number(panel.dataset.step) !== step; });
    document.querySelectorAll(`[data-legacy-guide="${kind}"]`).forEach(button => button.setAttribute("aria-current", Number(button.dataset.step) === step ? "step" : "false"));
    if (kind === "sync") {
      const root = $("#legacy-sync-inline");
      if (root) root.dataset.step = String(step);
      if (step !== 1) stopLegacyQrFlow();
      const note = $("#legacy-sync-step-note");
      if (note) note.textContent = `第 ${step} 步，共 4 步`;
      const reviewed = $("#legacy-sync-reviewed");
      if (reviewed) reviewed.disabled = !reconcilePreview?.previewId;
    }
  }

  function legacyGuideFocus(selector) {
    const target = $(selector);
    if (!target) return;
    target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center" });
    target.classList.add("guide-target");
    target.focus({ preventScroll: true });
    setTimeout(() => target.classList.remove("guide-target"), 3500);
  }

  function openFeaturePage(kind) {
    if (["favorites", "mastery", "retest", "paper", "notes", "learning-records", "sync"].includes(kind) && !previewPrivateAllowed()) return;
    state.feature = kind;
    state.specialQueue = null;
    state.currentCatId = null;
    state.crumb = "";
    setView("feature");
    paintTree();
    renderFeaturePage(kind);
    els.main?.scrollTo({ top: 0, behavior: "auto" });
    requestAnimationFrame(() => {
      const heading = els.feature?.querySelector("h1");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    });
    if (window.innerWidth <= 900) els.sidebar.classList.remove("open");
  }

  function buildProgressPayload() {
    const map = {};
    for (const [id, p] of Object.entries(state.progress)) {
      if (p.mastery === "mastered") map[id] = "m";
      else if (p.error_prone === true) map[id] = "f";
      else if (p.mastery === "needs_practice") map[id] = "l";
    }
    return {
      format: "daguan-local-progress",
      version: 3,
      v: 3,
      src: "daguan-math",
      at: Date.now(),
      map,
      progress: state.progress,
      favorites: [...state.favorites],
      annotations: state.annotations,
      last_study: state.last_study,
    };
  }

  function backupFilename() {
    return `daguan-progress-${isoDate()}.json`;
  }

  async function backupText() {
    const payload = buildProgressPayload();
    payload.visit_history = await window.DaguanVisitHistory.list();
    payload.study_activity = await window.DaguanStudyActivity?.export();
    return JSON.stringify(payload, null, 2);
  }

  const TUTORIAL_SEEN_KEY = "daguan_tutorial_seen_v1";
  const LOCAL_API_PREFIX = "./api";

  function setHomeSyncCard(status, label, detail) {
    const badge = $("#home-sync-badge");
    const statusEl = $("#home-sync-status");
    const detailEl = $("#home-sync-detail");
    if (badge) badge.dataset.state = status;
    if (statusEl && label) statusEl.textContent = label;
    if (detailEl && detail) detailEl.textContent = detail;
  }

  function refreshHomeSyncCard() {
    setHomeSyncCard("setup", "正在检查本地中控台", "支持直接扫描大观园官方微信二维码绑定账号，之后点击“同步进度”即可。\n");
    syncRequest("status").then((result) => {
      if (result.authenticated) {
        setHomeSyncCard(result.needsFirstSync ? "warning" : "ready", result.needsFirstSync ? "需要首次同步" : "大观园官网已连接", result.needsFirstSync ? "官网进度还没有导入本地，点击“同步进度”开始。" : (result.lastReconcileAt || result.lastPullAt) ? `上次同步：${String(result.lastReconcileAt || result.lastPullAt).slice(0, 16).replace("T", " ")}` : "点击“同步进度”检查两边变化。");
      } else if (result.configured) {
        setHomeSyncCard("warning", "登录已过期，请重新扫码", "点击“同步进度”用手机微信扫一扫官方二维码即可恢复。");
      } else {
        setHomeSyncCard("setup", "支持微信扫码同步官网", "点击“同步进度”，打开微信扫一扫官方二维码即可绑定大观园账号。");
      }
    }).catch(() => {
      setHomeSyncCard("warning", "本地服务暂不可用", "请确认桌面版正在运行；本机学习记录仍会保留。");
    });
  }

  let setupStep = 1;
  const SETUP_STEP_NAMES = ["", "检查中控台", "配置登录", "测试读取", "迁移进度", "完成配置"];

  function setSetupFeedback(text, error = false) {
    const el = $("#setup-feedback");
    if (!el) return;
    el.textContent = text;
    el.dataset.error = error ? "1" : "0";
  }

  function showSetupStep(step) {
    setupStep = Math.max(1, Math.min(5, Number(step) || 1));
    document.querySelectorAll("[data-setup-step]").forEach((el) => {
      el.hidden = Number(el.dataset.setupStep) !== setupStep;
    });
    const label = $("#setup-progress-label");
    const name = $("#setup-progress-name");
    const fill = $("#setup-progress-fill");
    if (label) label.textContent = `第 ${setupStep} 步，共 5 步`;
    if (name) name.textContent = SETUP_STEP_NAMES[setupStep];
    if (fill) fill.style.width = `${(setupStep / 5) * 100}%`;
    if (setupStep === 2) void startSetupWizardQr();
    else stopLegacyQrFlow();
  }

  function openSetupWizard(step = 1) {
    openSheet("dlg-setup-wizard");
    showSetupStep(step);
    if (step === 1) checkLocalHealth();
  }

  async function checkLocalHealth() {
    const resultEl = $("#setup-health-result");
    if (resultEl) resultEl.textContent = "正在检查本地服务…";
    try {
      const response = await fetch(`${LOCAL_API_PREFIX}/health`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (resultEl) resultEl.textContent = `中控台运行正常：${result.service}`;
    } catch (error) {
      if (resultEl) {
        resultEl.textContent = `本地服务不可用：${error.message || String(error)}。请重新打开大观园桌面版。`;
        resultEl.dataset.error = "1";
      }
    }
  }

  async function setupLogin() {
    const button = $("#btn-setup-login");
    const resultEl = $("#setup-login-feedback");
    const code = $("#setup-login-code")?.value.trim() || "";
    const username = $("#setup-login-username")?.value.trim() || "";
    const password = $("#setup-login-password")?.value || "";
    if (!code && !(username && password)) {
      if (resultEl) { resultEl.textContent = "请输入登录码，或同时填写账号和密码。"; resultEl.dataset.error = "1"; }
      return;
    }
    if (button) {
      button.disabled = true;
      button.textContent = "正在登录…";
    }
    if (resultEl) resultEl.textContent = "正在登录并验证账号…";
    try {
      const result = await syncRequest("login", { code, username, password });
      if (resultEl) resultEl.textContent = `登录成功${result.profile?.username ? `：${result.profile.username}` : ""}`;
      showSetupStep(3);
    } catch (error) {
      if (resultEl) { resultEl.textContent = `登录失败：${error.message || String(error)}`; resultEl.dataset.error = "1"; }
    } finally {
      if (button) { button.disabled = false; button.textContent = "保存并登录"; }
    }
  }

  async function testSetupConnection() {
    const button = $("#btn-setup-test-connection");
    const resultEl = $("#setup-connection-result");
    if (button) { button.disabled = true; button.textContent = "正在读取…"; }
    if (resultEl) resultEl.textContent = "正在读取官网状态，只读不修改…";
    try {
      const preview = await syncRequest("pullPreview");
      const entries = preview.summary?.entries || 0;
      const changes = preview.summary?.changes || 0;
      if (resultEl) resultEl.textContent = `读取成功：官网返回 ${entries} 条状态，可安全合并 ${changes} 项。`;
      showSetupStep(4);
    } catch (error) {
      if (resultEl) { resultEl.textContent = `读取失败：${error.message || String(error)}`; resultEl.dataset.error = "1"; }
    } finally {
      if (button) { button.disabled = false; button.textContent = "测试读取"; }
    }
  }

  async function migrateSetupState() {
    const button = $("#btn-setup-migrate");
    const resultEl = $("#setup-migration-result");
    if (button) { button.disabled = true; button.textContent = "正在迁移…"; }
    try {
      try {
        localStorage.setItem("daguan_browser_backup_before_reconcile_v2", JSON.stringify({ progress: state.progress, favorites: [...state.favorites], picked: [...state.picked], saved_at: new Date().toISOString() }));
      } catch {}
      const response = await fetch(`${LOCAL_API_PREFIX}/state/migrate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ progress: state.progress, favorites: [...state.favorites], picked: [...state.picked], annotations: state.annotations }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      serverStateAvailable = true;
      serverRevision = Number(result.state?.revision) || serverRevision;
      if (resultEl) resultEl.textContent = "旧浏览器快照已备份，正在读取官网完整掌握图并覆盖本地…";
      const preview = await syncRequest("reconcilePreview");
      const applied = await syncRequest("reconcileApply", { previewId: preview.previewId, winner: "remote" });
      if (applied.state) {
        state.progress = applied.state.progress || {};
        state.favorites = new Set((applied.state.favorites || []).map(String));
        state.annotations = applied.state.annotations || state.annotations;
        serverRevision = Number(applied.state.revision) || serverRevision;
      }
      if (resultEl) resultEl.textContent = `首次同步完成：官网状态已进入本地（${Object.keys(applied.state?.progress || {}).length} 条），未知题号 ${applied.unknownIds?.length || 0} 条已保留报告。`;
      showSetupStep(5);
      refreshHomeSyncCard();
    } catch (error) {
      if (resultEl) { resultEl.textContent = `迁移失败：${error.message || String(error)}`; resultEl.dataset.error = "1"; }
    } finally {
      if (button) { button.disabled = false; button.textContent = "导入官网进度"; }
    }
  }

  function buildSyncDocument() {
    const states = {};
    for (const [id, p] of Object.entries(state.progress)) {
      const mastery = canonicalMastery(p.mastery);
      const favorite = isFavorite(id);
      if (mastery === "not_started" && !favorite && typeof p.blocked !== "boolean" && p.mastery_updated_at == null) continue;
      states[id] = {
        mastery,
        favorite,
        ...(typeof p.blocked === "boolean" ? { blocked: p.blocked } : {}),
        updated_at: p.updated_at
          ? new Date(timestampOf(p.updated_at)).toISOString()
          : new Date().toISOString(),
      };
    }
    for (const id of state.favorites) {
      if (states[id]) continue;
      states[id] = {
        mastery: "not_started",
        favorite: true,
        updated_at: new Date().toISOString(),
      };
    }
    return {
      format: "daguan-local-progress",
      version: 3,
      exported_at: new Date().toISOString(),
      states,
    };
  }

  async function localApi(pathname, options = {}) {
    const response = await fetch(`${LOCAL_API_PREFIX}${pathname}`, {
      cache: "no-store",
      ...options,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
      const error = new Error(data?.error || `本地中控台请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      error.code = data?.code || "";
      error.current = data?.current || null;
      throw error;
    }
    return data;
  }

  let legacyQrToken = 0;
  let legacyQrPollTimer = null;
  let legacyQrCountdownTimer = null;

  function stopLegacyQrFlow() {
    legacyQrToken += 1;
    if (legacyQrPollTimer) { clearTimeout(legacyQrPollTimer); legacyQrPollTimer = null; }
    if (legacyQrCountdownTimer) { clearInterval(legacyQrCountdownTimer); legacyQrCountdownTimer = null; }
  }

  async function runLegacyQrFlow({ imgSelector, placeholderSelector, hintSelector, onAuthenticated }) {
    stopLegacyQrFlow();
    const token = legacyQrToken;
    const imgEl = () => $(imgSelector);
    const placeholderEl = () => $(placeholderSelector);
    const hintEl = () => $(hintSelector);
    if (!hintEl()) return;
    if (imgEl()) imgEl().hidden = true;
    if (placeholderEl()) { placeholderEl().hidden = false; placeholderEl().textContent = "正在加载二维码…"; }
    hintEl().textContent = "正在向大观园官网获取微信二维码…";
    try {
      const session = await syncRequest("qrCreate", {});
      if (token !== legacyQrToken || !hintEl()) return;
      const expiresAt = Date.parse(session.expiresAt || "");
      const pollIntervalMs = Math.max(800, Number(session.pollIntervalMs) || 1500);
      if (imgEl()) { imgEl().src = session.qrImageDataUrl; imgEl().hidden = false; }
      if (placeholderEl()) placeholderEl().hidden = true;
      const updateLeft = () => {
        const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
        if (!hintEl()) { stopLegacyQrFlow(); return; }
        if (left <= 0) {
          stopLegacyQrFlow();
          hintEl().textContent = "二维码已过期，请点击「刷新二维码」重新获取。";
          return;
        }
        hintEl().textContent = `请用手机微信扫一扫（${left} 秒内有效）`;
      };
      updateLeft();
      legacyQrCountdownTimer = setInterval(updateLeft, 1000);
      let failures = 0;
      const poll = async () => {
        if (token !== legacyQrToken || !hintEl()) return;
        if (Date.now() >= expiresAt) {
          stopLegacyQrFlow();
          hintEl().textContent = "二维码已过期，请点击「刷新二维码」重新获取。";
          return;
        }
        try {
          const res = await syncRequest("qrPoll", { sessionId: session.sessionId });
          if (token !== legacyQrToken) return;
          failures = 0;
          if (res.status === "expired") {
            stopLegacyQrFlow();
            hintEl().textContent = "二维码已过期，请点击「刷新二维码」重新获取。";
            return;
          }
          if (res.status === "authenticated") {
            stopLegacyQrFlow();
            hintEl().textContent = `微信扫码登录成功${res.profile?.username ? `：${res.profile.username}` : ""}`;
            refreshHomeSyncCard();
            await onAuthenticated(res);
            return;
          }
          if (res.status === "scanned" && hintEl()) hintEl().textContent = "已扫码，正在完成登录…";
          legacyQrPollTimer = setTimeout(poll, pollIntervalMs);
        } catch (error) {
          if (token !== legacyQrToken) return;
          failures += 1;
          if (failures >= 3) {
            stopLegacyQrFlow();
            if (hintEl()) hintEl().textContent = `扫码连接中断：${error.message || "网络异常"}，请刷新二维码或使用登录码。`;
            return;
          }
          legacyQrPollTimer = setTimeout(poll, pollIntervalMs);
        }
      };
      legacyQrPollTimer = setTimeout(poll, pollIntervalMs);
    } catch (error) {
      if (token !== legacyQrToken || !hintEl()) return;
      if (placeholderEl()) { placeholderEl().hidden = false; placeholderEl().textContent = "获取失败"; }
      hintEl().textContent = `无法获取官方微信二维码：${error.message || String(error)}。可点击刷新或改用登录码。`;
    }
  }

  function startLegacyInlineQr() {
    return runLegacyQrFlow({
      imgSelector: "#legacy-qr-image",
      placeholderSelector: "#legacy-qr-placeholder",
      hintSelector: "#legacy-qr-hint",
      onAuthenticated: async () => {
        toast("微信扫码登录成功");
        setLegacyGuideStep("sync", 2);
        try { await runReconcilePreview(); } catch {}
      },
    });
  }

  function startSetupWizardQr() {
    return runLegacyQrFlow({
      imgSelector: "#setup-qr-image",
      placeholderSelector: "#setup-qr-placeholder",
      hintSelector: "#setup-qr-hint",
      onAuthenticated: async () => {
        toast("微信扫码登录成功");
        showSetupStep(3);
      },
    });
  }

  function syncRequest(action, payload = {}) {
    if (action === "qrPoll") {
      return localApi(`/integrations/cxyonly/qr/session/${encodeURIComponent(String(payload?.sessionId || ""))}`, { method: "GET" });
    }
    const routes = {
      status: ["/integrations/cxyonly/status", "GET"],
      qrCreate: ["/integrations/cxyonly/qr/session", "POST"],
      login: ["/integrations/cxyonly/login", "POST"],
      logout: ["/integrations/cxyonly/logout", "POST"],
      pullPreview: ["/integrations/cxyonly/pull/preview", "POST"],
      pullApply: ["/integrations/cxyonly/pull/apply", "POST"],
      pushPreview: ["/integrations/cxyonly/push/preview", "POST"],
      pushApply: ["/integrations/cxyonly/push/apply", "POST"],
      reconcilePreview: ["/integrations/cxyonly/reconcile/preview", "POST"],
      reconcileApply: ["/integrations/cxyonly/reconcile/apply", "POST"],
    };
    const route = routes[action];
    if (!route) return Promise.reject(new Error(`未知同步操作：${action}`));
    return localApi(route[0], { method: route[1], ...(route[1] === "POST" ? { body: JSON.stringify(payload) } : {}) });
  }

  // Public Web API for the sync panel and future integrations. The local
  // Node console remains the only component that can talk to the official site.
  const publicSyncApi = Object.freeze({
    status: () => syncRequest("status"),
    pullOnlineProgress: () => syncRequest("pullPreview"),
    previewPush: (localProgress = buildSyncDocument()) =>
      syncRequest("pushPreview", { document: localProgress }),
    pushProgress: async (localProgress = buildSyncDocument(), previewId = "") => {
      const preview = previewId
        ? { previewId }
        : await syncRequest("pushPreview", { document: localProgress });
      if (!preview.previewId) return preview;
      return syncRequest("pushApply", { previewId: preview.previewId });
    },
  });
  globalThis.daguanSync = publicSyncApi;
  try {
    globalThis.sync = publicSyncApi;
  } catch {
    // Some hosts reserve window.sync; daguanSync is the stable alias.
  }

  function showSyncResult(text, error = false) {
    const el = $("#sync-result");
    if (!el) return;
    const details = $("#sync-result-details");
    if (details) details.hidden = false;
    el.dataset.error = error ? "1" : "0";
    el.textContent = text;
  }

  async function checkRuntimeVersion() {
    try {
      const response = await fetch("./api/runtime", { cache: "no-store" });
      if (!response.ok) return;
      const runtime = await response.json();
      if (!runtime.appVersion) return;
      let seen = "";
      try { seen = localStorage.getItem(RUNTIME_SEEN_KEY) || ""; } catch { /* storage unavailable */ }
      // 版本与服务端不一致且用户还没确认过这一版时才提醒，避免横幅常驻。
      if (runtime.appVersion !== APP_VERSION && runtime.appVersion !== seen) {
        const banner = $("#update-banner");
        if (banner) banner.dataset.visible = "1";
      }
    } catch { /* local server may be unavailable in offline mode */ }
  }

  function saveLearningPosition(strict = false) {
    try {
      sessionStorage.setItem(POSITION_KEY, JSON.stringify({ view: state.view, cat: state.currentCatId, question: currentQ()?.id, queueIds: state.currentCatId == null ? state.queue.map(q => String(q.id)) : null, index: state.index, mode: state.mode, scroll: $("#main")?.scrollTop || 0 }));
    } catch (error) { if (strict === true) throw error; }
  }

  function queueLastStudyPosition() {
    if (!serverStateAvailable || !serverStateHydrated || !state.currentCatId || !currentQ()) return;
    state.last_study = { category_id: state.currentCatId, question_id: String(currentQ().id), mode: state.mode, updated_at: new Date().toISOString() };
    fetch("./api/state/last-study", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": String(serverRevision) },
      body: JSON.stringify({ ...state.last_study, revision: serverRevision }),
    }).then(async (response) => {
      if (!response.ok) return;
      const result = await response.json();
      serverRevision = Number(result.revision) || serverRevision;
    }).catch(() => {});
  }

  async function restoreLearningPosition() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(POSITION_KEY) || "null");
      const position = saved || (state.last_study ? { view: "browse", cat: state.last_study.category_id, question: state.last_study.question_id, mode: state.last_study.mode } : null);
      if (!position || position.view !== "browse") return;
      if (position.cat == null && Array.isArray(position.queueIds) && position.queueIds.length) {
        await ensureIndexes();
        const questions = await loadQueueQuestions(position.queueIds);
        beginBrowse(questions, "继续练习", null);
        state.index = Math.max(0, questions.findIndex(q => String(q.id) === String(position.question)));
        if (position.mode === "single") enterFocusMode(); else applyMode("list");
        if (state.mode === "single") renderSingle();
        return;
      }
      if (position.cat == null) return;
      // A single-question view needs a loaded queue. Applying it before
      // openCategory() would switch the home view to an empty browse view,
      // which looks like a white screen when restoring a saved session.
      if (position.mode === "list") applyMode("list");
      await ensureIndexes();
      const trail = findCat(position.cat) || [];
      const node = trail[trail.length - 1];
      let leafId = node && isCategoryLeaf(node) ? node.id : null;
      if (!leafId) {
        const leaves = chapterLeavesFor(position.cat);
        const questionId = position.question || state.last_study?.question_id;
        const matched = leaves.find((entry) => questionId != null && (state.catQuestions[String(entry.node.id)] || []).some((id) => String(id) === String(questionId)));
        leafId = matched?.node?.id || leaves.find((entry) => (state.catQuestions[String(entry.node.id)] || []).length)?.node?.id || null;
      }
      const opened = leafId != null
        ? await openCategory(leafId, position.question || state.last_study?.question_id, { silent: true })
        : false;
      if (!position.question && Number.isFinite(Number(position.index))) state.index = Math.min(state.queue.length - 1, Math.max(0, Number(position.index)));
      if (opened && position.mode === "single") enterFocusMode();
      requestAnimationFrame(() => { if ($("#main")) $("#main").scrollTop = Number(position.scroll) || 0; });
    } catch {}
  }

  let reconcilePreview = null;

  function syncMasteryLabel(value) {
    return MASTERY_LABEL[canonicalMastery(value)] || String(value || "状态变化");
  }

  function syncQuestionPathMap() {
    const map = new Map();
    for (const entry of flattenCategoryLeaves()) {
      const path = entry.trail.map((node) => node.name).filter(Boolean).join(" / ") || "未归类章节";
      for (const id of state.catQuestions[String(entry.node.id)] || []) {
        if (!map.has(String(id))) map.set(String(id), path);
      }
    }
    return map;
  }

  function syncChangeLabels(item, direction) {
    if (direction === "to-local") {
      if (item.field === "mastery") return syncMasteryLabel(item.value);
      if (item.field === "favorite") return item.value ? "加入收藏" : "取消收藏";
      return "本地状态变化";
    }
    const payload = item.payload || {};
    const labels = [];
    if (payload.mastery != null) labels.push(syncMasteryLabel(payload.mastery));
    if (Object.prototype.hasOwnProperty.call(payload, "is_favorite")) labels.push(payload.is_favorite ? "加入收藏" : "取消收藏");
    return labels.join(" · ") || "状态变化";
  }

  function renderSyncDetails(preview) {
    const detail = $("#sync-detail");
    const content = $("#sync-detail-content");
    if (!detail || !content) return;
    const paths = syncQuestionPathMap();
    const directions = [
      { title: "本地 → 官网", direction: "to-remote", items: preview.remoteOperations || [] },
      { title: "官网 → 本地", direction: "to-local", items: preview.localChanges || [] },
    ];
    const rendered = directions.map(({ title, direction, items }) => {
      const groups = new Map();
      for (const item of items) {
        const id = String(item.questionId ?? item.question_id ?? "");
        if (!id) continue;
        const path = paths.get(id) || "未归类章节";
        if (!groups.has(path)) groups.set(path, new Map());
        const questions = groups.get(path);
        if (!questions.has(id)) questions.set(id, syncChangeLabels(item, direction));
        else {
          const previous = questions.get(id);
          const next = syncChangeLabels(item, direction);
          if (next && !previous.includes(next)) questions.set(id, `${previous} · ${next}`);
        }
      }
      const groupMarkup = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "zh-CN")).map(([path, questions]) => `
        <details class="sync-detail-group">
          <summary>${escapeHtml(path)} · ${questions.size} 道题</summary>
          <div class="sync-detail-questions">${[...questions.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([id, label]) => `<span class="sync-detail-question">#${escapeHtml(id)}<small>${escapeHtml(label)}</small></span>`).join("")}</div>
        </details>`).join("");
      return `<details class="sync-detail-direction"${groups.size ? "" : " hidden"}>
        <summary>${title} · ${items.length} 道题</summary>
        <div class="sync-detail-groups">${groupMarkup}</div>
      </details>`;
    }).join("");
    content.innerHTML = rendered || `<p class="sync-detail-empty">没有需要展开的题目变化。</p>`;
    detail.hidden = !directions.some(({ items }) => items.length);
    detail.open = false;
  }

  function formatReconcilePreview(preview) {
    const s = preview.summary || {};
    const mastery = s.masteryChanges || {};
    const localMastery = s.localMasteryChanges || {};
    const remoteQuestions = Number(s.remoteQuestionCount ?? new Set((preview.localChanges || []).map((item) => String(item.questionId))).size);
    const localQuestions = Number(s.localQuestionCount ?? new Set((preview.remoteOperations || []).map((item) => String(item.questionId))).size);
    const conflictQuestions = Number(s.conflictQuestionCount ?? s.conflicts ?? 0);
    const summary = $("#sync-summary");
    const note = $("#sync-summary-note");
    const card = $("#sync-flow-card");
    const applyButton = $("#btn-sync-push");
    const winnerWrap = $("#sync-winner-wrap");
    renderSyncDetails(preview);
    if (card) card.dataset.state = remoteQuestions || localQuestions ? "ready" : "no_changes";
    if (summary) {
      summary.textContent = remoteQuestions && localQuestions
        ? `官网将更新本地 ${remoteQuestions} 道题；本地将上传官网 ${localQuestions} 道题。`
        : remoteQuestions
          ? `官网有 ${remoteQuestions} 道题的新进度，将更新到本地。`
          : localQuestions
            ? `本地有 ${localQuestions} 道题的新进度，将上传到官网。`
            : "两边进度已经一致，无需同步。";
    }
    if (note) note.textContent = remoteQuestions && localQuestions
      ? "两边都会更新；确认前不会写入任何数据。"
      : remoteQuestions
        ? "这次不会修改官网。确认后只更新本地。"
        : localQuestions
          ? `确认后会上传官网，可能计入官网今日刷题数 ${preview.activityImpact?.possibleTodayWrites || 0} 项。`
          : "你可以直接关闭此窗口。";
    if (applyButton) {
      applyButton.hidden = !(remoteQuestions || localQuestions);
      applyButton.disabled = !(remoteQuestions || localQuestions);
      applyButton.textContent = remoteQuestions && localQuestions ? "确认同步两边进度" : remoteQuestions ? "更新本地" : localQuestions ? "上传到官网" : "无需同步";
    }
    if (winnerWrap) winnerWrap.hidden = conflictQuestions === 0;
    return [
      `检查完成：官网 ${s.remoteEntries || 0} 条状态`,
      `官网 → 本地：${remoteQuestions} 道题（掌握 ${Object.values(localMastery).reduce((a, b) => a + Number(b || 0), 0)} 项字段变化）`,
      `本地 → 官网：${localQuestions} 道题（掌握 ${Object.values(mastery).reduce((a, b) => a + Number(b || 0), 0)} 项字段变化）`,
      `冲突：${conflictQuestions} 道题；未知题号：${s.unknown || 0} 项`,
      `收藏字段变化：${s.favoriteChanges || 0} 项`,
      `活动日历：已读取 ${preview.activityImpact?.remoteActivityDays ?? "未知"} 天；官网写入可能计入今日刷题数 ${preview.activityImpact?.possibleTodayWrites || 0} 项`,
      `题库：${preview.catalog?.total || "未知"} 题（${preview.catalog?.version || "未标记版本"}）`,
      ...(preview.catalog?.refreshed?.warning ? [`提示：${preview.catalog.refreshed.warning}`] : []),
      preview.unknownIds?.length ? `未知题号将保留并报告：${preview.unknownIds.slice(0, 12).join(", ")}${preview.unknownIds.length > 12 ? "…" : ""}` : "没有未知题号",
    ].join("\n");
  }

  async function runReconcilePreview() {
    const pullButton = $("#btn-sync-pull");
    const applyButton = $("#btn-sync-push");
    const card = $("#sync-flow-card");
    const summary = $("#sync-summary");
    const note = $("#sync-summary-note");
    const detail = $("#sync-detail");
    const winner = $("#sync-conflict-winner")?.value || "latest";
    if (pullButton) { pullButton.disabled = true; pullButton.textContent = "正在检查…"; }
    if (applyButton) { applyButton.hidden = true; applyButton.disabled = true; }
    if (card) card.dataset.state = "checking";
    if (detail) detail.hidden = true;
    if (summary) summary.textContent = "正在检查官网和本地进度…";
    if (note) note.textContent = "这是只读检查，不会修改任何数据。";
    showSyncResult("正在读取官网掌握状态、收藏、最近学习和活动日历…");
    try {
      await ensureIndexes();
      try {
        localStorage.setItem("daguan_browser_backup_before_reconcile_v2", JSON.stringify({ progress: state.progress, favorites: [...state.favorites], picked: [...state.picked], saved_at: new Date().toISOString() }));
      } catch {}
      reconcilePreview = await syncRequest("reconcilePreview", { winner });
      showSyncResult(formatReconcilePreview(reconcilePreview));
      if ($("#legacy-sync-inline")) setLegacyGuideStep("sync", 3);
      return reconcilePreview;
    } catch (error) {
      reconcilePreview = null;
      if (card) card.dataset.state = "error";
      if (summary) summary.textContent = "检查失败";
      if (note) note.textContent = error.message || String(error);
      showSyncResult(String(error.message || error), true);
      if ($("#legacy-sync-inline")) setLegacyGuideStep("sync", 3);
      throw error;
    } finally {
      if (pullButton) { pullButton.disabled = false; pullButton.textContent = "重新检查同步内容"; }
    }
  }

  function remoteMasteryToLocal(value) {
    return canonicalMastery(value);
  }

  function summarizeRemoteSyncDocument(documentValue) {
    const entries = documentValue?.question_states?.states || [];
    let masteryChanges = 0;
    let favoriteAdds = 0;
    let unknown = 0;
    for (const entry of entries) {
      const id = String(entry.question_id ?? entry.id ?? "");
      if (!id) continue;
      const known = state.idIndex[id] || Object.prototype.hasOwnProperty.call(state.progress, id);
      if (!known) {
        unknown += 1;
        continue;
      }
      const remote = entry.user_state || entry;
      const mastery = remoteMasteryToLocal(remote.mastery);
      if (mastery !== "not_started" && state.progress[id]?.mastery !== mastery) {
        masteryChanges += 1;
      }
      if (
        (remote.favorite === true || remote.is_favorite === true || remote.favorited_at) &&
        !isFavorite(id)
      ) {
        favoriteAdds += 1;
      }
    }
    return { entries: entries.length, masteryChanges, favoriteAdds, unknown };
  }

  function applyRemoteSyncDocument(documentValue) {
    const entries = documentValue?.question_states?.states || [];
    let updated = 0;
    let favorites = 0;
    let unknown = 0;
    for (const entry of entries) {
      const id = String(entry.question_id ?? entry.id ?? "");
      if (!id) continue;
      const known = state.idIndex[id] || Object.prototype.hasOwnProperty.call(state.progress, id);
      if (!known) {
        unknown += 1;
        continue;
      }
      const remote = entry.user_state || entry;
      const mastery = remoteMasteryToLocal(remote.mastery);
      const cur = state.progress[id] || {};
      if (mastery !== "not_started") {
        state.progress[id] = {
          ...cur,
          mastery,
          error_prone: remote.mastery === "not_known" ? true : cur.error_prone === true,
          seen: true,
          updated_at: Date.now(),
          remote_updated_at: remote.updated_at || remote.updatedAt || null,
        };
        updated += 1;
      }
      if (typeof remote.blocked === "boolean" && remote.blocked !== (cur.blocked === true)) {
        state.progress[id] = { ...(state.progress[id] || cur), blocked: remote.blocked, updated_at: Date.now() };
        updated += 1;
      }
      if (remote.favorite === true || remote.is_favorite === true || remote.favorited_at) {
        state.favorites.add(id);
        favorites += 1;
      }
    }
    saveProgress();
    saveFavorites();
    flushPersist();
    renderHome();
    if (state.view === "browse") {
      if (state.mode === "list") renderFeed(true);
      else renderSingle();
    }
    return { entries: entries.length, updated, favorites, unknown };
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  }

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function closeSheet(id) {
    const el = document.getElementById(id);
    if (el && typeof el.close === "function" && el.open) el.close();
    if (lastDialogTrigger && typeof lastDialogTrigger.focus === "function") {
      lastDialogTrigger.focus({ preventScroll: true });
      lastDialogTrigger = null;
    }
  }

  function openSheet(id, trigger = document.activeElement) {
    const el = document.getElementById(id);
    if (el && typeof el.showModal === "function") {
      lastDialogTrigger = trigger && trigger !== document.body ? trigger : null;
      el.showModal();
      window.setTimeout(() => {
        const target = el.querySelector("button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])");
        target?.focus({ preventScroll: true });
      }, 0);
    }
  }

  function exportScopeLabel(scope) {
    if (scope === "picked") return "已勾选";
    if (scope === "todo") return "未掌握";
    if (scope === "forgot") return "易错题";
    if (scope === "mastered") return "已掌握";
    return state.crumb || "当前列表";
  }

  async function collectExportQuestions(scope) {
    await ensureIndexes();
    if (scope === "queue") return state.queue.slice();
    if (scope === "picked") {
      const ids = pickedIdsOrdered();
      if (!ids.length) return [];
      return loadQueueQuestions(ids);
    }
    const b = progressBuckets();
    let ids = [];
    if (scope === "todo") ids = [...b.forgot, ...b.learning];
    else if (scope === "forgot") ids = b.forgot;
    else if (scope === "mastered") ids = b.mastered;
    if (!ids.length) return [];
    return loadQueueQuestions(ids);
  }

  function renderPrintOptions(q) {
    const opts = q.options || [];
    if (!opts.length) return "";
    const rows = opts
      .map((opt, i) => {
        const lab = opt.label || String.fromCharCode(65 + i);
        return `<div class="print-opt"><span class="lab">${escapeHtml(lab)}.</span><div class="md">${renderMarkdown(opt.content_md || "")}</div></div>`;
      })
      .join("");
    return `<div class="print-opts">${rows}</div>`;
  }

  function printMastHtml(qs, { title, withAnswers, withExpl }) {
    const extra = [withAnswers ? "含答案" : "", withExpl ? "含解析" : ""].filter(Boolean).join(" · ");
    return `<header class="print-mast">
        <strong>${escapeHtml(title)}</strong>
        <span>${qs.length} 题${extra ? " · " + extra : ""} · ${escapeHtml(formatDate())}</span>
      </header>`;
  }

  function printQuestionHtml(q, i, { withAnswers, withExpl }) {
    const bits = [TYPE_LABEL[q.type] || q.type, q.source, `#${q.id}`].filter(Boolean);
    const meta = `${i + 1}. ${bits.join(" · ")}`;
    let key = "";
    if (withAnswers) {
      key = `<div class="print-key"><div class="print-key-row"><span class="print-lab">答</span><div class="md">${renderMarkdown(q.answer || "（无）")}</div></div>`;
      if (withExpl) {
        const nativeBody = nativeSolutionBody(q);
        key += nativeBody
          ? `<div class="print-key-row"><span class="print-lab">析</span><div class="native-solution">${nativeBody}</div></div>`
          : `<div class="print-key-row"><span class="print-lab">析</span><div class="md">${renderMarkdown(q.explanation || "（无）")}</div></div>`;
      }
      key += `</div>`;
    }
    return `<article class="print-q">
          <p class="print-q-meta">${escapeHtml(meta)}</p>
          <div class="md stem">${renderMarkdown(q.stem)}</div>
          ${renderPrintOptions(q)}
          ${key}
        </article>`;
  }

  async function waitPrintAssets(root) {
    const imgs = [...root.querySelectorAll("img")];
    await Promise.all(
      imgs.map((img) => {
        if (img.complete && img.naturalWidth) return Promise.resolve();
        return img.decode ? img.decode().catch(() => {}) : new Promise((res) => {
          img.addEventListener("load", res, { once: true });
          img.addEventListener("error", res, { once: true });
        });
      })
    );
    if (document.fonts && document.fonts.ready) {
      try {
        await document.fonts.ready;
      } catch {
        /* ignore */
      }
    }
  }

  let printGen = 0;

  function closePrintPreview() {
    printGen += 1;
    document.body.classList.remove("print-preview");
    const stage = $("#print-stage");
    stage.hidden = true;
    stage.classList.add("hidden");
    $("#print-doc").innerHTML = "";
  }

  function yieldFrame() {
    return new Promise((r) => requestAnimationFrame(() => r()));
  }

  async function openPrintPreview(qs, opts) {
    const gen = ++printGen;
    const fname = `大观园-${safeFilename(opts.title)}-${isoDate()}.pdf`;
    const stage = $("#print-stage");
    const doc = $("#print-doc");
    doc.innerHTML = printMastHtml(qs, opts);
    $("#print-meta").textContent = `正在排版 0 / ${qs.length}`;
    stage.hidden = false;
    stage.classList.remove("hidden");
    document.body.classList.add("print-preview");
    window.scrollTo(0, 0);

    const chunk = 8;
    for (let i = 0; i < qs.length; i += chunk) {
      if (gen !== printGen) return;
      let html = "";
      const end = Math.min(i + chunk, qs.length);
      for (let j = i; j < end; j++) html += printQuestionHtml(qs[j], j, opts);
      doc.insertAdjacentHTML("beforeend", html);
      $("#print-meta").textContent = `正在排版 ${end} / ${qs.length}`;
      await yieldFrame();
      if (i && i % 64 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    if (gen !== printGen) return;
    $("#print-meta").textContent = `${qs.length} 题 · ${opts.title} · ${fname}`;
    await waitPrintAssets(doc);
  }

  function refreshExportCounts() {
    const b = progressBuckets();
    const set = (id, n) => {
      const el = document.getElementById(id);
      if (el) el.textContent = n ? `（${n}）` : "";
    };
    set("export-count-picked", state.picked.size);
    set("export-count-queue", state.queue.length);
    set("export-count-todo", b.forgot.length + b.learning.length);
    set("export-count-forgot", b.forgot.length);
    set("export-count-mastered", b.mastered.length);
    const pickedRadio = document.querySelector('input[name="export-scope"][value="picked"]');
    const queueRadio = document.querySelector('input[name="export-scope"][value="queue"]');
    if (pickedRadio) pickedRadio.disabled = !state.picked.size;
    if (queueRadio) queueRadio.disabled = !state.queue.length;
    if (state.picked.size && pickedRadio) pickedRadio.checked = true;
    else if (state.queue.length && queueRadio) queueRadio.checked = true;
    else if (!state.queue.length && !state.picked.size) {
      const mastered = document.querySelector('input[name="export-scope"][value="mastered"]');
      const todo = document.querySelector('input[name="export-scope"][value="todo"]');
      if (mastered && b.mastered.length) mastered.checked = true;
      else if (todo && (b.forgot.length || b.learning.length)) todo.checked = true;
    }
  }

  async function runExportPreview() {
    const scope =
      document.querySelector('input[name="export-scope"]:checked')?.value || "queue";
    const withAnswers = $("#export-answers").checked;
    const withExpl = $("#export-expl").checked && withAnswers;
    const btn = $("#btn-export-go");
    btn.disabled = true;
    btn.textContent = "正在整理题目…";
    try {
      const qs = await collectExportQuestions(scope);
      if (!qs.length) {
        toast(
          scope === "picked"
            ? "还没有勾选题目，点卡片左侧方框即可"
            : scope === "queue"
              ? "当前没有可导出的列表，先打开一个分类"
              : "这个范围里没有题目"
        );
        return;
      }
      closeSheet("dlg-export");
      await openPrintPreview(qs, {
        title: exportScopeLabel(scope),
        withAnswers,
        withExpl,
      });
    } catch (err) {
      console.error(err);
      toast("导出失败：" + (err.message || String(err)));
    } finally {
      btn.disabled = false;
      btn.textContent = "生成预览";
    }
  }

  function refreshSyncStats() {
    const b = progressBuckets();
    const set = (id, n) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(n);
    };
    set("sync-n-mastered", b.mastered.length);
    set("sync-n-forgot", b.forgot.length);
    set("sync-n-learning", b.learning.length);
    set("local-n-mastered", b.mastered.length);
    set("local-n-forgot", b.forgot.length);
    set("local-n-learning", b.learning.length);
    const updated = $("#local-updated");
    if (updated) {
      updated.textContent = state.savedAt
        ? `本机最近写入 ${formatDate(new Date(state.savedAt))} ${String(new Date(state.savedAt).getHours()).padStart(2, "0")}:${String(new Date(state.savedAt).getMinutes()).padStart(2, "0")}`
        : "";
    }
    const empty = !b.mastered.length && !b.forgot.length && !b.learning.length;
    const hint = $("#sync-empty-hint");
    if (hint) hint.hidden = !empty;
    const copyBtn = $("#btn-copy-script");
    if (copyBtn) copyBtn.disabled = empty;
    const share = $("#btn-share-progress");
    if (share) share.hidden = !navigator.share;
    refreshHomeSyncCard();
  }

  function parseProgressBundle(text) {
    const data = JSON.parse(text);
    if (data && data.progress && typeof data.progress === "object" && !Array.isArray(data.progress)) {
      return {
        kind: "full",
        progress: data.progress,
        favorites: Array.isArray(data.favorites) ? data.favorites.map(String) : [],
        annotations: data.annotations && typeof data.annotations === "object" ? data.annotations : {},
        visitHistory: Array.isArray(data.visit_history) ? data.visit_history : [],
      };
    }
    const map = {};
    const favorites = [];
    const put = (id, code) => {
      const key = String(id);
      if (!key || code == null) return;
      if (code === "m" || code === "mastered") map[key] = "mastered";
      else if (code === "error_prone") map[key] = "error_prone";
      else if (code === "f" || code === "forgot" || code === "not_known") map[key] = "not_known";
      else if (code === "l" || code === "learning" || code === "needs_practice") map[key] = "needs_practice";
    };
    if (data && data.states && typeof data.states === "object" && !Array.isArray(data.states)) {
      for (const [id, value] of Object.entries(data.states)) {
        if (!value || typeof value !== "object") continue;
        put(id, value.mastery);
        if (value.favorite === true || value.favorited_at) favorites.push(id);
      }
      return { kind: "map", map, favorites, visitHistory: Array.isArray(data.visit_history) ? data.visit_history : [] };
    }
    if (data && Array.isArray(data.question_states?.states)) {
      for (const entry of data.question_states.states) {
        const id = String(entry?.question_id ?? entry?.id ?? "");
        const userState = entry?.user_state || entry;
        if (!id || !userState || typeof userState !== "object") continue;
        put(id, userState.mastery);
        if (userState.favorite === true || userState.is_favorite === true || userState.favorited_at) {
          favorites.push(id);
        }
      }
      return { kind: "map", map, favorites, visitHistory: Array.isArray(data.visit_history) ? data.visit_history : [] };
    }
    if (data && data.map && typeof data.map === "object" && !Array.isArray(data.map)) {
      for (const [id, v] of Object.entries(data.map)) put(id, v);
      return { kind: "map", map, favorites, visitHistory: Array.isArray(data.visit_history) ? data.visit_history : [] };
    }
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [id, v] of Object.entries(data)) {
        if (v && typeof v === "object" && v.mastery) put(id, v.mastery);
        else if (typeof v === "string") put(id, v);
      }
    }
    return { kind: "map", map, favorites, visitHistory: Array.isArray(data?.visit_history) ? data.visit_history : [] };
  }

  function applyImportedMap(map, favorites = []) {
    const ids = Object.keys(map);
    if (!ids.length && !favorites.length) {
      toast("进度包是空的");
      return 0;
    }
    let n = 0;
    for (const id of ids) {
      const mastery = map[id];
      if (!mastery) continue;
      const cur = state.progress[id] || {};
      state.progress[id] = { ...cur, mastery: mastery === "error_prone" ? (cur.mastery || "needs_practice") : mastery, error_prone: mastery === "not_known" || mastery === "error_prone" || cur.error_prone === true, seen: true, updated_at: Date.now() };
      n += 1;
    }
    for (const id of favorites) state.favorites.add(String(id));
    saveProgress();
    saveFavorites();
    flushPersist();
    renderHome();
    if (state.view === "browse") {
      if (state.mode === "list") renderFeed(true);
      else renderSingle();
    }
    refreshSyncStats();
    updateStats();
    return n;
  }

  async function importProgressText(text) {
    if (!previewPrivateAllowed()) return;
    const raw = String(text || "").trim();
    if (!raw) {
      toast("没有可导入的内容");
      return;
    }
    let bundle;
    try {
      bundle = parseProgressBundle(raw);
      window.DaguanStudyActivity?.validateBackup(JSON.parse(raw).study_activity);
    } catch {
      toast("JSON 解析失败，请检查粘贴内容");
      return;
    }
    let n = 0;
    if (bundle.kind === "full") {
      state.progress = mergeProgress(state.progress, bundle.progress);
      for (const id of bundle.favorites || []) state.favorites.add(String(id));
      state.annotations = { ...state.annotations, ...(bundle.annotations || {}) };
      saveProgress();
      flushPersist();
      renderHome();
      if (state.view === "browse") {
        if (state.mode === "list") renderFeed(true);
        else renderSingle();
      }
      refreshSyncStats();
      updateStats();
      n = Object.keys(bundle.progress).length;
    } else {
      n = applyImportedMap(bundle.map, bundle.favorites);
    }
    if (bundle.visitHistory?.length) {
      try { await window.DaguanVisitHistory.merge(bundle.visitHistory); }
      catch { toast("进度已导入，但做题历史恢复失败，请重试导入"); return; }
    }
    try { await window.DaguanStudyActivity?.restore(JSON.parse(raw).study_activity, bundle.progress || Object.fromEntries(Object.entries(bundle.map || {}).map(([id, mastery]) => [id, { mastery }]))); }
    catch (error) { toast(`进度已导入，但战报恢复失败：${error.message}`); return; }
    if (n) toast(`已写入本地 ${n} 题`);
  }

  /* ---------- AI tutor / focus mode ---------- */

  function aiPrefs() {
    try { return JSON.parse(localStorage.getItem(AI_PREFS_KEY) || "{}") || {}; } catch { return {}; }
  }

  function saveAiPrefs(value) {
    try { localStorage.setItem(AI_PREFS_KEY, JSON.stringify(value)); } catch {}
  }

  function currentAiQuestion() {
    if (state.aiQuestionId != null) return getQuestionSync(state.aiQuestionId);
    if (state.mode === "single") return currentQ();
    const cards = [...(els.qFeed?.querySelectorAll(".q-card[data-id]") || [])];
    if (!cards.length) return null;
    const center = window.innerHeight / 2;
    const card = cards.sort((a, b) => Math.abs(a.getBoundingClientRect().top + a.offsetHeight / 2 - center) - Math.abs(b.getBoundingClientRect().top + b.offsetHeight / 2 - center))[0];
    return getQuestionSync(card?.dataset.id);
  }

  function getQuestionSync(id) {
    const key = String(id);
    return state.queue.find((q) => String(q.id) === key) || null;
  }

  function aiQuestionPayload(q) {
    const p = progressOf(q?.id);
    const annotation = state.annotations[String(q?.id)]?.markdown || "";
    return {
      id: q?.id,
      category_path: q?.category_path || "",
      source: q?.source || "",
      type: q?.type || "",
      stem: q?.stem || "",
      options: q?.options || [],
      answer: q?.answer || "",
      explanation: q?.explanation || "",
      userAnswer: [...(state.mode === "single" ? state.selected : cardState(q?.id).selected)].join(", "),
      annotation,
      mastery: p.mastery || "not_started",
      errorProne: p.error_prone === true,
      favorite: isFavorite(q?.id),
    };
  }

  async function questionImages(q, signal) {
    return window.DaguanAIQuestionImages.collect({ question: q, assetUrl, fetch, location, signal });
  }

  function enhanceAiDiagrams(item, content) {
    const matches = [...String(content || "").matchAll(/```daguan-diagram\s*([\s\S]*?)```/gi)].slice(0, 2);
    for (const match of matches) {
      let spec;
      try { spec = JSON.parse(match[1]); } catch { continue; }
      if (!spec || typeof spec !== "object" || typeof spec.kind !== "string") continue;
      const figure = document.createElement("figure");
      figure.className = "ai-diagram";
      figure.innerHTML = `<figcaption>图形解释 · ${escapeHtml(spec.title || "安全示意图")}</figcaption><div class="ai-diagram-status">正在生成图形…</div>`;
      item.appendChild(figure);
      fetch("./api/ai/diagram", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(spec) })
        .then((response) => response.ok ? response.json() : Promise.reject(new Error("图形生成失败")))
        .then((result) => {
          const status = figure.querySelector(".ai-diagram-status");
          if (status) status.innerHTML = safeRender.svg(result.svg || "图形生成失败");
        })
        .catch(() => { const status = figure.querySelector(".ai-diagram-status"); if (status) status.textContent = "图形暂时不可用，文字解答仍然保留。"; });
    }
  }

  function renderAiMessage(content, role, pending = false) {
    const item = document.createElement("article");
    item.className = `ai-message ai-message-${role}`;
    const body = document.createElement("div");
    body.className = "ai-message-body md";
    body.innerHTML = renderMarkdown(content || (pending ? "正在思考…" : ""));
    item.appendChild(body);
    if (role === "assistant" && !pending) enhanceAiDiagrams(item, content);
    if (role === "assistant" && !pending) {
      const actions = document.createElement("div");
      actions.className = "ai-message-actions";
      const save = document.createElement("button");
      save.type = "button"; save.className = "btn ghost"; save.textContent = "保存到批注";
      save.addEventListener("click", () => {
        const selected = String(window.getSelection?.()?.toString() || "").trim();
        appendToAnnotation(selected || content);
      });
      const copy = document.createElement("button");
      copy.type = "button"; copy.className = "btn ghost"; copy.textContent = "复制";
      copy.addEventListener("click", async () => toast(await copyText(content) ? "已复制 AI 解答" : "复制失败"));
      actions.append(save, copy);
      item.appendChild(actions);
    }
    return item;
  }

  function renderAiHistory(history) {
    if (!els.aiMessages) return;
    els.aiMessages.innerHTML = "";
    const messages = Array.isArray(history?.messages) ? history.messages : [];
    if (!messages.length) {
      els.aiMessages.innerHTML = `<div class="ai-empty">${iconMarkup("spark")}<strong>先问一个问题</strong><p>题目上下文已经准备好，选择下方提示或直接输入你的疑问。</p></div>`;
      return;
    }
    messages.forEach((message) => {
      if (message.role !== "user" && message.role !== "assistant") return;
      els.aiMessages.appendChild(renderAiMessage(message.content, message.role));
    });
    els.aiMessages.scrollTop = els.aiMessages.scrollHeight;
  }

  async function loadAiHistory() {
    const q = currentAiQuestion();
    if (!q || !state.aiProfileId) { renderAiHistory(null); return; }
    try {
      const response = await fetch(`./api/ai/conversations/${encodeURIComponent(state.aiProfileId)}/${encodeURIComponent(q.id)}`, { cache: "no-store" });
      renderAiHistory(response.ok ? await response.json() : null);
    } catch { renderAiHistory(null); }
  }

  async function loadAiProfiles() {
    try {
      const response = await fetch("./api/ai/profiles", { cache: "no-store" });
      const data = await response.json();
      state.aiProfiles = Array.isArray(data.profiles) ? data.profiles : [];
      const preferred = aiPrefs().profileId;
      state.aiProfileId = state.aiProfiles.find((item) => item.id === preferred)?.id || state.aiProfiles.find((item) => item.active)?.id || state.aiProfiles[0]?.id || "";
      if (els.aiProfileSelect) {
        els.aiProfileSelect.innerHTML = state.aiProfiles.length ? state.aiProfiles.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${item.model ? ` · ${escapeHtml(item.model)}` : ""}</option>`).join("") : `<option value="">未配置 AI</option>`;
        els.aiProfileSelect.value = state.aiProfileId;
        updateAiStreaming();
      }
      renderAiProfilesSettings();
      if (state.aiOpen) loadAiHistory();
    } catch { state.aiProfiles = []; renderAiProfilesSettings(); }
  }

  function openAiSettings() {
    openSheet("dlg-appearance");
    window.setTimeout(() => $("#ai-services-settings")?.scrollIntoView({ block: "center" }), 80);
  }

  function applyAiComposePosition() {
    const form = $("#ai-compose");
    if (!form) return;
    const mode = ["drawer", "left", "right"].includes(uiPrefs.aiComposePosition) ? uiPrefs.aiComposePosition : "left";
    const slot = $("#ai-compose-slot");
    form.dataset.aiComposePosition = mode;
    form.classList.toggle("ai-compose-dock", mode !== "drawer");
    if (mode === "drawer" && slot) slot.appendChild(form);
    else if (mode !== "drawer") document.body.appendChild(form);
    if (state.aiOpen) setAiTab(state.aiTab);
    else form.classList.add("hidden");
  }

  function setAiTab(tab) {
    state.aiTab = tab === "note" ? "note" : "chat";
    document.querySelectorAll("[data-ai-tab]").forEach((el) => { const active = el.dataset.aiTab === state.aiTab; el.classList.toggle("active", active); el.setAttribute("aria-selected", String(active)); });
    document.querySelectorAll("[data-ai-panel]").forEach((el) => el.classList.toggle("hidden", el.dataset.aiPanel !== state.aiTab));
    $("#ai-compose")?.classList.toggle("hidden", !state.aiOpen || state.aiTab !== "chat");
    if (state.aiTab === "note") renderQuestionNote();
  }

  function openAiDrawer(q = currentAiQuestion(), tab = "chat") {
    if (!previewPrivateAllowed()) return;
    if (!q) { toast("请先打开一道题"); return; }
    clearAiForQuestion(q);
    state.aiOpen = true;
    const line = $("#ai-context-line");
    if (line) line.textContent = `#${q.id} · ${q.source || TYPE_LABEL[q.type] || "当前题目"}`;
    document.body.classList.add("ai-drawer-open");
    setAiDrawerWidth(Number(localStorage.getItem(AI_WIDTH_KEY)) || 400);
    els.aiDrawer?.setAttribute("aria-hidden", "false");
    setAiTab(tab);
    loadAiHistory();
    renderQuestionNote();
    window.setTimeout(() => (state.aiTab === "chat" ? els.aiPrompt : els.noteEditor)?.focus(), 80);
  }

  function openAiForQuestion(q) { openAiDrawer(q, "chat"); }
  function openNoteForQuestion(q) { openAiDrawer(q, "note"); }

  function closeAiDrawer() {
    state.aiOpen = false;
    document.body.classList.remove("ai-drawer-open");
    els.aiDrawer?.setAttribute("aria-hidden", "true");
    $("#ai-compose")?.classList.add("hidden");
  }

  function aiDrawerWidthBounds() {
    const max = Math.max(340, Math.min(620, window.innerWidth - 24));
    return { min: 340, max };
  }

  function setAiDrawerWidth(value) {
    const { min, max } = aiDrawerWidthBounds();
    const width = Math.round(Math.max(min, Math.min(max, Number(value) || 400)));
    document.documentElement.style.setProperty("--ai-drawer-width", `${width}px`);
    localStorage.setItem(AI_WIDTH_KEY, String(width));
    const handle = $("#ai-resize-handle");
    handle?.setAttribute("aria-valuenow", String(width));
    handle?.setAttribute("aria-valuetext", `${width} 像素`);
    return width;
  }

  function bindAiDrawerResize() {
    const handle = $("#ai-resize-handle");
    if (!handle) return;
    let startX = 0; let startWidth = 400;
    handle.addEventListener("pointerdown", (event) => {
      if (window.innerWidth <= 672) return;
      event.preventDefault();
      startX = event.clientX;
      startWidth = Number.parseFloat(document.documentElement.style.getPropertyValue("--ai-drawer-width"))
        || Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ai-drawer-width"))
        || 400;
      handle.setPointerCapture?.(event.pointerId);
      document.body.classList.add("ai-drawer-resizing");
      const move = (moveEvent) => {
        setAiDrawerWidth(startWidth + startX - moveEvent.clientX);
      };
      const end = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", end);
        handle.removeEventListener("pointercancel", end);
        handle.removeEventListener("lostpointercapture", end);
        document.body.classList.remove("ai-drawer-resizing");
      };
      handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", end, { once: true });
      handle.addEventListener("pointercancel", end, { once: true });
      handle.addEventListener("lostpointercapture", end, { once: true });
    });
    handle.addEventListener("keydown", (event) => {
      if (window.innerWidth <= 672) return;
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const current = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ai-drawer-width")) || 400;
      const { min, max } = aiDrawerWidthBounds();
      const next = event.key === "Home" ? min : event.key === "End" ? max : current + (event.key === "ArrowLeft" ? 16 : -16);
      setAiDrawerWidth(next);
    });
    setAiDrawerWidth(Number(localStorage.getItem(AI_WIDTH_KEY)) || 400);
  }

  function renderQuestionNote() {
    const q = currentAiQuestion();
    if (!q || !els.noteEditor) return;
    const entry = state.annotations[String(q.id)] || {};
    els.noteEditor.value = entry.markdown || "";
    const status = $("#question-note-status");
    if (status) status.textContent = entry.updated_at ? `已保存 ${formatDate(new Date(entry.updated_at))}` : "未保存";
    state.noteHistory = Array.isArray(entry.history) ? entry.history : [];
    renderNoteHistory();
  }

  function renderNoteHistory() {
    const root = $("#question-note-history");
    if (!root) return;
    root.innerHTML = state.noteHistory.length ? state.noteHistory.slice().reverse().map((item, i) => `<button type="button" class="note-history-item" data-note-history-index="${state.noteHistory.length - 1 - i}"><span>${escapeHtml(formatDate(new Date(item.updated_at || Date.now())))}</span><small>${escapeHtml(String(item.markdown || "").slice(0, 90) || "空批注")}</small></button>`).join("") : `<p class="muted">还没有历史版本。</p>`;
    root.querySelectorAll("[data-note-history-index]").forEach((button) => button.addEventListener("click", () => {
      const item = state.noteHistory[Number(button.dataset.noteHistoryIndex)];
      if (item && els.noteEditor) { els.noteEditor.value = item.markdown || ""; $("#btn-note-restore")?.removeAttribute("hidden"); root.querySelectorAll(".selected").forEach((el) => el.classList.remove("selected")); button.classList.add("selected"); }
    }));
  }

  let noteSaveTimer = 0;
  let activeAiRunId = "";
  const aiStreamStates = new Set();

  function clearAiForQuestion(q) {
    const nextId = q?.id == null ? null : String(q.id);
    if (state.aiQuestionId === nextId) return;
    try { saveAiDraft(); } catch {}
    if (noteDirty) { clearTimeout(noteSaveTimer); saveQuestionNote(); }
    state.aiQuestionId = nextId;
    const runIds = new Set([...state.aiRuns.keys(), activeAiRunId].filter(Boolean));
    aiStreamStates.forEach((stream) => {
      stream.disposed = true;
      if (stream.timer) window.clearTimeout(stream.timer);
      stream.timer = 0;
      stream.controller?.abort();
    });
    aiStreamStates.clear();
    syncAiServiceBusy();
    state.aiRuns.clear();
    activeAiRunId = "";
    runIds.forEach((runId) => fetch(`./api/ai/runs/${encodeURIComponent(runId)}`, { method: "DELETE" }).catch(() => {}));
    $("#btn-ai-stop")?.setAttribute("hidden", "");
    if (els.aiPrompt) {
      try { els.aiPrompt.value = nextId ? localStorage.getItem(window.DaguanVersions.draftKey(nextId)) || "" : ""; } catch { els.aiPrompt.value = ""; }
    }
    renderAiHistory(null);
    const line = $("#ai-context-line");
    if (line) line.textContent = q ? `#${q.id} · ${q.source || TYPE_LABEL[q.type] || "当前题目"}` : "先选择一道题";
    if (state.aiTab === "note") renderQuestionNote();
  }

  function refreshAiAfterResume() {
    if (document.visibilityState !== "visible") return;
    aiStreamStates.forEach((stream) => stream.flush?.());
    window.requestAnimationFrame(() => {
      if (state.view === "browse" && state.mode === "single" && currentQ()) renderSingle();
      if (state.aiOpen && !aiStreamStates.size) loadAiHistory();
    });
  }

  function saveQuestionNote() {
    noteSaveError = null;
    noteSaveInFlight = persistQuestionNote().catch(error => { noteSaveError = error; const status = $("#question-note-status"); if (status) status.textContent = "保存失败，请重试"; }).finally(() => { noteSaveInFlight = null; });
    return noteSaveInFlight;
  }

  async function persistQuestionNote() {
    if (!previewPrivateAllowed()) return;
    const q = currentAiQuestion();
    if (!q || !els.noteEditor) return;
    const id = String(q.id);
    const markdown = els.noteEditor.value.slice(0, 100_000);
    const previous = state.annotations[id] || { history: [] };
    const history = Array.isArray(previous.history) ? previous.history.slice(-9) : [];
    if (previous.markdown !== markdown) history.push({ markdown: previous.markdown || "", updated_at: previous.updated_at || new Date().toISOString() });
    const entry = { markdown, updated_at: new Date().toISOString(), history };
    state.annotations[id] = entry;
    try { localStorage.setItem(ANNOTATION_KEY, JSON.stringify(state.annotations)); } catch {}
    // 本机已写入 → 先记待同步；服务端确认成功后按内容指纹清除
    if (PendingSync) { try { PendingSync.queueAnnotation(id, markdown, entry.updated_at); } catch {} }
    const status = $("#question-note-status"); if (status) status.textContent = "保存中…";
    if (serverStateAvailable && serverStateHydrated) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(`./api/state/questions/${encodeURIComponent(id)}/annotation`, { method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": String(serverRevision) }, body: JSON.stringify({ markdown, revision: serverRevision }), signal: AbortSignal.timeout(10000) });
        if (response.status === 409 && attempt === 0) {
          const conflict = await response.json();
          if (conflict.current) serverRevision = Number(conflict.current.revision) || serverRevision;
          continue;
        }
        if (!response.ok) throw new Error(`批注保存失败（HTTP ${response.status}）`);
        serverRevision = Number((await response.json()).revision) || serverRevision;
        if (PendingSync) { try { PendingSync.clearAnnotation(id, markdown); } catch {} }
        break;
      }
    }
    if (els.noteEditor?.value === markdown) noteDirty = false;
    if (status) status.textContent = pendingJournal().annotations[id] ? "已保存到本地，联网后自动同步" : "已保存";
    state.noteHistory = history;
    renderNoteHistory();
  }

  function scheduleQuestionNoteSave() { noteDirty = true; clearTimeout(noteSaveTimer); noteSaveTimer = setTimeout(saveQuestionNote, 600); }

  function appendToAnnotation(content) {
    const text = String(content || "").trim();
    if (!text || !els.noteEditor) return;
    openAiDrawer(currentAiQuestion(), "note");
    els.noteEditor.value = `${els.noteEditor.value.trim()}${els.noteEditor.value.trim() ? "\n\n" : ""}> AI 解答\n\n${text}\n`;
    scheduleQuestionNoteSave();
    toast("已追加到题目批注");
  }

  async function sendAiMessage(prompt = els.aiPrompt?.value || "") {
    if (!previewPrivateAllowed() || aiStreamStates.size) return;
    const q = currentAiQuestion();
    const text = String(prompt || "").trim();
    if (!q || !text) return;
    const questionId = String(q.id);
    if (!state.aiProfileId) await loadAiProfiles();
    if (!state.aiProfileId) { toast("请先配置 AI 服务"); openAiSettings(); return; }
    const userItem = renderAiMessage(text, "user");
    const pending = renderAiMessage("", "assistant", true);
    els.aiMessages?.append(userItem, pending);
    els.aiMessages?.scrollTo({ top: els.aiMessages.scrollHeight, behavior: "smooth" });
    if (els.aiPrompt) els.aiPrompt.value = "";
    try { saveAiDraft(); } catch {}
    const controller = new AbortController();
    const stream = { timer: 0, disposed: false, flush: null, answer: "", controller };
    const paintNow = () => {
      stream.timer = 0;
      if (stream.disposed || state.aiQuestionId !== questionId || document.visibilityState !== "visible") return;
      const body = pending.querySelector(".ai-message-body");
      if (body) body.innerHTML = renderMarkdown(stream.answer || "正在思考…");
      els.aiMessages?.scrollTo({ top: els.aiMessages.scrollHeight });
    };
    const schedulePaint = () => {
      if (stream.disposed || stream.timer || document.visibilityState !== "visible") return;
      stream.timer = window.setTimeout(paintNow, 120);
    };
    stream.flush = () => {
      if (stream.timer) window.clearTimeout(stream.timer);
      stream.timer = 0;
      paintNow();
    };
    aiStreamStates.add(stream);
    syncAiServiceBusy();
    const images = (state.aiProfiles.find((item) => item.id === state.aiProfileId)?.capabilities?.vision === "passed") ? await questionImages(q, controller.signal) : [];
    if (stream.disposed || state.aiQuestionId !== questionId) {
      aiStreamStates.delete(stream);
      syncAiServiceBusy();
      return;
    }
    let runId = "";
    try {
      const response = await fetch("./api/ai/chat", { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify({ profileId: state.aiProfileId, question: aiQuestionPayload(q), prompt: text, includePrivate: $("#ai-include-private")?.checked === true, images }) });
      if (!response.ok) throw new Error(`AI 请求失败（HTTP ${response.status}）`);
      if (stream.disposed || state.aiQuestionId !== questionId) return;
      runId = response.headers.get("X-Daguan-Run-Id");
      activeAiRunId = runId || "";
      if (runId) state.aiRuns.set(runId, { questionId: String(q.id), startedAt: Date.now() });
      $("#btn-ai-stop")?.removeAttribute("hidden");
      const reader = response.body?.getReader();
      const decoder = new TextDecoder(); let buffer = "";
      while (reader) {
        const { done, value } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const rows = buffer.split(/\r?\n/); buffer = rows.pop() || "";
        for (const row of rows) if (row.startsWith("data:")) {
          try { const event = JSON.parse(row.slice(5).trim()); if (event.type === "delta") { stream.answer += event.content || ""; schedulePaint(); } if (event.type === "error") throw new Error(event.error || "AI 生成失败"); } catch (error) { if (error?.message && !/Unexpected token|JSON/.test(error.message)) throw error; }
        }
      }
      if (stream.disposed || state.aiQuestionId !== questionId) return;
      pending.replaceWith(renderAiMessage(stream.answer, "assistant"));
      if (runId) state.aiRuns.delete(runId);
      activeAiRunId = "";
      $("#btn-ai-stop")?.setAttribute("hidden", "");
    } catch (error) {
      if (!stream.disposed && state.aiQuestionId === questionId) pending.replaceWith(renderAiMessage(`AI 暂时没有完成回答：${error.message || error}`, "assistant"));
      activeAiRunId = "";
      $("#btn-ai-stop")?.setAttribute("hidden", "");
    } finally {
      stream.disposed = true;
      if (stream.timer) window.clearTimeout(stream.timer);
      stream.timer = 0;
      aiStreamStates.delete(stream);
      if (runId) state.aiRuns.delete(runId);
      syncAiServiceBusy();
    }
  }

  function enterFocusMode() {
    if (state.focusMode) return true;
    if (state.view !== "browse" || !currentQ()) {
      toast("请先选择章节并打开一道题，再进入沉浸模式");
      return false;
    }
    state.focusSnapshot = { view: state.view, mode: state.mode, index: state.index, scrollY: window.scrollY };
    state.focusMode = true;
    document.body.classList.add("focus-mode");
    applyMode("single");
    window.scrollTo(0, 0);
    return true;
  }

  function exitFocusMode() {
    if (!state.focusMode) return;
    const snapshot = state.focusSnapshot || { view: "browse", mode: "single", index: state.index, scrollY: 0 };
    state.focusMode = false; state.focusSnapshot = null;
    document.body.classList.remove("focus-mode");
    applyMode(snapshot.mode === "single" ? "list" : snapshot.mode);
    setView(snapshot.view);
    state.index = Math.max(0, Math.min(snapshot.index, state.queue.length - 1));
    if (state.view === "browse" && state.mode === "single") renderSingle();
    requestAnimationFrame(() => window.scrollTo(0, snapshot.scrollY || 0));
  }

  function renderAiProfilesSettings() {
    window.DaguanAISettings?.mount($("#ai-services-settings"), {
      selectedId: () => state.aiProfileId, busy: () => aiStreamStates.size > 0,
      allowed: () => previewPrivateAllowed(),
      select: id => { if (aiStreamStates.size) return; state.aiProfileId = id; saveAiPrefs({ ...aiPrefs(), profileId: id }); if (els.aiProfileSelect) els.aiProfileSelect.value = id; updateAiStreaming(); loadAiHistory(); },
      changed: profiles => {
        state.aiProfiles = profiles;
        if (!profiles.some(p => p.id === state.aiProfileId)) state.aiProfileId = profiles[0]?.id || "";
        if (els.aiProfileSelect) { els.aiProfileSelect.innerHTML = profiles.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} · ${escapeHtml(p.model || "未选模型")}</option>`).join(""); els.aiProfileSelect.value = state.aiProfileId; }
        updateAiStreaming();
      },
    });
  }

  function updateAiStreaming() {
    const input = $("#ai-streaming-legacy");
    if (input) input.checked = state.aiProfiles.find(p => p.id === state.aiProfileId)?.streaming !== false;
  }

  function syncAiServiceBusy() {
    document.querySelectorAll('[data-ai-service-control], #btn-ai-send').forEach(el => { el.disabled = aiStreamStates.size > 0; });
    $("#ai-services-settings")?.aiSettings?.syncBusy();
  }

  let nativeZoomSource = null;
  function prepareNativeImageZoom(container) {
    container.querySelectorAll(".native-solution img").forEach(image => {
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-haspopup", "dialog");
      image.setAttribute("aria-label", `${image.alt || "答案与解析图片"}，放大原图`);
      image.title = "点击或按 Enter / 空格查看原图";
    });
  }

  function openNativeImageZoom(source) {
    let dialog = document.getElementById("question-image-zoom");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "question-image-zoom";
      dialog.className = "question-image-zoom";
      dialog.setAttribute("aria-labelledby", "legacy-image-zoom-title");
      const header = document.createElement("div");
      header.className = "image-zoom-header";
      const title = document.createElement("strong");
      title.id = "legacy-image-zoom-title";
      title.textContent = "答案与解析原图";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "btn";
      close.textContent = "关闭";
      close.addEventListener("click", () => dialog.close());
      header.append(title, close);
      const stage = document.createElement("div");
      stage.className = "image-zoom-stage";
      stage.appendChild(document.createElement("img"));
      dialog.append(header, stage);
      // Keep study shortcuts (navigation, grading, answer toggles) outside the modal.
      // Do not preventDefault: Chromium still handles Escape and button activation.
      dialog.addEventListener("keydown", event => event.stopPropagation());
      dialog.addEventListener("close", () => {
        if (nativeZoomSource?.isConnected) nativeZoomSource.focus({ preventScroll: true });
        nativeZoomSource = null;
      });
      document.body.appendChild(dialog);
    }
    nativeZoomSource = source;
    const image = dialog.querySelector("img");
    image.alt = source.alt || "答案与解析原图";
    image.src = source.currentSrc || source.src;
    if (!dialog.open) dialog.showModal();
  }

  function bindUI() {
    document.addEventListener("click", event => {
      const image = event.target.closest?.(".native-solution img");
      if (!image) return;
      event.preventDefault();
      openNativeImageZoom(image);
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const image = event.target.closest?.(".native-solution img");
      if (!image) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openNativeImageZoom(image);
    });
    $("#btn-switch-new")?.addEventListener("click", () => setUiVersion("new"));
    $("#preview-access-form")?.addEventListener("submit", unlockPreview);
    $("#btn-preview-lock")?.addEventListener("click", lockPreview);
    $("#btn-preview-open")?.addEventListener("click", openPreviewAccess);
    $("#btn-open-sidebar").addEventListener("click", () => els.sidebar.classList.add("open"));
    $("#btn-close-sidebar").addEventListener("click", () => els.sidebar.classList.remove("open"));
    $("#btn-collapse-sidebar")?.addEventListener("click", () => {
      const app = $("#app");
      const collapsed = app?.dataset.sidebar === "collapsed";
      if (app) app.dataset.sidebar = collapsed ? "expanded" : "collapsed";
      const button = $("#btn-collapse-sidebar");
      button?.setAttribute("aria-label", collapsed ? "收起侧栏" : "展开侧栏");
      button?.setAttribute("aria-expanded", String(collapsed));
    });
    $("#btn-theme-toggle")?.addEventListener("click", () => {
      setUiTheme(uiPrefs.theme === "official-dark" ? "official-light" : "official-dark");
    });
    $("#btn-appearance")?.addEventListener("click", (event) => openSheet("dlg-appearance", event.currentTarget));
    $("#nav-settings")?.addEventListener("click", (event) => openSheet("dlg-appearance", event.currentTarget));
    document.querySelectorAll("[data-theme-choice]").forEach((button) => {
      button.addEventListener("click", () => setUiTheme(button.dataset.themeChoice));
    });
    $("#ui-bg-color")?.addEventListener("input", (event) => {
      uiPrefs.backgroundColor = event.target.value;
      uiPrefs.theme = "custom";
      saveUiPrefs();
      applyUiPreferences();
      setThemeFeedback("自定义背景颜色已应用。", false);
    });
    $("#ui-ai-user-color")?.addEventListener("input", (event) => {
      uiPrefs.aiUserColor = event.target.value;
      saveUiPrefs();
      applyUiPreferences();
      setThemeFeedback("用户消息主题色已应用。", false);
    });
    $("#ui-ai-compose-position")?.addEventListener("change", (event) => {
      uiPrefs.aiComposePosition = ["drawer", "left", "right"].includes(event.target.value) ? event.target.value : DEFAULT_UI_PREFS.aiComposePosition;
      saveUiPrefs();
      applyUiPreferences();
      setThemeFeedback("AI 输入框位置已应用。", false);
    });
    $("#ui-bg-image")?.addEventListener("change", async (event) => {
      await setUiBackground(event.target.files?.[0]);
      event.target.value = "";
    });
    $("#ui-bg-position")?.addEventListener("change", (event) => {
      uiPrefs.backgroundPosition = event.target.value;
      uiPrefs.theme = "custom";
      saveUiPrefs();
      applyUiPreferences();
    });
    $("#ui-bg-overlay")?.addEventListener("input", (event) => {
      uiPrefs.overlayOpacity = Number(event.target.value);
      uiPrefs.theme = "custom";
      saveUiPrefs();
      applyUiPreferences();
    });
    $("#btn-appearance-reset")?.addEventListener("click", () => resetUiPreferences("official-light"));
    $("#btn-appearance-eye")?.addEventListener("click", () => resetUiPreferences("eye-care"));
    window.addEventListener("pagehide", flushPersist);
    window.addEventListener("online", () => {
      if (pendingHasAny()) void hydrateServerState();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushPersist();
      else {
        refreshAiAfterResume();
        void refreshStateFromServerEvent();
      }
    });
    $("#btn-browse-back")?.addEventListener("click", goHome);
    $("#chapter-trigger")?.addEventListener("click", (event) => {
      event.stopPropagation();
      if (state.chapterMenuOpen) closeChapterMenu();
      else openChapterMenu();
    });
    $("#chapter-menu-close")?.addEventListener("click", () => closeChapterMenu());
    $("#chapter-menu-back")?.addEventListener("click", () => {
      if (state.chapterPathIds.length) setChapterPathLength(state.chapterPathIds.length - 1);
    });
    $("#chapter-empty-open")?.addEventListener("click", () => openChapterMenu(state.chapterMenuRootId || state.chapterPathIds[state.chapterPathIds.length - 1] || null));
    $("#chapter-menu")?.addEventListener("click", (event) => event.stopPropagation());
    $("#chapter-menu")?.addEventListener("keydown", handleChapterMenuKeydown);
    document.querySelectorAll("[data-chapter-scope]").forEach((button) => {
      button.addEventListener("click", async () => {
        const previous = state.scope;
        state.scope = button.dataset.chapterScope || "all";
        state.filterCore = state.scope === "core";
        state.filterTodo = false;
        if (els.filterCore) els.filterCore.checked = state.filterCore;
        if (els.filterTodo) els.filterTodo.checked = false;
        document.querySelectorAll(".scope-btn").forEach((item) => item.classList.toggle("active", item.dataset.scope === state.scope));
        syncChapterScopeUI();
        if (state.currentCatId != null) {
          const currentId = currentQ()?.id;
          const ok = await openCategory(state.currentCatId, currentId, { silent: true });
          if (!ok) {
            state.scope = previous;
            state.filterCore = previous === "core";
            if (els.filterCore) els.filterCore.checked = state.filterCore;
            document.querySelectorAll(".scope-btn").forEach((item) => item.classList.toggle("active", item.dataset.scope === state.scope));
            syncChapterScopeUI();
            toast("本节暂无该范围题目，已保持原范围");
            return;
          }
        }
        renderChapterMenu();
      });
    });
    $("#btn-prev-section")?.addEventListener("click", () => goToAdjacentChapter(-1));
    $("#btn-next-section")?.addEventListener("click", () => goToAdjacentChapter(1));
    $("#btn-more")?.addEventListener("click", (event) => {
      event.stopPropagation();
      const opening = els.topbarMore?.classList.contains("hidden");
      if (opening) {
        els.topbarMore?.classList.remove("hidden");
        els.moreTrigger?.setAttribute("aria-expanded", "true");
      } else closeMoreMenu();
    });
    document.addEventListener("pointerdown", (event) => {
      if (state.chapterMenuOpen && !els.chapterPicker?.contains(event.target)) closeChapterMenu({ restoreFocus: false });
      if (!els.topbarMore?.classList.contains("hidden") && !event.target.closest?.(".topbar-more-wrap")) closeMoreMenu();
    });
    $("#btn-home").addEventListener("click", goHome);
    $("#btn-brand").addEventListener("click", (e) => {
      e.preventDefault();
      goHome();
    });
    $("#nav-home").addEventListener("click", goHome);
    $("#nav-favorites")?.addEventListener("click", () => openFeaturePage("favorites"));
    $("#nav-todo").addEventListener("click", () => openFeaturePage("mastery"));
    $("#nav-knowledge")?.addEventListener("click", () => toast("知识图谱建设中，敬请期待"));
    $("#nav-forgot").addEventListener("click", () => openFeaturePage("retest"));
    $("#nav-paper")?.addEventListener("click", () => openFeaturePage("paper"));
    $("#nav-notes")?.addEventListener("click", () => openFeaturePage("notes"));
    $("#workspace-learning")?.addEventListener("click", goHome);
    $("#workspace-tools")?.addEventListener("click", () => openFeaturePage("tools"));
    $("#btn-learning-records")?.addEventListener("click", () => openFeaturePage("learning-records"));
    $("#btn-start").addEventListener("click", async () => {
      if (await resumeSavedLearningPosition()) return;
      let target = state.heroRecommendCatId ? findCat(state.heroRecommendCatId) : null;
      let leaf = target ? target[target.length - 1] : null;
      if (!leaf || !isCategoryLeaf(leaf)) leaf = flattenCategoryLeaves()[0]?.node || null;
      if (leaf) openCategory(leaf.id);
      else {
        const first = state.categories[0];
        if (first) openCategory(first.id);
      }
    });
    $("#btn-prev").addEventListener("click", () => go(-1));
    $("#btn-next").addEventListener("click", () => go(1));
    $("#btn-exit-focus")?.addEventListener("click", exitFocusMode);
    $("#btn-single-ai")?.addEventListener("click", () => openAiForQuestion(currentQ()));
    $("#btn-single-note")?.addEventListener("click", () => openNoteForQuestion(currentQ()));
    $("#single-error-toggle")?.addEventListener("click", () => { const q = currentQ(); if (q) setErrorProne(q.id, !progressOf(q.id).error_prone); });
    $("#btn-toggle-answer").addEventListener("click", () => {
      state.showAnswer = !state.showAnswer;
      const q = currentQ();
      if (q && state.showAnswer) {
        if (previewPrivateAllowed(false)) window.DaguanStudyActivity?.reveal(q.id);
        const ok = gradeChoice(q, state.selected);
        if (ok != null) markAnswered(q.id, ok);
        else markSeen(q.id);
      }
      renderSingle();
    });
    $("#btn-shuffle").addEventListener("click", shuffleQueue);
    $("#btn-expand-all").addEventListener("click", expandAllAnswers);
    $("#btn-load-more").addEventListener("click", () => appendFeedPage());

    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => setMode(btn.dataset.mode));
    });

    document.querySelectorAll(".scope-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.scope = btn.dataset.scope;
        document.querySelectorAll(".scope-btn").forEach((b) => {
          b.classList.toggle("active", b.dataset.scope === state.scope);
        });
        // sync checkbox
        els.filterCore.checked = state.scope === "core";
        state.filterCore = state.scope === "core";
        syncChapterScopeUI();
        if (state.currentCatId != null) await openCategory(state.currentCatId, currentQ()?.id);
        else if (state.specialQueue) await openSpecial(state.specialQueue);
      });
    });

    $("#btn-reset-progress").addEventListener("click", () => {
      if (!previewPrivateAllowed()) return;
      if (!confirm("确定清除本机全部做题进度？")) return;
      state.progress = {};
      state.annotations = {};
      saveProgress();
      flushPersist();
      renderHome();
      if (state.view === "browse") {
        if (state.mode === "list") renderFeed(true);
        else renderSingle();
      }
      toast("已清除本地进度");
    });

    document.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", () => closeSheet(el.dataset.close));
    });

    document.querySelectorAll("dialog.sheet").forEach((dialog) => {
      dialog.addEventListener("close", () => {
        if (lastDialogTrigger && typeof lastDialogTrigger.focus === "function") {
          lastDialogTrigger.focus({ preventScroll: true });
          lastDialogTrigger = null;
        }
      });
      dialog.addEventListener("click", (e) => {
        const rect = dialog.getBoundingClientRect();
        const isInDialog =
          rect.top <= e.clientY &&
          e.clientY <= rect.top + rect.height &&
          rect.left <= e.clientX &&
          e.clientX <= rect.left + rect.width;
        if (!isInDialog && typeof dialog.close === "function") {
          dialog.close();
        }
      });
    });

    const openOnlineSyncPanel = async (actionId = "", trigger = document.activeElement) => {
      if (!previewPrivateAllowed()) return;
      openFeaturePage("sync-guide");
      try {
        const status = await syncRequest("status");
        if (!status.authenticated) { setLegacyGuideStep("sync", 1); return; }
        setLegacyGuideStep("sync", 2);
        refreshSyncStats();
        if (actionId) window.setTimeout(() => $("#" + actionId)?.click(), 0);
      } catch (error) {
        $("#legacy-sync-step-note").textContent = `连接检查失败：${error.message || String(error)}。本地记录仍可使用。`;
      }
    };

    $("#btn-top-online-sync")?.addEventListener("click", (event) => openOnlineSyncPanel("", event.currentTarget));
    $("#btn-topbar-online-sync")?.addEventListener("click", (event) => openOnlineSyncPanel("", event.currentTarget));
    $("#nav-sync")?.addEventListener("click", (event) => openOnlineSyncPanel("", event.currentTarget));

    const btnTutorial = $("#btn-tutorial");
    if (btnTutorial) btnTutorial.addEventListener("click", () => openFeaturePage("usage-guide"));

    const btnHeroTutorial = $("#btn-hero-tutorial");
    if (btnHeroTutorial) btnHeroTutorial.addEventListener("click", () => openFeaturePage("usage-guide"));

    const btnWelcomeLater = $("#btn-welcome-later");
    if (btnWelcomeLater) {
      btnWelcomeLater.addEventListener("click", () => {
        localStorage.setItem(TUTORIAL_SEEN_KEY, "1");
        closeSheet("dlg-welcome");
      });
    }

    const btnWelcomeTutorial = $("#btn-welcome-tutorial");
    if (btnWelcomeTutorial) {
      btnWelcomeTutorial.addEventListener("click", () => {
        localStorage.setItem(TUTORIAL_SEEN_KEY, "1");
        closeSheet("dlg-welcome");
        openFeaturePage("usage-guide");
      });
    }

    const btnTutorialSync = $("#btn-tutorial-sync");
    if (btnTutorialSync) {
      btnTutorialSync.addEventListener("click", () => {
        closeSheet("dlg-tutorial");
        openOnlineSyncPanel();
      });
    }
    const btnTutorialSyncCard = $("#btn-tutorial-sync-card");
    if (btnTutorialSyncCard) {
      btnTutorialSyncCard.addEventListener("click", () => {
        closeSheet("dlg-tutorial");
        openFeaturePage("sync-guide");
      });
    }
    $("#btn-tutorial-sync-guide")?.addEventListener("click", () => {
      closeSheet("dlg-tutorial");
      openFeaturePage("sync-guide");
    });
    $("#btn-home-sync-guide")?.addEventListener("click", () => openFeaturePage("sync-guide"));
    $("#btn-online-sync-guide")?.addEventListener("click", () => {
      setLegacyGuideStep("sync", 1);
    });
    $("#btn-sync-guide-setup")?.addEventListener("click", () => {
      closeSheet("dlg-sync-guide");
      openFeaturePage("sync-guide");
    });
    $("#btn-sync-guide-center")?.addEventListener("click", () => {
      closeSheet("dlg-sync-guide");
      openOnlineSyncPanel();
    });

    document.querySelectorAll("[data-setup-next]").forEach((btn) => {
      btn.addEventListener("click", () => showSetupStep(btn.dataset.setupNext));
    });
    document.querySelectorAll("[data-setup-prev]").forEach((btn) => {
      btn.addEventListener("click", () => showSetupStep(btn.dataset.setupPrev));
    });
    const btnSetupHealth = $("#btn-setup-health");
    if (btnSetupHealth) btnSetupHealth.addEventListener("click", checkLocalHealth);
    const btnSetupLogin = $("#btn-setup-login");
    if (btnSetupLogin) btnSetupLogin.addEventListener("click", setupLogin);
    $("#btn-setup-qr-refresh")?.addEventListener("click", () => void startSetupWizardQr());
    const btnSetupTest = $("#btn-setup-test-connection");
    if (btnSetupTest) btnSetupTest.addEventListener("click", testSetupConnection);
    const btnSetupMigrate = $("#btn-setup-migrate");
    if (btnSetupMigrate) btnSetupMigrate.addEventListener("click", migrateSetupState);
    const btnReopenSetupWizard = $("#btn-reopen-setup-wizard");
    if (btnReopenSetupWizard) {
      btnReopenSetupWizard.addEventListener("click", () => {
        setLegacyGuideStep("sync", 1);
      });
    }
    const btnHomeSync = $("#btn-home-sync");
    if (btnHomeSync) btnHomeSync.addEventListener("click", (event) => openOnlineSyncPanel("btn-sync-pull", event.currentTarget));
    $("#btn-export").addEventListener("click", () => {
      refreshExportCounts();
      openSheet("dlg-export");
    });
    $("#btn-export-go").addEventListener("click", () => runExportPreview());
    $("#btn-print-back").addEventListener("click", closePrintPreview);
    $("#btn-copy-md").addEventListener("click", () => copyQuestionMarkdown(currentQ()));
    $("#btn-adv-filter")?.addEventListener("click", () => openFilterDialog());
    $("#btn-adv-filter-top")?.addEventListener("click", () => openFilterDialog());
    $("#btn-filter-apply")?.addEventListener("click", applyFilterDialog);
    $("#btn-filter-clear")?.addEventListener("click", clearFilterDialog);
    $("#btn-print-go").addEventListener("click", () => window.print());
    $("#export-answers").addEventListener("change", () => {
      const on = $("#export-answers").checked;
      $("#export-expl").disabled = !on;
      if (!on) $("#export-expl").checked = false;
    });

    $("#btn-sync").addEventListener("click", () => {
      if (!previewPrivateAllowed()) return;
      refreshSyncStats();
      openSheet("dlg-sync");
    });
    $("#btn-online-sync").addEventListener("click", () => {
      if (!previewPrivateAllowed()) return;
      openOnlineSyncPanel();
    });
    $("#btn-sync-status").addEventListener("click", async () => {
      try {
        const result = await syncRequest("status");
        $("#sync-connection-status").textContent = result.authenticated
          ? "大观园已连接，中控台可以直接同步。"
          : result.configured
            ? "Token 已失效，请重新登录。"
            : "尚未配置大观园登录。";
        setHomeSyncCard(
          result.authenticated ? "ready" : "warning",
          result.authenticated ? "大观园已连接" : "需要重新配置",
          result.authenticated ? "可以从这里读取或上传。" : "点击“同步进度”开始首次配置。"
        );
        showSyncResult(JSON.stringify(result, null, 2));
      } catch (error) {
        $("#sync-connection-status").textContent = "连接失败";
        setHomeSyncCard("warning", "同步连接失败", String(error.message || error));
        showSyncResult(String(error.message || error), true);
      }
    });
    $("#btn-sync-pull").addEventListener("click", async () => {
      try {
        await runReconcilePreview();
        toast("检查完成，请确认同步内容");
      } catch (error) {
        setHomeSyncCard("warning", "同步检查失败", "请检查本地中控台和官网登录状态后重试。");
      }
    });
    $("#sync-conflict-winner")?.addEventListener("change", async () => {
      if (!reconcilePreview) return;
      try {
        await runReconcilePreview();
        toast("同步策略已更新，请重新确认");
      } catch {}
    });
    $("#btn-sync-push").addEventListener("click", async () => {
      const applyButton = $("#btn-sync-push");
      try {
        if (!reconcilePreview?.previewId) {
          toast("请先检查同步内容");
          return;
        }
        const s = reconcilePreview.summary || {};
        const remoteQuestions = Number(s.remoteQuestionCount ?? new Set((reconcilePreview.localChanges || []).map((item) => String(item.questionId))).size);
        const localQuestions = Number(s.localQuestionCount ?? new Set((reconcilePreview.remoteOperations || []).map((item) => String(item.questionId))).size);
        const writesOfficial = localQuestions > 0;
        if (writesOfficial && !window.confirm(`本地有 ${localQuestions} 道题将上传到官网，同时官网会更新本地 ${remoteQuestions} 道题。确认继续吗？`)) return;
        applyButton.disabled = true;
        $("#btn-sync-pull").disabled = true;
        $("#sync-flow-card").dataset.state = "syncing";
        $("#sync-flow-step").textContent = "第 2 步 · 正在同步";
        $("#sync-summary").textContent = "正在同步进度…";
        $("#sync-summary-note").textContent = "正在先保存本地，再更新官网并重新检查结果，请不要重复点击。";
        showSyncResult("正在先保存本地，再同步官网并重新校验…");
        const result = await syncRequest("reconcileApply", { previewId: reconcilePreview.previewId, winner: reconcilePreview.winner || "latest" });
        reconcilePreview = null;
        if (result.state) {
          state.progress = result.state.progress || state.progress;
          state.favorites = new Set((result.state.favorites || []).map(String));
          state.picked = new Set((result.state.picked || []).map(String));
          state.remote_activity = result.state.remote_activity || state.remote_activity;
          serverRevision = Number(result.state.revision) || serverRevision;
          renderHome();
          refreshFavoriteUI();
        }
        const partial = result.failed || result.unknownIds?.length || !result.verified;
        applyButton.hidden = true;
        const card = $("#sync-flow-card");
        if (card) card.dataset.state = partial ? "partial" : "success";
        $("#sync-flow-step").textContent = partial ? "同步未完成" : "同步完成";
        $("#sync-summary").textContent = partial ? `同步未完成：官网成功 ${result.succeeded || 0} 项，${result.failed || 0} 项失败。` : "两边进度已同步。";
        $("#sync-summary-note").textContent = partial ? "失败项已保留，点击“重新检查同步内容”可以继续。" : `本地更新 ${result.appliedLocal || 0} 项，官网更新 ${result.succeeded || 0} 项。`;
        showSyncResult(`${partial ? "同步未完成" : "同步完成"}\n本地更新：${result.appliedLocal || 0} 项\n官网更新：${result.succeeded || 0} 项\n失败：${result.failed || 0}\n未知题号：${result.unknownIds?.length || 0}\n${result.verified ? "官网校验成功" : "官网校验失败，请重新检查"}`);
        setHomeSyncCard(partial ? "warning" : "ready", partial ? "同步未完成" : "同步完成", partial ? "有失败项，点击同步进度重新检查并继续。" : `本地 ${result.appliedLocal || 0} 项，官网 ${result.succeeded || 0} 项。`);
        toast(partial ? "同步未完成，请重新检查并继续" : "两边进度已同步");
        if (!partial && $("#legacy-sync-inline") && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const target = $("#sync-flow-card");
          target.classList.add("guide-celebrate");
          setTimeout(() => target.classList.remove("guide-celebrate"), 1900);
        }
      } catch (error) {
        if (error.status === 409 || ["STATE_CONFLICT", "PREVIEW_STRATEGY_CHANGED"].includes(error.code) || /过期|发生变化|策略已改变/.test(error.message || "")) {
          reconcilePreview = null;
          try {
            await runReconcilePreview();
            $("#sync-flow-step").textContent = "第 2 步 · 请再次确认";
            $("#sync-summary-note").textContent = "进度刚刚发生变化，已重新检查；确认前不会写入任何数据。";
            toast("进度有新变化，请再次确认");
            return;
          } catch {}
        }
        setHomeSyncCard("warning", "同步失败", "请重新检查同步内容后重试。");
        $("#sync-flow-card").dataset.state = "error";
        $("#sync-summary").textContent = "同步失败";
        $("#sync-summary-note").textContent = error.message || String(error);
        showSyncResult(String(error.message || error), true);
      } finally {
        applyButton.disabled = false;
        $("#btn-sync-pull").disabled = false;
      }
    });
    $("#btn-sync-export-local").addEventListener("click", () => {
      if (!previewPrivateAllowed()) return;
      window.location.href = `${LOCAL_API_PREFIX}/integrations/cxyonly/export?source=local`;
    });
    $("#btn-sync-export-remote").addEventListener("click", () => {
      if (!previewPrivateAllowed()) return;
      window.location.href = `${LOCAL_API_PREFIX}/integrations/cxyonly/export?source=remote`;
    });
    $("#btn-sync-export-android").addEventListener("click", () => {
      if (!previewPrivateAllowed()) return;
      window.location.href = `${LOCAL_API_PREFIX}/integrations/cxyonly/export?source=android`;
    });
    $("#btn-update-refresh")?.addEventListener("click", async () => {
      try { const response = await fetch("./api/runtime", { cache: "no-store" }); const runtime = await response.json(); if (runtime.appVersion) localStorage.setItem(RUNTIME_SEEN_KEY, runtime.appVersion); } catch {}
      saveLearningPosition();
      window.location.reload();
    });
    $("#btn-download-progress").addEventListener("click", async () => {
      if (!previewPrivateAllowed()) return;
      try { downloadText(backupFilename(), await backupText(), "application/json"); toast("已开始下载备份"); }
      catch { toast("做题历史暂时无法读取，备份未开始"); }
    });
    $("#btn-copy-backup").addEventListener("click", async () => {
      if (!previewPrivateAllowed()) return;
      const ok = await backupText().then(copyText).catch(() => false);
      toast(ok ? "已复制备份 JSON" : "复制失败，请改用下载");
    });
    $("#btn-share-progress").addEventListener("click", async () => {
      if (!previewPrivateAllowed()) return;
      const name = backupFilename();
      const text = await backupText().catch(() => null);
      if (!text) { toast("做题历史暂时无法读取，分享未开始"); return; }
      try {
        const file = new File([text], name, { type: "application/json" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: "大观园进度" });
          return;
        }
        if (navigator.share) {
          await navigator.share({ title: "大观园进度", text });
          return;
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
      downloadText(name, text, "application/json");
      toast("已改为下载备份");
    });
    document.querySelectorAll("[data-progress-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.progressTab;
        document.querySelectorAll("[data-progress-tab]").forEach((b) => {
          b.classList.toggle("active", b.dataset.progressTab === tab);
        });
        $("#sync-panel-local").hidden = tab !== "local";
        $("#sync-panel-official").hidden = tab !== "official";
      });
    });
    document.querySelectorAll("[data-sync-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.syncTab;
        document.querySelectorAll("[data-sync-tab]").forEach((b) => {
          b.classList.toggle("active", b.dataset.syncTab === tab);
        });
        $("#sync-panel-push").hidden = tab !== "push";
        $("#sync-panel-pull").hidden = tab !== "pull";
      });
    });
    $("#btn-import-clipboard").addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        await importProgressText(text);
      } catch {
        toast("读不到剪贴板，请把 JSON 贴进文本框再点写入");
      }
    });
    $("#btn-import-file").addEventListener("click", () => $("#import-file").click());
    $("#import-file").addEventListener("change", async () => {
      const file = $("#import-file").files && $("#import-file").files[0];
      if (!file) return;
      try {
        const text = await file.text();
        $("#import-text").value = text;
        await importProgressText(text);
      } catch (err) {
        toast("读取文件失败");
      }
      $("#import-file").value = "";
    });
    $("#btn-import-apply").addEventListener("click", () => importProgressText($("#import-text").value));
    $("#btn-toggle-favorite").addEventListener("click", () => {
      const q = currentQ();
      if (!q) return;
      setFavorite(q.id, !isFavorite(q.id));
    });
    $("#btn-ai-close")?.addEventListener("click", closeAiDrawer);
    bindAiDrawerResize();
    document.querySelectorAll("[data-ai-tab]").forEach((button) => button.addEventListener("click", () => setAiTab(button.dataset.aiTab)));
    window.DaguanAISettings?.bindStreaming($("#ai-streaming-legacy"), {
      profile: () => state.aiProfiles.find(p => p.id === state.aiProfileId), busy: () => aiStreamStates.size > 0,
      allowed: () => previewPrivateAllowed(), error: message => toast(message),
      changed: profile => { Object.assign(state.aiProfiles.find(p => p.id === profile.id) || {}, profile); },
    });
    $("#ai-profile-select")?.addEventListener("change", (event) => { if (aiStreamStates.size) return; state.aiProfileId = event.target.value; saveAiPrefs({ ...aiPrefs(), profileId: state.aiProfileId }); updateAiStreaming(); loadAiHistory(); });
    document.querySelectorAll("[data-ai-prompt]").forEach((button) => button.addEventListener("click", () => sendAiMessage(button.dataset.aiPrompt)));
    $("#ai-compose")?.addEventListener("submit", (event) => { event.preventDefault(); sendAiMessage(); });
    $("#ai-prompt")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      sendAiMessage();
    });
    $("#btn-ai-stop")?.addEventListener("click", async () => { if (!activeAiRunId) return; await fetch(`./api/ai/runs/${encodeURIComponent(activeAiRunId)}`, { method: "DELETE" }).catch(() => {}); });
    $("#question-note-editor")?.addEventListener("input", scheduleQuestionNoteSave);
    $("#btn-note-history")?.addEventListener("click", () => $("#question-note-history")?.classList.toggle("hidden"));
    $("#btn-note-restore")?.addEventListener("click", () => {
      const selected = $("#question-note-history .selected");
      const item = selected ? state.noteHistory[Number(selected.dataset.noteHistoryIndex)] : null;
      if (item && els.noteEditor) { els.noteEditor.value = item.markdown || ""; scheduleQuestionNoteSave(); toast("已恢复历史批注"); }
    });
    $("#btn-ai-settings")?.addEventListener("click", openAiSettings);
    $("#btn-shortcuts-reset")?.addEventListener("click", () => {
      Object.assign(shortcuts, SHORTCUT_DEFAULTS);
      localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(shortcuts));
      renderShortcutSettings();
      renderShortcutHints();
      $("#shortcut-feedback")?.replaceChildren(document.createTextNode("已恢复默认快捷键。"));
    });
    renderShortcutSettings();
    renderShortcutHints();
    document.addEventListener("keydown", (e) => {
      if (shortcutEventKey(e) !== "Escape") return;
      if (state.chapterMenuOpen) {
        e.preventDefault();
        closeChapterMenu();
        return;
      }
      if (!els.topbarMore?.classList.contains("hidden")) {
        e.preventDefault();
        closeMoreMenu({ restoreFocus: true });
        return;
      }
      if (document.body.classList.contains("print-preview")) {
        e.preventDefault();
        closePrintPreview();
      }
    });

    els.filterCore.addEventListener("change", async () => {
      state.filterCore = els.filterCore.checked;
      if (!els.filterCore.checked && state.scope === "core") state.scope = "all";
      if (els.filterCore.checked) {
        state.scope = "core";
        document.querySelectorAll(".scope-btn").forEach((b) => {
          b.classList.toggle("active", b.dataset.scope === "core");
        });
      }
      syncChapterScopeUI();
      if (state.currentCatId != null) await openCategory(state.currentCatId, currentQ()?.id);
      else if (state.specialQueue) await openSpecial(state.specialQueue);
    });
    els.filterTodo.addEventListener("change", async () => {
      state.filterTodo = els.filterTodo.checked;
      syncChapterScopeUI();
      if (state.currentCatId != null) await openCategory(state.currentCatId, currentQ()?.id);
      else if (state.specialQueue) await openSpecial(state.specialQueue);
    });

    document.querySelectorAll("#single-mastery .chip[data-mastery]").forEach((el) => {
      el.addEventListener("click", () => {
        const q = currentQ();
        if (!q) return;
        setMastery(q.id, el.dataset.mastery);
      });
    });
    $("#legacy-block-toggle")?.addEventListener("click", event => {
      const q = currentQ();
      if (q) toggleBlocked(q.id);
      event.currentTarget.parentElement.open = false;
    });
    $("#legacy-blocked-settings")?.addEventListener("toggle", renderBlockedSettings);

    let searchTimer = null;
    els.search.addEventListener("focus", () => prefetchUrl(`${DATA}/search_index.json`), { once: true });
    els.search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch(els.search.value), 200);
    });

    document.addEventListener("keydown", (e) => {
      if (document.body.classList.contains("print-preview")) return;
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
      const key = shortcutEventKey(e);
      if (shortcutMatches(key, shortcuts.focus)) { e.preventDefault(); if (state.focusMode) exitFocusMode(); else enterFocusMode(); return; }
      if (state.focusMode) {
        if (shortcutMatches(key, shortcuts.escape)) { e.preventDefault(); if (state.aiOpen) closeAiDrawer(); else exitFocusMode(); return; }
        if (shortcutMatches(key, shortcuts.up)) { e.preventDefault(); go(-1); return; }
        if (shortcutMatches(key, shortcuts.down)) { e.preventDefault(); go(1); return; }
        if (shortcutMatches(key, shortcuts.answer)) { e.preventDefault(); $("#btn-toggle-answer")?.click(); return; }
        const level = MASTERY_CHOICES.find((_, index) => shortcutMatches(key, shortcuts[`mastery${index + 1}`]));
        if (level) { e.preventDefault(); $(`#single-mastery [data-mastery='${level}']`)?.click(); return; }
        if (shortcutMatches(key, shortcuts.error)) { e.preventDefault(); $("#single-error-toggle")?.click(); return; }
        if (shortcutMatches(key, shortcuts.favorite)) { e.preventDefault(); $("#btn-toggle-favorite")?.click(); return; }
        if (shortcutMatches(key, shortcuts.ai)) { e.preventDefault(); openAiForQuestion(currentQ()); return; }
        if (shortcutMatches(key, shortcuts.note)) { e.preventDefault(); openNoteForQuestion(currentQ()); return; }
        if (shortcutMatches(key, shortcuts.copy)) { e.preventDefault(); if (currentQ()) copyQuestionMarkdown(currentQ()); return; }
        if (shortcutMatches(key, shortcuts.help)) { e.preventDefault(); toast("↑/↓ 切题 · 空格 答案 · 1/2/3/4 掌握 · E 易错 · F 收藏 · A AI · N 批注 · C 复制 · Esc 关闭/退出"); return; }
        return;
      }
      if (state.view !== "browse" || state.mode !== "single") return;
      if (key === "ArrowLeft") {
        e.preventDefault();
        go(-1);
      } else if (key === "ArrowRight") {
        e.preventDefault();
        go(1);
      } else if (shortcutMatches(key, "a")) {
        e.preventDefault();
        $("#btn-toggle-answer").click();
      } else if (["1", "2", "3", "4"].includes(key)) {
        const i = Number(key) - 1;
        const btn = els.qOptions.children[i];
        if (btn) btn.click();
      }
    });

    loadAiProfiles();
  }

  function getLandingEntry(search = location.search) {
    const params = new URLSearchParams(search);
    if (!params.has("entry")) return null;
    const entry = params.get("entry");
    return ["resume", "chapters", "favorites", "retest", "mastery", "learning-records", "tools", "backup", "sync-guide", "ai-settings", "tutorial"].includes(entry) ? entry : "home";
  }

  let pendingLandingEntry = null;

  async function openLandingEntry(entry) {
    pendingLandingEntry = null;
    goHome();
    const privateEntry = ["favorites", "retest", "mastery", "learning-records", "backup", "ai-settings"].includes(entry);
    if (privateEntry && !previewPrivateAllowed(false)) {
      pendingLandingEntry = entry;
      openPreviewAccess();
      return;
    }
    if (entry === "resume" || entry === "chapters") {
      if (entry === "resume" && await resumeSavedLearningPosition()) return;
      state.crumb = "选择一个小节";
      setView("browse");
      applyMode("list");
      openChapterMenu();
      return;
    }
    if (["favorites", "retest", "mastery", "learning-records", "tools"].includes(entry)) {
      openFeaturePage(entry);
    } else if (entry === "backup") {
      refreshSyncStats();
      openSheet("dlg-sync");
    } else if (entry === "sync-guide") {
      openFeaturePage("sync-guide");
    } else if (entry === "ai-settings") {
      openAiSettings();
    } else if (entry === "tutorial") {
      openFeaturePage("usage-guide");
    }
  }

  async function init() {
    const switched = new URLSearchParams(location.search).has("uiSwitch");
    const landingEntry = switched ? null : getLandingEntry();
    applyUiPreferences();
    loadUiBackground();
    await hydratePreviewAccess();
    bindUI();
    applyModeUI();
    const hydrated = hydrateStores();
    const serverHydrated = hydrateServerState();
    if (typeof window.EventSource !== "undefined") serverHydrated.finally(connectStateEvents);
    try {
      const [manifest, categories, videoMapping, paradiyuVideoMapping] = await Promise.all([
        fetchJSON(`${DATA}/manifest.json`),
        fetchJSON(`${DATA}/categories.json`),
        fetchJSON(`${DATA}/lecture-video-mappings.json`).catch(() => ({ schemaVersion: 1, questions: {} })),
        fetchJSON(`${DATA}/paradiyu-linear-video.json`).catch(() => null),
      ]);
      state.manifest = manifest;
      state.categories = categories;
      state.videoMapping = videoMapping;
      state.videoQuestionIdsByTeacher = indexLectureVideoQuestions(videoMapping);
      state.paradiyuVideoMapping = paradiyuVideoMapping;
      state.paradiyuVideoQuestionIds = new Set((Array.isArray(paradiyuVideoMapping?.questionIds) ? paradiyuVideoMapping.questionIds : []).map(String));
      paintTree();
      renderHome();
      refreshHomeSyncCard();
      checkRuntimeVersion();
      setView("home");

      refreshPickUI();
      if (landingEntry === null && !switched) showLegacyWelcomeOnce();
      // 首页直达需要完整进度；普通首屏仍不等待 IndexedDB 和服务端状态。
      Promise.allSettled([hydrated, serverHydrated]).then(async () => {
        refreshHomeSyncCard();
        if (state.view === "home") renderHome();
        refreshPickUI();
        if (landingEntry !== null) await openLandingEntry(landingEntry);
        else await restoreLearningPosition();
        if (switched) { const url = new URL(location.href); url.searchParams.delete("uiSwitch"); history.replaceState(null, "", url); }
      }).catch(() => {
        goHome();
        toast("暂时无法打开这个入口，请从学习区重试。");
      });
    } catch (err) {
      console.error(err);
      els.stats.textContent = "数据加载失败";
      els.home.innerHTML = `<h1>加载失败</h1><p class="muted">${escapeHtml(err.message || String(err))}</p>
        <p>请用本地 HTTP 服务打开（不要直接双击 HTML）。例如：</p>
        <pre>npm start</pre>`;
    }
  }

  window.addEventListener("pagehide", () => saveLearningPosition());
  window.addEventListener("pageshow", refreshAiAfterResume);
  window.addEventListener("daguan:state-changed", () => { void refreshStateFromServerEvent(); });
  // The Electron tray and title bar use the same save-first path as the browser version switcher.
  window.DaguanDesktopSwitch = setUiVersion;
  window.DaguanBrowserMigration = {
    async flushPending() {
      await hydrateServerState();
      if (!serverStateAvailable) return false;
      replayPendingSync();
      const deadline = Date.now() + 10_000;
      while (serverStateSyncing && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      if (serverQuestionTimer) { clearTimeout(serverQuestionTimer); serverQuestionTimer = 0; }
      await flushQuestionSync();
      await replayPendingAnnotations();
      return !pendingHasAny() && !serverQuestionQueue.size && !serverStateSyncing;
    },
    async downloadBackup() {
      downloadText(backupFilename(), await backupText(), "application/json");
    },
  };
  init();
})();
