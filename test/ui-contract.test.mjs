import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// 双版本布局：index.html 承载新版（app-new.js / styles-new.css），
// legacy.html 承载完整旧版前端（app-legacy.js / legacy.css）。
// 本文件中的“首页/单题/同步中心”等界面契约针对旧版前端；
// 新版入口契约见文件末尾的“新版入口”测试。
const html = fs.readFileSync(new URL("../web/legacy.html", import.meta.url), "utf8");
const app = fs.readFileSync(new URL("../web/app-legacy.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../web/legacy.css", import.meta.url), "utf8");
const newHtml = fs.readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const uiBootstrap = fs.readFileSync(new URL("../web/ui-bootstrap.js", import.meta.url), "utf8");
const newApp = fs.readFileSync(new URL("../web/app-new.js", import.meta.url), "utf8");
const newState = fs.readFileSync(new URL("../web/new-state.js", import.meta.url), "utf8");
const newCss = fs.readFileSync(new URL("../web/styles-new.css", import.meta.url), "utf8");
const server = fs.readFileSync(new URL("../local-server/server.mjs", import.meta.url), "utf8");
const windowsBuild = fs.readFileSync(new URL("../scripts/build-windows-exe.mjs", import.meta.url), "utf8");
const seaEntry = fs.readFileSync(new URL("../packaging/sea-entry.cjs", import.meta.url), "utf8");
const lectureVideos = JSON.parse(fs.readFileSync(new URL("../web/data/lecture-video-mappings.json", import.meta.url), "utf8"));
const unmatchedLectureVideos = JSON.parse(fs.readFileSync(new URL("../web/data/lecture-video-unmatched-audit.json", import.meta.url), "utf8"));
const questionIdIndex = JSON.parse(fs.readFileSync(new URL("../web/data/id_index.json", import.meta.url), "utf8"));

test("工具区拥有独立选中态和清晰的同步入口", () => {
  assert.match(app, /const toolsWorkspace = name === "feature" && state\.feature === "tools"/);
  assert.match(app, /workspaceTools\?\.classList\.toggle\("active", toolsWorkspace\)/);
  assert.match(app, /feature-open-sync-guide/);
  assert.match(app, /feature-open-sync/);
});

test("章节导航提供显式返回、面包屑和逐列层级快照", () => {
  assert.match(html, /id="chapter-menu-back"/);
  assert.match(html, /id="chapter-menu-path"[^>]*aria-label="当前目录路径"/);
  assert.match(app, /const columnDepth = depth/);
  assert.match(app, /slice\(0, columnDepth\)\.concat/);
  assert.match(css, /\.chapter-menu-back[^}]*min-height:\s*2\.75rem/s);
});

test("题库详细筛选在题库目录和顶部直接可见", () => {
  assert.match(html, /class="chapter-head"[\s\S]*id="btn-adv-filter"/);
  assert.match(html, /class="btn ghost topbar-filter-trigger" id="btn-adv-filter-top"/);
  const moreMenu = html.match(/id="topbar-more-menu"[\s\S]*?<\/div>/)?.[0] || "";
  assert.doesNotMatch(moreMenu, /btn-adv-filter-top/);
  assert.match(app, /querySelectorAll\("#btn-adv-filter, #btn-adv-filter-top"\)/);
});

test("官网同步教程在首页、工具区和同步中心均可到达", () => {
  assert.match(html, /id="dlg-sync-guide"/);
  assert.match(html, /id="btn-home-sync-guide"/);
  assert.match(html, /id="btn-online-sync-guide"/);
  assert.match(app, /btn-sync-guide-setup/);
  assert.match(app, /btn-sync-guide-center/);
});

