# 线上网站同步规范（每次 PR 必做）

## 1. 硬性要求

- **每次向 `main` 提交并合并功能、修复或题库 PR 时，必须同步更新线上网站服务**（除非维护者在当次对话中明确声明跳过线上同步）。
- 仅合入 GitHub `main` 不等于线上网站已生效：当线上工作区存在先行模块或本地改动时，`daguan-cxy-update.timer` 会按保护策略自动跳过，必须由执行本次 PR 的开发者 / AI 代理主动完成线上同步与验收。
- **未完成线上网站同步与健康核验前，本次 PR 任务视为未收工**。公开仓库文档、提交说明与 PR 描述中严禁写入私有域名、服务器公网 IP、SSH 密钥、预览密钥或官网 Token。

## 2. 线上运行拓扑与保护边界

- **连接入口**：通过维护机已配置的 `ssh sg`（用户 `ubuntu`）访问线上主机。
- **代码目录**：`/home/ubuntu/daguan-cxy-local`
- **系统服务**：
  - `daguan-cxy.service`：Node 本地服务与前端资源宿主（默认监听 `127.0.0.1:8080`）。
  - `daguan-cxy-auth.service`：前置访问与预览网关（转发至 `127.0.0.1:8080`）。
- **严禁破坏的三类线上资产**：
  1. **用户与运行数据（`data/`）**：`data/state.json`、`data/study-activity.json`、`data/visit-history.json`、`data/cxyonly-integration.json`、`data/ai-profiles.json` 等文件属于线上真实数据，严禁删除、清空或用开发机测试数据覆盖。
  2. **线上活动题库（`data/question-bank/`）**：线上通过 `data/question-bank/current.json` 指向 `data/question-bank/versions/<uuid>/` 提供服务（题量与已审解析独立于随包 `web/data/`），严禁直接删除版本目录或盲目回退为 `bundled` 覆盖线上题库。
  3. **线上先行未入库改动**：线上工作树可能包含尚未合入 `main` 的先行功能（如考场模式 `exam-*`、线上补充题卷等）。**严禁在未检查 `git status` 与 `git diff` 前执行 `git reset --hard`、`git checkout -- .` 或 `git clean -fd`**。

## 3. 每次 PR 合并后的标准同步步骤

### 第 1 步：同步前预检与备份

在线上仓库执行只读预检，确认当前分支、未提交改动、活动题库指针及核心数据文件哈希：

```bash
ssh sg 'cd /home/ubuntu/daguan-cxy-local && \
  git status --short --branch && \
  sha256sum data/state.json data/question-bank/current.json && \
  cat data/question-bank/current.json'
```

若本次 PR 涉及的文件在线上已有本地改动，先将受影响工作区文件打包备份至 `/tmp/daguan-pre-sync-<时间戳>.tgz`（切勿放入仓库目录），以便异常时秒级回滚。

### 第 2 步：同步代码与静态资源

1. **线上工作区干净时**：
   ```bash
   ssh sg 'cd /home/ubuntu/daguan-cxy-local && git fetch origin main && git merge --ff-only origin/main'
   ```
2. **线上工作区存在先行改动时**：
   - 先 `git fetch origin main`，再用 `git apply --3way` / `git cherry-pick -n` 或定向合入方式将本次 PR 提交精确合并到线上工作树，**完整保留线上独有路由、脚本引用、样式及 Service Worker `SHELL` 列表项**。
   - 若本次 PR 修改了前端 JS / CSS / HTML，确认线上 `web/index.html`、`web/legacy.html` 引用参数与 `web/service-worker.js` 的 `CACHE = "daguan-shell-v..."` 已同步递增，防止线上访客命中旧缓存。

### 第 3 步：同步题库变更（仅当 PR 涉及题库数据或索引规则时）

若本次 PR 新增或修改了 `web/data/local_question_banks/*.json`、`shared/local-question-banks.mjs`、`official-mock-orders.json`、`native-solutions.json` 或搜索索引构建逻辑：

1. 不能只更新 `web/data/`（线上激活了 `current.json` 时优先读取 `data/question-bank/versions/<activeId>/`）。
2. 须以当前 `activeId` 版本目录为基底创建新的临时版本目录，合入最新补充题库、题序与搜索索引（`exam_index.json`、`search_v2.json`），校验题数与唯一题号无误后，原子替换 `data/question-bank/current.json` 指向新版本 UUID。

### 第 4 步：重启服务与线上核验

```bash
ssh sg 'sudo systemctl restart daguan-cxy.service && \
  systemctl is-active daguan-cxy.service daguan-cxy-auth.service && \
  curl -fsS http://127.0.0.1:8080/api/health && echo && \
  curl -fsS http://127.0.0.1:8080/api/question-bank/status && echo && \
  sha256sum /home/ubuntu/daguan-cxy-local/data/state.json'
```

核验通过标准：

- `daguan-cxy.service` 与 `daguan-cxy-auth.service` 均为 `active`；
- `/api/health` 返回 `{"ok":true,...}`；
- `/api/question-bank/status` 的 `activeId` 与 `total` 正常（未意外退回旧版题库）；
- `data/state.json` 未被清空或异常改写；
- 若本次涉及前端 UI 或新 API 路由，验证新接口与页面资源在线上实际返回最新内容且无脚本报错；完成后清理本次产生的 `/tmp/` 临时补丁或中间目录。

## 4. 收工汇报必填项

每次 PR 合并收工时，向维护者汇报须同时包含：

1. GitHub PR 编号与合入 `main` 的 commit SHA；
2. 线上网站同步方式（快进更新 / 保留先行改动的定向合入 / 活动题库版本更新）；
3. 线上 `daguan-cxy.service` 运行状态、`/api/health` 与 `/api/question-bank/status` 实测结果，以及 `data/state.json` 完整性确认。
