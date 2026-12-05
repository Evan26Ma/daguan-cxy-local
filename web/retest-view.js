(function (root) {
  "use strict";

  const TABS = {
    due: "待复测", planned: "复测计划", map: "掌握地图", mistakes: "易错题", favorites: "收藏",
  };
  const LABELS = {
    not_started: "未开始", not_known: "不会", needs_practice: "不熟练", mastered: "已掌握",
    confirmation: "掌握确认", graduated: "已结业", removed: "已移出",
  };
  const LEVELS = ["not_started", "not_known", "needs_practice", "mastered"];
  const PHASES = ["confirmation", "not_known", "needs_practice"];
  const SORTS = { due: "最早到期优先", recent: "最近错题优先", count: "复测次数", phase: "复测阶段" };
  const ROW_BATCH = 32;
  const MAP_PAGE_SIZE = 480;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character]);
  const dateValue = value => Number(value) || Date.parse(value || "") || 0;

  function create({
    fetch, getProgress, getIndex, getQuestion, titleForQuestion, privateAllowed, openQuestion, openQueue,
    selectTab, changeSchedule, changeConfirmation, unblock, notify, saveAsList, printQuestions,
  }) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const empty = { today: "", due: [], planned: [], completed: [], confirmationDays: 1 };
    let summary = empty, inflight, reading = 0;
    let homeHost, reviewHost, reviewPane, settingsHost;
    let currentTab = "due", sort = "due", rowLimit = ROW_BATCH, subject = "", mapPage = 0, renderSequence = 0;
    let favoriteMastery = "";

    function updateBadge() {
      const nav = root.document.querySelector('.nav-item[data-view="review"]');
      if (!nav) return;
      let badge = nav.querySelector(".retest-badge");
      if (!badge) {
        badge = root.document.createElement("span");
        badge.className = "retest-badge";
        nav.append(badge);
      }
      badge.hidden = !privateAllowed() || !summary.due.length;
      badge.textContent = String(summary.due.length);
      badge.setAttribute("aria-label", `${summary.due.length} 道题到期`);
    }

    async function load(fresh = false) {
      if (!privateAllowed()) { summary = empty; updateBadge(); return summary; }
      if (!inflight || fresh) {
        const request = ++reading;
        inflight = fetch(`./api/retest?${new URLSearchParams({ timeZone })}`, { cache: "no-store" })
          .then(async response => {
            if (!response.ok) throw new Error("暂时无法读取复测计划");
            const data = await response.json();
            if (request === reading && privateAllowed()) { summary = data; updateBadge(); }
            return summary;
          })
          .finally(() => { if (request === reading) inflight = null; });
      }
      return inflight;
    }

    function renderHome(available) {
      if (!homeHost?.isConnected) return;
      homeHost.innerHTML = privateAllowed()
        ? `<section class="review-card retest-home"><h3 class="review-title">到期复习</h3><p role="status">${available ? `待复习 <strong>${summary.due.length}</strong> 题 · 今日已完成 <strong>${summary.completed.length}</strong> 题` : "暂时无法读取复测计划"}</p><button type="button" class="btn btn-primary btn-sm">开始复习</button></section>`
        : "";
      homeHost.querySelector("button")?.addEventListener("click", () => selectTab("due"));
    }

    function refresh(fresh = false) {
      void load(fresh).then(
        () => {
          renderHome(true);
          if (!reviewPane?.isConnected) return;
          if (currentTab === "map") renderMap(reviewPane);
          else void renderRows(reviewPane);
        },
        () => { renderHome(false); if (reviewPane?.isConnected && ["due", "planned"].includes(currentTab)) reviewPane.textContent = "暂时无法读取复测计划，请重试。"; },
      );
    }

    function mountHome(host) {
      if (!host) return;
      homeHost = host;
      refresh();
    }

    function phaseSort(a, b) {
      return PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase);
    }

    function sortedRows(rows) {
      const byDay = (a, b) => String(a.dueDay || "").localeCompare(String(b.dueDay || ""));
      const byRecent = (a, b) => dateValue(b.updatedAt) - dateValue(a.updatedAt);
      const order = { due: byDay, recent: byRecent, count: (a, b) => b.count - a.count, phase: phaseSort };
      return [...rows].sort((a, b) => order[sort](a, b) || byDay(a, b) || byRecent(a, b) || Number(a.id) - Number(b.id));
    }

    function rowsForTab() {
      if (currentTab === "due") return sortedRows(summary.due);
      if (currentTab === "planned") return sortedRows(summary.planned);
      const { progress, favorites } = getProgress();
      const ids = currentTab === "favorites"
        ? favorites.filter(id => !favoriteMastery || (progress[id]?.mastery || "not_started") === favoriteMastery)
        : Object.keys(progress).filter(id => progress[id]?.error_prone === true);
      return ids.map(id => ({ id, updatedAt: progress[id]?.updated_at })).sort((a, b) => dateValue(b.updatedAt) - dateValue(a.updatedAt));
    }

    async function renderRows(pane) {
      const tab = currentTab;
      const sequence = ++renderSequence;
      const rows = rowsForTab();
      const today = tab === "due" ? summary.completed : [];
      const snapshot = root.document.createElement("div");
      const scheduled = tab === "due" || tab === "planned";
      const emptyLabel = { due: "没有到期的复测题。", planned: "暂无待安排复测题。", mistakes: "标记易错的题会显示在这里。", favorites: "还没有收藏题目。" };
      snapshot.innerHTML = `<div class="retest-tools">${scheduled ? `<label>排序 <select data-retest-sort aria-label="复测排序">${Object.entries(SORTS).map(([key, label]) => `<option value="${key}"${sort === key ? " selected" : ""}>${label}</option>`).join("")}</select></label>` : ""}
        ${tab === "favorites" ? `<label>掌握程度 <select data-favorite-mastery aria-label="收藏的掌握程度"><option value="">全部</option>${LEVELS.map(level => `<option value="${level}"${level === favoriteMastery ? " selected" : ""}>${LABELS[level]}</option>`).join("")}</select></label>` : ""}
        ${rows.length && tab !== "planned" ? '<button type="button" class="btn btn-primary btn-sm" data-retest-start>连续练习</button>' : ""}
        ${rows.length && tab === "favorites" && saveAsList ? '<button type="button" class="btn btn-secondary btn-sm" data-retest-save>存为个人题单</button>' : ""}
        ${rows.length && (scheduled || tab === "favorites") && printQuestions ? '<button type="button" class="btn btn-secondary btn-sm" data-retest-print>打印</button>' : ""}</div>
        <div class="review-list">${rows.length ? "" : `<p class="text-helper">${emptyLabel[tab]}</p>`}</div>
        ${rows.length > rowLimit ? '<button type="button" class="btn btn-secondary btn-sm" data-retest-more>加载更多</button>' : ""}
        ${today.length ? `<details class="retest-completed"><summary>今日已完成 ${today.length} 题</summary><div class="review-list">${today.map(row => rowMarkup(row, null, true)).join("")}</div></details>` : ""}`;
      const rowTitles = await Promise.all(rows.slice(0, rowLimit).map(async row => {
        const question = await getQuestion(row.id).catch(() => null);
        return rowMarkup(row, question ? titleForQuestion(question) : null);
      }));
      if (!pane.isConnected || reviewPane !== pane || currentTab !== tab || sequence !== renderSequence) return;
      if (rowTitles.length) snapshot.querySelector(".review-list").innerHTML = rowTitles.join("");
      const completedOpen = pane.querySelector(".retest-completed")?.open === true;
      pane.replaceChildren(...snapshot.childNodes);
      if (completedOpen && pane.querySelector(".retest-completed")) pane.querySelector(".retest-completed").open = true;
      pane.querySelector("[data-retest-sort]")?.addEventListener("change", event => { sort = event.target.value; rowLimit = ROW_BATCH; void renderRows(pane); });
      pane.querySelector("[data-favorite-mastery]")?.addEventListener("change", event => { favoriteMastery = event.target.value; rowLimit = ROW_BATCH; void renderRows(pane); });
      const queueIds = rows.map(row => row.id);
      pane.querySelector(".review-list").addEventListener("click", event => {
        const id = event.target.closest("[data-retest-open]")?.dataset.retestOpen;
        if (id != null) void openQueue(queueIds, TABS[tab], id);
      });
      pane.querySelector("[data-retest-start]")?.addEventListener("click", () => openQueue(queueIds, tab === "due" ? "连续复测" : TABS[tab]));
      pane.querySelector("[data-retest-save]")?.addEventListener("click", () => saveAsList(rows.map(row => row.id)));
      pane.querySelector("[data-retest-print]")?.addEventListener("click", () => printQuestions(rows.map(row => row.id), TABS[tab]));
      pane.querySelector("[data-retest-more]")?.addEventListener("click", () => { rowLimit += ROW_BATCH; void renderRows(pane); });
    }

    function rowMarkup(row, title, completed = false) {
      const id = esc(row.id);
      const due = row.dueDay ? ` · ${esc(row.dueDay)}${row.dueDay < summary.today ? " 已逾期" : ""}` : "";
      const info = row.phase ? `<small>${esc(LABELS[row.phase])}${due} · 已复测 ${Number(row.count)} 次</small>` : "";
      return `<article class="review-item retest-row"><div class="review-item-body"><strong>题号 ${id}${title ? ` · ${esc(title)}` : ""}</strong>${info}</div><div class="retest-actions">
        <button class="btn btn-secondary btn-sm" type="button" data-retest-open="${id}">${completed ? "修改评价" : "打开题目"}</button>
        ${completed && row.canUndo ? `<button class="btn btn-text btn-sm" type="button" data-retest-undo="${id}">撤销评价</button>` : ""}
        ${!completed && row.phase ? `<button class="btn btn-text btn-sm" type="button" data-retest-remove="${id}">移出计划</button>` : ""}</div></article>`;
    }

    function renderMap(pane) {
      const progress = getProgress().progress;
      const index = getIndex() || {};
      const subjects = [...new Set(Object.values(index))].sort((a, b) => String(a).localeCompare(String(b), "zh-CN"));
      const ids = Object.keys(index).filter(id => !subject || index[id] === subject);
      const counts = Object.fromEntries(LEVELS.map(level => [level, 0]));
      for (const id of ids) counts[progress[id]?.mastery || "not_started"] += 1;
      const pages = Math.max(1, Math.ceil(ids.length / MAP_PAGE_SIZE));
      pane.innerHTML = `<div class="retest-tools"><label>科目 <select aria-label="掌握地图科目"><option value="">全库</option>${subjects.map(name => `<option value="${esc(name)}"${subject === name ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></label></div>
        <div class="retest-legend">${LEVELS.map(level => `<span><i data-level="${level}"></i>${LABELS[level]} ${counts[level]}</span>`).join("")}</div>
        <div class="retest-map" aria-label="题目掌握度地图">${ids.slice(mapPage * MAP_PAGE_SIZE, (mapPage + 1) * MAP_PAGE_SIZE).map(id => {
          const level = progress[id]?.mastery || "not_started";
          return `<button type="button" data-level="${esc(level)}" data-retest-open="${esc(id)}" title="${esc(`题号 ${id} · ${LABELS[level]}`)}" aria-label="${esc(`题号 ${id} · ${LABELS[level]}`)}"></button>`;
        }).join("")}</div><div class="retest-tools"><button class="btn btn-secondary btn-sm" type="button" data-map-prev${mapPage <= 0 ? " disabled" : ""}>上一页</button><span>${mapPage + 1} / ${pages}</span><button class="btn btn-secondary btn-sm" type="button" data-map-next${mapPage + 1 >= pages ? " disabled" : ""}>下一页</button></div>`;
      pane.querySelector("select").addEventListener("change", event => { subject = event.target.value; mapPage = 0; renderMap(pane); });
      pane.querySelector("[data-map-prev]").addEventListener("click", () => { mapPage -= 1; renderMap(pane); });
      pane.querySelector("[data-map-next]").addEventListener("click", () => { mapPage += 1; renderMap(pane); });
    }

    async function mount(host, tab = "due") {
      if (!host) return;
      if (!Object.hasOwn(TABS, tab)) tab = "due";
      if (tab !== currentTab) rowLimit = ROW_BATCH;
      currentTab = tab;
      host.innerHTML = `<div class="home-content retest-page"><h1 class="text-page-title">复习</h1>
        <div class="review-tabs" role="tablist" aria-label="复习分类">${Object.entries(TABS).map(([key, label]) => `<button type="button" class="review-tab${tab === key ? " active" : ""}" role="tab" aria-selected="${tab === key}" aria-controls="retest-panel" data-retest-tab="${key}">${label}</button>`).join("")}</div>
        <div id="retest-panel" role="tabpanel" aria-label="${TABS[tab]}"></div></div>`;
      reviewHost = host;
      const pane = host.querySelector("#retest-panel");
      reviewPane = pane;
      host.querySelector(".review-tabs").addEventListener("click", event => {
        const key = event.target.closest("[data-retest-tab]")?.dataset.retestTab;
        if (key) selectTab(key);
      });
      pane.addEventListener("click", async event => {
        const button = event.target.closest("button");
        const { retestOpen, retestUndo, retestRemove } = button?.dataset || {};
        if (retestOpen && (tab === "map" || button.closest(".retest-completed"))) {
          await openQuestion(retestOpen);
          return;
        }
        if (!retestUndo && !retestRemove) return;
        button.disabled = true;
        try { await changeSchedule(retestUndo || retestRemove, retestUndo ? "undo" : "remove"); refresh(); }
        catch (error) { notify(error.message); button.disabled = false; }
      });
      if (tab === "map") { renderMap(pane); return; }
      if (tab === "due" || tab === "planned") {
        pane.textContent = "正在加载复测计划…";
        try { await load(); }
        catch { if (reviewPane === pane) pane.textContent = "暂时无法读取复测计划，请重试。"; return; }
      }
      if (reviewHost === host && reviewPane === pane) await renderRows(pane);
    }

    async function mountSettings(host) {
      if (!host) return;
      settingsHost = host;
      let online = false;
      try { await load(); online = privateAllowed(); } catch {}
      if (!host.isConnected || settingsHost !== host) return;
      const blocked = Object.entries(getProgress().progress).filter(([, entry]) => entry.blocked === true);
      host.innerHTML = `<h2 class="text-section-title">复测与拉黑</h2>
        <div class="retest-tools"><label>掌握确认间隔 <select aria-label="掌握确认间隔"${online ? "" : " disabled"}>${[1, 3, 7].map(days => `<option value="${days}"${summary.confirmationDays === days ? " selected" : ""}>${days} 天</option>`).join("")}</select></label><span role="status"></span></div>
        <details><summary>已拉黑题目管理（${blocked.length}）</summary><ul class="retest-blocked">${blocked.map(([id]) => `<li><button class="btn btn-text btn-sm" type="button" data-retest-open="${esc(id)}">题号 ${esc(id)}</button><button class="btn btn-secondary btn-sm" type="button" data-retest-unblock="${esc(id)}">恢复</button></li>`).join("") || "<li>暂无已拉黑题目。</li>"}</ul></details>`;
      host.querySelector("select").addEventListener("change", async event => {
        const select = event.currentTarget;
        const status = host.querySelector('[role="status"]');
        select.disabled = true;
        try { await changeConfirmation(Number(select.value)); status.textContent = "已保存"; }
        catch (error) { status.textContent = error.message; select.value = String(summary.confirmationDays); }
        finally { select.disabled = false; }
      });
      host.onclick = async event => {
        const button = event.target.closest("button");
        const { retestOpen, retestUnblock } = button?.dataset || {};
        if (retestOpen) { await openQuestion(retestOpen); return; }
        if (!retestUnblock) return;
        button.disabled = true;
        await unblock(retestUnblock);
        await mountSettings(host);
        const details = host.querySelector("details");
        if (details) details.open = true;
      };
    }

    root.addEventListener("daguan-retest-change", () => refresh(true));
    return { mount, mountHome, mountSettings };
  }

  root.DaguanRetestView = { create };
})(window);