test("AI 不再提供页面常驻入口，只保留题目入口", () => {
  assert.doesNotMatch(html, /id="ai-edge-tab"/);
  assert.match(html, /id="btn-single-ai"/);
  assert.match(app, /aiBtn\.addEventListener\("click", \(\) => openAiForQuestion\(q\)\)/);
  assert.match(css, /\.ai-edge-tab\s*\{\s*display:\s*none\s*!important/);
});

test("同步流程使用清晰的两步入口并隐藏低频操作", () => {
  assert.match(html, /id="btn-home-sync"/);
  assert.doesNotMatch(html, /id="btn-home-sync-setup"/);
  assert.doesNotMatch(html, /id="btn-home-pull"|id="btn-home-push"/);
  assert.match(html, /id="sync-flow-card"/);
  assert.match(html, /id="sync-summary"/);
  assert.match(html, /id="sync-advanced"/);
  assert.match(html, /id="btn-sync-push"[^>]*>确认同步/);
  assert.doesNotMatch(html, /应用对账计划|统一对账/);
  assert.match(app, /needsFirstSync/);
  assert.match(app, /remoteQuestionCount/);
  assert.match(app, /进度有新变化，请再次确认/);
});

test("首页不再显示无效的其他章节入口", () => {
  assert.doesNotMatch(html, /id="btn-hero-other"/);
  assert.doesNotMatch(app, /btn-hero-other/);
  assert.doesNotMatch(css, /chapter-menu-home-open/);
});

test("中等桌面宽度下侧栏仍保留手动展开按钮", () => {
  assert.match(css, /#app\.learning-shell \.sidebar-collapse\s*\{\s*display:\s*inline-flex\s*;?\s*\}/);
  assert.doesNotMatch(css, /#app\.learning-shell \.sidebar-collapse\s*\{\s*display:\s*none\s*!important?\s*\}/);
  assert.match(css, /#app\.learning-shell:not\(\[data-sidebar="collapsed"\]\) \.sidebar\s*\{\s*width:\s*var\(--shell-sidebar-width\)\s*;/);
  assert.match(css, /#app\.learning-shell:not\(\[data-sidebar="collapsed"\]\) \.brand span\s*\{\s*display:\s*inline\s*;/);
});

test("旧版浏览题目时展开侧栏仍显示题库树", () => {
  const html = fs.readFileSync(new URL("../web/legacy.html", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../web/legacy.css", import.meta.url), "utf8");
  assert.match(html, /id="app"[^>]*data-sidebar="expanded"/);
  assert.match(html, /id="cat-tree"[^>]*aria-label="分类"/);
  assert.match(css, /body\[data-view="browse"\] #app\.learning-shell \.learning-shell__sidebar\s*\{\s*display:\s*flex\s*!important/s);
  assert.match(css, /body\[data-view="browse"\] #app\.learning-shell\s*\{\s*display:\s*grid/s);
  assert.match(css, /body\[data-view="browse"\] #app\.learning-shell:not\(\[data-sidebar="collapsed"\]\) \.cat-tree\s*\{\s*display:\s*block\s*!important/s);
  assert.match(css, /body\[data-view="browse"\] #app\.learning-shell #btn-open-sidebar\s*\{\s*display:\s*inline-flex\s*!important/s);
});

test("首屏不阻塞加载题库索引", () => {
  assert.doesNotMatch(app, /const \[manifest, categories\] = await Promise\.all\(\[[\s\S]*?hydrated,[\s\S]*?serverHydrated,[\s\S]*?\]\);/);
  assert.match(app, /Promise\.allSettled\(\[hydrated, serverHydrated\]\)/);
  assert.match(app, /function ensureIndexes\(\)/);
});

test("Service Worker 不预缓存首屏之外的大型索引和字体", () => {
  const sw = fs.readFileSync(new URL("../web/service-worker.js", import.meta.url), "utf8");
  const version = sw.match(/daguan-shell-v(\d+)/)?.[1];
  assert.ok(version, 'Service Worker 使用版本化的缓存名');
  assert.ok(app.includes(`service-worker.js?v=${version}`));
  assert.ok(newApp.includes(`service-worker.js?v=${version}`));
  assert.match(sw, /"\.\/legacy\.html"/);
  const legacyStyle = html.match(/href="(\.\/legacy\.css\?v=\d+)"/)?.[1];
  assert.ok(legacyStyle); assert.ok(sw.includes(JSON.stringify(legacyStyle)));
  const legacyScript = html.match(/src="(\.\/app-legacy\.js\?v=\d+)"/)?.[1];
  assert.ok(legacyScript); assert.ok(sw.includes(JSON.stringify(legacyScript)));
  assert.match(sw, /"\.\/guides\.css\?v=2"/);
  const newStyle = newHtml.match(/href="(\.\/styles-new\.css\?v=\d+)"/)?.[1];
  const newStateScript = newHtml.match(/src="(\.\/new-state\.js\?v=\d+)"/)?.[1];
  assert.ok(newStyle); assert.ok(sw.includes(JSON.stringify(newStyle)));
  assert.ok(newStateScript); assert.ok(sw.includes(JSON.stringify(newStateScript)));
  assert.match(sw, /"\.\/source-taxonomy\.js\?v=1"/);
  assert.match(sw, /"\.\/search-core\.js\?v=2"/);
  const newScript = newHtml.match(/src="(\.\/app-new\.js\?v=\d+)"/)?.[1];
  assert.ok(newScript); assert.ok(sw.includes(JSON.stringify(newScript)));
  assert.match(sw, /"\.\/assets\/math-mark\.svg"/);
  assert.match(sw, /"\.\/assets\/landing\/local-mark\.png"/);
  assert.doesNotMatch(sw, /data\/(category_questions|id_index|search_index|search_v2|exam_index)\.json/);
  assert.match(sw, /pathname\.includes\("\/data\/"\)/);
  assert.doesNotMatch(sw, /vendor\/fonts\//);
});

test("全局搜索接入 v2 全文引擎（真题题号、拼音、高亮）", () => {
  // 共享引擎先于主界面加载，两份数据索引只在搜索视图内懒加载。
  const coreIndex = newHtml.indexOf("search-core.js?v=2");
  const appIndex = newHtml.indexOf("app-new.js?v=");
  assert.ok(coreIndex >= 0 && appIndex > coreIndex, "search-core.js 应在 app-new.js 之前加载");
  assert.match(newApp, /window\.DaguanSearch\.search\(index, query\)/);
  assert.match(newApp, /ensureSearchV2Index\(\)/);
  assert.match(newApp, /data\/search_v2\.json/);
  assert.match(newApp, /data\/exam_index\.json/);
  // Ctrl K 与斜杠都能打开搜索。
  assert.match(newApp, /toLowerCase\(\) === 'k'/);
  assert.match(newApp, /pressed === '\/'/);
  // 整卷按题号、直达卡片与命中高亮的渲染契约。
  assert.match(newApp, /按题号排列/);
  assert.match(newApp, /search-result-direct/);
  assert.match(newApp, /search-result-no/);
  assert.match(newCss, /\.search-result-no/);
  assert.match(newCss, /\.search-result-direct/);
  assert.match(newCss, /mark\.search-hit-term/);
  assert.match(newCss, /\.search-chip/);
});

test("新版与旧版都监听本地服务状态事件并刷新共享学习记录", () => {
  assert.match(newState, /new window\.EventSource\('\.\/api\/state\/events'\)/);
  assert.match(newApp, /refreshFromEvent\(\)/);
  assert.match(newApp, /visibilityState === 'visible'\) StateSync\.refreshFromEvent\(\)/);
  assert.match(app, /new EventSource\("\.\/api\/state\/events"\)/);
  assert.match(app, /refreshStateFromServerEvent\(\)/);
  assert.match(app, /visibilitychange[\s\S]{0,240}refreshStateFromServerEvent\(\)/);
  assert.match(server, /text\/event-stream/);
});

test("新版入口承载新版前端并与旧版共享版本选择", () => {
  assert.match(newHtml, /styles-new\.css\?v=\d+/);
  assert.match(newHtml, /ui-version\.js\?v=107/);
  assert.match(newHtml, /ui-bootstrap\.js\?v=1/);
  assert.match(newHtml, /source-taxonomy\.js\?v=1/);
  assert.match(newHtml, /app-new\.js\?v=\d+/);
  assert.match(uiBootstrap, /DaguanVersions\.selected\(localStorage\)/);
  assert.match(newHtml, /dlg-preview-access/);
  assert.match(newHtml, /preview-banner/);
  assert.match(newState, /DaguanVersions\.draftKey/);
  assert.match(newState, /DaguanVersions\.appearanceKey/);
  assert.match(newState, /daguan_ai_draft_v1:/);
  assert.match(newCss, /\.preview-banner/);
  assert.doesNotMatch(newHtml, /app2\.js/);
  assert.doesNotMatch(newHtml, /legacy\.css/);
});

test("新版首页提供使用与双向同步引导，快捷键帮助只保留左下入口", () => {
  assert.match(newApp, /renderUsageGuide\(\)/);
  assert.doesNotMatch(newHtml, /id="new-user-guide"/);
  assert.match(newApp, /class="home-sync-card"/);
  assert.match(newApp, /reconcilePreview: \['\/integrations\/cxyonly\/reconcile\/preview'/);
  assert.match(newApp, /reconcileApply: \['\/integrations\/cxyonly\/reconcile\/apply'/);
  assert.equal((newHtml.match(/data-app-action="show-shortcuts"/g) || []).length, 1);
  assert.match(newCss, /\.nav-utility-button\[data-app-action="show-shortcuts"\] kbd[^}]*font-size: calc\(15px \* var\(--ui-font-scale, 1\)\)/);
});

test("讲解视频映射覆盖所有已接入老师且只保留前端需要的字段", () => {
  const entries = Object.values(lectureVideos.questions).flat();
  const teachers = new Set(entries.map((entry) => entry.teacher));
  assert.equal(entries.length, 9783);
  assert.deepEqual([...teachers].sort(), ["汤家凤","没咋了","帕拉迪宇","喻老","拉普拉丝儿","李艳芳","一只柠檬","姜晓千","锋哥","夜雨","千羽","郭伟","小吴学长","陈汉","唐祥祥","处江湖之远呀","焦导JLU","吃尽天下面"].sort());
  assert.equal(Object.keys(lectureVideos.questions).length, 6031);
  assert.equal(lectureVideos.series.length, 104);
  assert.equal(entries.filter((entry) => entry.teacher === "帕拉迪宇").length, 1591);
  assert.equal(entries.filter((entry) => entry.teacher === "汤家凤").length, 3084);
  assert.equal(entries.filter((entry) => entry.teacher === "喻老").length, 418);
  assert.equal(entries.filter((entry) => entry.teacher === "没咋了").length, 1101);
  assert.equal(entries.filter((entry) => entry.teacher === "拉普拉丝儿").length, 96);
  assert.equal(entries.filter((entry) => entry.teacher === "千羽").length, 161);
  assert.equal(entries.filter((entry) => entry.teacher === "郭伟").length, 291);
  assert.equal(entries.filter((entry) => entry.teacher === "唐祥祥").length, 147);
  assert.equal(entries.filter((entry) => entry.teacher === "李艳芳").length, 1913);
  assert.equal(entries.filter((entry) => entry.teacher === "吃尽天下面").length, 135);
  assert.equal(entries.filter((entry) => entry.teacher === "一只柠檬").length, 434);
  assert.equal(entries.filter((entry) => entry.teacher === "锋哥").length, 90);
  assert.equal(entries.filter((entry) => entry.teacher === "夜雨").length, 82);
  assert.equal(entries.filter((entry) => entry.teacher === "小吴学长").length, 184);
  assert.equal(entries.filter((entry) => entry.teacher === "姜晓千").length, 18);
  assert.equal(entries.filter((entry) => entry.teacher === "陈汉").length, 10);
  assert.equal(entries.filter((entry) => entry.teacher === "处江湖之远呀").length, 7);
  assert.equal(entries.filter((entry) => entry.teacher === "焦导JLU").length, 21);
  for (const [id, videos] of Object.entries(lectureVideos.questions)) {
    assert.ok(Object.hasOwn(questionIdIndex, id), `unknown question ID ${id}`);
    assert.ok(Array.isArray(videos) && videos.length > 0);
    for (const entry of videos) {
      assert.ok(Number.isInteger(entry.page) && entry.page > 0);
      assert.ok(Number.isFinite(entry.startSeconds) && entry.startSeconds >= 0);
      assert.ok(entry.bvid.startsWith("BV"));
      assert.doesNotMatch(JSON.stringify(entry), /evidence|confidence/);
    }
  }
  assert.ok(lectureVideos.questions["157"].length > 1, "a question can have multiple lecture links");
  assert.match(app, /data\/lecture-video-mappings\.json/);
  assert.match(app, /videoTeachers\.some\(\(teacher\) => videoTeacherMatches/);
  assert.match(app, /\{ name: "帕拉迪宇讲过"/);
  assert.match(app, /\{ name: "李艳芳讲过"/);
  assert.match(app, /\{ name: "汤家凤讲过"/);
  assert.match(app, /\{ name: "没咋了讲过"/);
  assert.match(app, /\{ name: "喻老讲过"/);
  assert.match(app, /\{ name: "拉普拉丝儿讲过"/);
  assert.match(app, /\{ name: "千羽讲过"/);
  assert.match(app, /\{ name: "郭伟讲过"/);
  assert.match(app, /\{ name: "唐祥祥讲过"/);
  const compatibilityApp = fs.readFileSync(new URL("../web/app2.js", import.meta.url), "utf8");
  assert.match(compatibilityApp, /\{ name: "唐祥祥讲过"/);
  for (const teacher of teachers) {
    assert.ok(app.includes(`{ name: "${teacher}讲过"`));
    assert.ok(compatibilityApp.includes(`{ name: "${teacher}讲过"`));
  }
  const sw = fs.readFileSync(new URL("../web/service-worker.js", import.meta.url), "utf8");
  assert.doesNotMatch(sw, /data\/lecture-video-mappings\.json/);
  assert.doesNotMatch(sw, /lecture-video-unmatched-audit\.json/);
  assert.equal(unmatchedLectureVideos.unmatched.length, 73);
});

test("更新横幅按已读版本提醒，不再常驻", () => {
  const legacyApp = fs.readFileSync(new URL("../web/app-legacy.js", import.meta.url), "utf8");
  assert.match(server, /BUILD_VERSION = "2026\.09\.27-shared-service-r1"/);
  assert.match(app, /APP_VERSION = "2026\.09\.27-shared-service-r1"/);
  assert.match(app, /RUNTIME_SEEN_KEY = "daguan_runtime_version_seen_v1"/);
  assert.match(app, /runtime\.appVersion !== APP_VERSION && runtime\.appVersion !== seen/);
  assert.match(app, /localStorage\.setItem\(RUNTIME_SEEN_KEY, runtime\.appVersion\)/);
  assert.match(legacyApp, /RUNTIME_SEEN_KEY = "daguan_runtime_version_seen_v1"/);
  assert.match(legacyApp, /runtime\.appVersion !== APP_VERSION && runtime\.appVersion !== seen/);
});

test("界面版本：旧大观承载完整旧版前端", () => {
  const legacyHtml = fs.readFileSync(new URL("../web/legacy.html", import.meta.url), "utf8");
  const legacyCss = fs.readFileSync(new URL("../web/legacy.css", import.meta.url), "utf8");
  const legacyApp = fs.readFileSync(new URL("../web/app-legacy.js", import.meta.url), "utf8");
  assert.match(legacyHtml, /<title>大观园 · 本地刷题<\/title>/);
  assert.match(legacyHtml, /legacy\.css\?v=\d+/);
  assert.match(legacyHtml, /source-taxonomy\.js\?v=1/);
  assert.match(legacyHtml, /app-legacy\.js\?v=\d+/);
  assert.match(legacyHtml, /<header class="topbar learning-shell__topbar">[\s\S]*id="btn-switch-new"/);
  assert.doesNotMatch(legacyHtml, /legacy-version-toggle|practice-version-toggle|data-version-choice/);
  assert.match(legacyApp, /\$\("#btn-switch-new"\)\?\.addEventListener\("click", \(\) => setUiVersion\("new"\)\)/);
  assert.match(legacyCss, /--color-brand:\s*#1e4a5c|hero-copy/);
  assert.doesNotMatch(legacyHtml, /styles\.css\?v=/);
  assert.doesNotMatch(legacyHtml, /app2\.js/);
  assert.match(legacyApp, /PROGRESS_KEY = "daguan_local_progress_v1"/);
  assert.match(app, /versions.targetUrl\(location.href, version, true\)/);
  assert.match(legacyApp, /versions.targetUrl\(location.href, version, true\)/);
});

test("新版固定滚动容器、居中全库搜索和顶栏版本入口", () => {
  assert.match(newHtml, /class="topbar-leading"[\s\S]*id="btn-global-search"[\s\S]*id="btn-switch-legacy"/);
  assert.match(newCss, /html, body\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/s);
  assert.match(newCss, /\.app-body\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*hidden/s);
  assert.match(newCss, /\.app-main\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s);
  assert.match(newCss, /grid-template-columns:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/);
  assert.match(newCss, /\.app-topbar > \.topbar-search-trigger\s*\{[^}]*grid-column:\s*2[^}]*justify-self:\s*center/s);
  assert.match(newApp, /querySelectorAll\('\.topbar-version-switch'\)/);
});

test("品牌橙双方案：活力橙默认，朱砂橙可在设置切换", () => {
  // 该特性属于 styles.css + app2.js 兼容前端（离线壳保留，两个入口页面不再引用）
  const compatCss = fs.readFileSync(new URL("../web/styles.css", import.meta.url), "utf8");
  const compatApp = fs.readFileSync(new URL("../web/app2.js", import.meta.url), "utf8");
  assert.match(compatCss, /html\[data-accent="classic"\]\s*\{[\s\S]*--color-brand:\s*#eb5128/);
  assert.match(compatCss, /html\[data-theme="official-dark"\]\[data-accent="classic"\]/);
  assert.match(compatCss, /html\[data-theme="eye-care"\]\[data-accent="classic"\]/);
  assert.match(compatApp, /accent:\s*"vibrant"/);
  assert.match(compatApp, /function setUiAccent\(accent\)/);
  assert.match(compatApp, /root\.dataset\.accent = uiPrefs\.accent === "classic"/);
});

test("Service Worker 响应始终重新校验，避免线上继续命中旧脚本", () => {
  assert.match(server, /const isServiceWorker = path\.basename\(file\) === "service-worker\.js"/);
  assert.match(server, /isBankData \|\| isHtml \|\| isServiceWorker \? "no-store"/);
});

test("Windows EXE 不包含落地页并直接进入刷题页", () => {
  assert.match(windowsBuild, /WINDOWS_EXCLUDED_WEB_FILES/);
  assert.match(windowsBuild, /web\/landing\.html/);
  assert.match(windowsBuild, /packageServiceWorker/);
  assert.match(server, /DAGUAN_DEFAULT_PAGE/);
  assert.match(seaEntry, /\/index\.html`/);
  assert.match(seaEntry, /DAGUAN_DEFAULT_PAGE = "\/index\.html"/);
});

test("公开预览版只读，个人功能需要预览密钥", () => {
  assert.match(server, /DAGUAN_PREVIEW_KEY/);
  assert.match(server, /PREVIEW_LOCKED/);
  assert.match(server, /api\/access\/unlock/);
  assert.match(app, /api\/access\/status/);
  assert.match(app, /previewPrivateAllowed/);
  assert.match(html, /dlg-preview-access/);
  assert.match(css, /\.preview-access-banner\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(app, /banner\.hidden = !visible/);
});

test("普通本地模式隐藏访问 Token 和预览锁定按钮", () => {
  const newUi = fs.readFileSync(new URL("../web/app-new.js", import.meta.url), "utf8");
  assert.match(newUi, /unlock\.hidden = !this\.mode \|\| this\.unlocked/);
  assert.match(newUi, /lock\.hidden = !this\.mode \|\| !this\.unlocked/);
  assert.match(app, /unlock\.hidden = !previewMode \|\| previewUnlocked/);
});

test("应用更新提醒使用本地运行版本", () => {
  assert.match(app, /fetch\("\.\/api\/runtime"/);
  assert.match(app, /checkRuntimeVersion\(\)/);
  assert.match(html, /本地题库有新版本/);
});

test("首页继续按钮回到上次刷题题目", () => {
  assert.match(html, /id="btn-start"/);
  assert.match(app, /startButton\.textContent = canResume \? "继续"/);
  assert.match(app, /async function resumeSavedLearningPosition\(\)/);
  assert.match(app, /openCategory\(leaf\.id, state\.last_study\.question_id/);
  assert.match(app, /if \(await resumeSavedLearningPosition\(\)\) return/);
});

test("沉浸模式隐藏左侧导航并让 AI 抽屉宽度参与页面布局", () => {
  assert.match(css, /body\.focus-mode #app\.learning-shell \.learning-shell__sidebar\s*,[\s\S]*display:\s*none\s*!important/s);
  assert.match(css, /body\.focus-mode #app\.learning-shell\s*\{[\s\S]*?grid-template-columns:\s*1fr\s*!important/s);
  assert.match(css, /body\.ai-drawer-open #app\.learning-shell\s*\{\s*margin-right:\s*var\(--ai-drawer-width/s);
  assert.match(css, /#app\.learning-shell \.q-feed\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(css, /\.ai-drawer\s*\{[\s\S]*container-type:\s*inline-size/s);
  assert.match(css, /@container \(max-width:\s*380px\)/);
});

test("单题展示统一为沉浸模式，快捷键只在沉浸模式显示", () => {
  assert.doesNotMatch(html, /id="btn-focus-mode"/);
  assert.match(html, /id="mode-single"[^>]*>沉浸<\/button>/);
  assert.match(app, /if \(mode === "single"\) \{\s*enterFocusMode\(\);/s);
  assert.match(app, /if \(!out\.answer \|\| out\.answer === "Space"/);
  assert.match(css, /#app\.learning-shell \.shortcut-hint\s*\{\s*display:\s*none/s);
  assert.match(css, /body\.focus-mode #app\.learning-shell \.shortcut-hint:not\(\[hidden\]\)\s*\{\s*display:\s*inline-flex/s);
});

test("iPad 外接键盘可以通过 event.code 使用沉浸快捷键", () => {
  assert.match(app, /const SHORTCUT_CODE_FALLBACK = Object\.freeze/);
  assert.match(app, /Space:\s*" "/);
  assert.match(app, /F6:\s*"F6"/);
  assert.match(app, /function shortcutEventKey\(event\)/);
  assert.match(app, /SHORTCUT_CODE_FALLBACK\[event\.code\]/);
  assert.match(app, /const key = shortcutEventKey\(e\)/);
});

test("主题色统一驱动学习区按钮且自定义背景绘制在页面容器", () => {
  assert.match(css, /--dg-teal:\s*var\(--color-brand\)/);
  assert.match(css, /#app\.learning-shell \.q-actions \.btn\.primary\s*\{\s*background:\s*var\(--dg-teal\)/);
  assert.match(css, /html\[data-theme="custom"\] #app\.learning-shell\s*\{[\s\S]*?background-image:/);
  assert.match(app, /--custom-background-image/);
});

test("AI 对话区区分用户和 AI 消息颜色", () => {
  assert.match(html, /id="ui-ai-user-color"/);
  assert.match(app, /aiUserColor:\s*"#356fe5"/);
  assert.match(app, /--ai-user-color/);
  assert.match(css, /\.ai-message-user\s*\{[\s\S]*?color:\s*var\(--ai-user-color\)/);
  assert.match(css, /\.ai-message-assistant\s*\{[\s\S]*?color:\s*var\(--color-foreground\)/);
  assert.match(css, /\.ai-message-user::before\s*\{[\s\S]*?content:\s*"用户"/);
  assert.match(css, /\.ai-message-assistant::before\s*\{[\s\S]*?content:\s*"AI"/);
});

test("沉浸模式提供清晰的退出入口", () => {
  assert.match(html, /id="btn-exit-focus"[^>]*>退出沉浸/);
  assert.match(app, /#btn-exit-focus.*addEventListener\("click", exitFocusMode\)/);
  assert.match(css, /#app\.learning-shell \.focus-exit\s*\{\s*display:\s*none/);
  assert.match(css, /body\.focus-mode #app\.learning-shell \.focus-exit\s*\{\s*display:\s*inline-flex/);
});

test("没有当前题目时进入沉浸模式不会把首页切成空白页", () => {
  assert.match(app, /if \(state\.view !== "browse" \|\| !currentQ\(\)\) \{/);
  assert.match(app, /请先选择章节并打开一道题，再进入沉浸模式/);
  assert.match(app, /const opened = leafId != null[\s\S]*?if \(opened && position\.mode === "single"\) enterFocusMode\(\);/);
  assert.match(css, /body\.focus-mode\[data-view="browse"\] #app\.learning-shell \.learning-shell__sidebar\s*\{[\s\S]*display:\s*none\s*!important/s);
});

test("已收藏状态使用绿色 UI 标记", () => {
  assert.match(app, /el\.classList\.toggle\("active", on\)/);
  assert.match(css, /\.q-actions \.btn\[data-favorite-id\]\.active[\s\S]*?color:\s*var\(--color-success\)/);
  assert.match(css, /#btn-toggle-favorite\.active/);
});

test("普通和沉浸模式均支持双向跨小节，并恢复对应题号", () => {
  assert.match(app, /function findAdjacentChapter\(delta, acrossSubject = false\)/);
  assert.match(app, /async function go\(delta\)/);
  assert.match(app, /next >= state\.queue\.length \|\| next < 0/);
  assert.match(app, /goToAdjacentChapter\(delta, \{ acrossSubject: true, atEnd: delta < 0 \}\)/);
  assert.match(app, /state\.focusSnapshot\.index = state\.index/);
  assert.match(app, /DaguanSectionCelebration\?\.show\(completedName, completedId\)/);
});

test("AI 流式回答节流渲染并在回到前台时恢复", () => {
  assert.match(app, /const aiStreamStates = new Set\(\)/);
  assert.match(app, /stream\.timer = window\.setTimeout\(paintNow, 120\)/);
  assert.match(app, /function refreshAiAfterResume\(\)/);
  assert.match(app, /document\.visibilityState === "hidden"\) flushPersist\(\);\s*else\s*\{\s*refreshAiAfterResume\(\)/);
  assert.match(app, /window\.addEventListener\("pageshow", refreshAiAfterResume\)/);
});

test("AI 题目入口提供完整解答和错题分析模板", () => {
  assert.match(html, /请对这道题进行可追踪的逐步解题[\s\S]*总体思路[\s\S]*列出完整解题路线/);
  assert.match(html, /总体思路中的第几步[\s\S]*知识点的具体内容[\s\S]*从题目中的什么信息知道/);
  assert.match(html, /题目直接给出的信息[\s\S]*根据题目推出的中间结论[\s\S]*官方解析中提供/);
  assert.match(html, /最终答案[\s\S]*方法总结[\s\S]*通用解题套路/);
  assert.match(html, /错题模板/);
  assert.match(html, /错题分析/);
  assert.match(html, /数学公式使用 LaTeX/);
});

test("AI 输入框回车发送且 Shift+Enter 换行", () => {
  assert.match(app, /\$\("#ai-prompt"\)\?\.addEventListener\("keydown"/);
  assert.match(app, /event\.key !== "Enter" \|\| event\.shiftKey \|\| event\.isComposing \|\| event\.keyCode === 229/);
  assert.match(app, /event\.preventDefault\(\);\s*sendAiMessage\(\);/);
});

test("切换题目时清空 AI 助手并停止上一题的回答", () => {
  assert.match(app, /function clearAiForQuestion\(q\)/);
  assert.match(app, /clearAiForQuestion\(state\.queue\[state\.index\] \|\| null\)/);
  assert.match(app, /function renderSingle\(\)\s*\{[\s\S]*?clearAiForQuestion\(q\)/);
  assert.match(app, /renderAiHistory\(null\)/);
  assert.match(app, /stream\.controller\?\.abort\(\)/);
  assert.match(app, /state\.aiQuestionId !== questionId/);
});

test("AI 输入框在桌面停靠左下角并在非聊天页隐藏", () => {
  assert.match(html, /<form class="ai-compose ai-compose-dock hidden" id="ai-compose"/);
  assert.match(app, /\$\("#ai-compose"\)\?\.classList\.toggle\("hidden", !state\.aiOpen \|\| state\.aiTab !== "chat"\)/);
  assert.match(app, /\$\("#ai-compose"\)\?\.classList\.add\("hidden"\)/);
  assert.match(css, /body\.ai-drawer-open #ai-compose\.ai-compose-dock\[data-ai-compose-position="left"\]:not\(\.hidden\)[\s\S]*position:\s*fixed/);
  assert.match(css, /body\.ai-drawer-open #ai-compose\.ai-compose-dock\[data-ai-compose-position="left"\]:not\(\.hidden\)[\s\S]*left:\s*max\(1rem/);
});

test("AI 输入框支持原位、左下角和右侧下方三种停靠位置", () => {
  assert.match(html, /id="ui-ai-compose-position"/);
  assert.match(html, /value="drawer">AI 面板内/);
  assert.match(html, /value="left">左下角/);
  assert.match(html, /value="right">右侧下方/);
  assert.match(app, /aiComposePosition:\s*"left"/);
  assert.match(app, /function applyAiComposePosition\(\)/);
  assert.match(app, /form\.classList\.toggle\("ai-compose-dock", mode !== "drawer"\)/);
  assert.match(app, /uiPrefs\.aiComposePosition = \["drawer", "left", "right"\]/);
  assert.match(css, /data-ai-compose-position="right"[\s\S]*bottom:\s*max\(5\.5rem/);
});

test("进度统计兼容数字时间戳和 ISO 时间", () => {
  assert.match(app, /function timestampOf\(value\)/);
  assert.match(app, /const parsed = Date\.parse\(value\)/);
  assert.match(app, /function practiceTimestamp\(progress\)/);
  assert.match(app, /last_practiced_at/);
  assert.match(app, /practiceTimestamp\(p\)/);
  assert.match(app, /timestampOf\(p\.updated_at\)/);
  assert.match(app, /new Date\(timestampOf\(latest\.updated_at\)\)/);
  assert.match(server, /if \(incoming\.seen != null\) entry\.seen = incoming\.seen === true/);
  assert.match(server, /if \(incoming\.last_practiced_at != null\) entry\.last_practiced_at = incoming\.last_practiced_at/);
});

test("同步预览按章节和小节展示可展开题号明细", () => {
  assert.match(html, /id="sync-detail"/);
  assert.match(app, /function syncQuestionPathMap\(\)/);
  assert.match(app, /function renderSyncDetails\(preview\)/);
  assert.match(app, /同步预览.*ensureIndexes|await ensureIndexes\(\)[\s\S]*reconcilePreview/s);
  assert.match(app, /sync-detail-group/);
});

test("单题界面不再显示勾选项且答案快捷键显示 Space", () => {
  assert.doesNotMatch(html, /id="single-pick"|勾选本题/);
  assert.doesNotMatch(app, /single-pick/);
  assert.match(html, /id="btn-toggle-answer"[^>]*>[\s\S]*<kbd[^>]*>空格<\/kbd>/);
  assert.match(app, /if \(!out\.answer \|\| out\.answer === "Space"/);
  assert.match(app, /if \(normalized === " "\) return "空格"/);
});

test("AI 学习助手支持鼠标拖拽和键盘调整宽度", () => {
  assert.match(html, /id="ai-resize-handle"[^>]*aria-valuemin="340"[^>]*aria-valuemax="620"/);
  assert.match(app, /function setAiDrawerWidth\(value\)/);
  assert.match(app, /handle\.addEventListener\("pointerdown"/);
  assert.match(app, /handle\.addEventListener\("keydown"/);
  assert.match(app, /localStorage\.setItem\(AI_WIDTH_KEY/);
  assert.match(css, /\.ai-resize-handle::after/);
  assert.match(css, /\.ai-resize-handle::before/);
  assert.match(css, /body\.ai-drawer-resizing \.ai-drawer[\s\S]*transition: none !important/);
  assert.match(css, /@media \(min-width: 80rem\)[\s\S]*body\.ai-drawer-open #app\.learning-shell/);
  assert.match(css, /\.ai-messages\s*\{[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(css, /\.ai-message-body pre\s*\{[\s\S]*white-space:\s*pre-wrap/);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(app, /lostpointercapture/);
});

test("题册编辑风：全书卷衬线、大题号与行宽约束", () => {
  const tokens = fs.readFileSync(new URL("../web/design-tokens.css", import.meta.url), "utf8");
  // 该特性属于 styles.css + app2.js 兼容前端（离线壳保留，两个入口页面不再引用）
  const compatCss = fs.readFileSync(new URL("../web/styles.css", import.meta.url), "utf8");
  assert.match(tokens, /--font-family-serif:\s*"Songti SC", "SimSun"/);
  assert.match(tokens, /--question-number-ink:\s*#d5d5c9/);
  assert.match(tokens, /html\[data-theme="official-dark"\]\s*\{[\s\S]*--question-number-ink:/);
  assert.match(compatCss, /#app\.learning-shell #q-single-num\s*\{[\s\S]*font:\s*400 44px\/1 var\(--font-family-mono\)/);
  assert.match(compatCss, /#app\.learning-shell \.q-stem,[\s\S]*?#app\.learning-shell #q-expl\s*\{[\s\S]*font-family:\s*var\(--font-family-serif\)/);
  assert.match(compatCss, /max-width:\s*34em/);
  assert.match(compatCss, /#app\.learning-shell \.answer-block,[\s\S]*border-left:\s*2px solid var\(--color-brand\)/);
  assert.doesNotMatch(compatCss, /fonts\.googleapis|@import\s+url\(/);
});
