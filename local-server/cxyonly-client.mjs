import { buildPushPlan, localLastStudyToRemote, normalizeRemoteStates, pageTotal, remoteLastStudyToLocal, remoteStatesDocument, unwrapPageItems } from "./sync-format.mjs";

function unwrapData(payload) {
  return payload?.data && typeof payload.data === "object" ? payload.data : payload;
}

const DEFAULT_BASE_URL = "https://www.cxyonly.fans";

function textOf(payload) {
  return payload?.detail || payload?.message || payload?.error || payload?.msg || "请求失败";
}

function tokenFrom(payload) {
  return payload?.token || payload?.access_token || payload?.accessToken || payload?.data?.token || payload?.data?.access_token || payload?.data?.accessToken || payload?.data?.data?.token || payload?.data?.data?.access_token || null;
}

function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/(token|password|passwd|secret|authorization|cookie)/i.test(key))
    .map(([key, entry]) => [key, redactSecrets(entry)]));
}

const QR_ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const QR_MAX_IMAGE_BYTES = 512 * 1024;
const QR_MAX_SESSIONS = 20;

export class CxyonlyClient {
  constructor({ store, baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
    this.store = store;
    this.baseUrl = String(baseUrl).replace(/\/api\/?$/, "").replace(/\/$/, "");
    this.fetchImpl = fetchImpl;
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || 20_000);
    this.csrfToken = null;
    this.qrSessions = new Map();
  }

  async fetchWithDiagnostics(url, options = {}) {
    const signal = options.signal || AbortSignal.timeout(this.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...options, signal });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.cause?.name === "TimeoutError") {
        const wrapped = new Error(`连接大观园官网超时（${Math.round(this.timeoutMs / 1000)} 秒）：${url}`);
        wrapped.cause = error;
        throw wrapped;
      }
      const reason = error?.cause?.code || error?.cause?.message;
      if (reason && !String(error?.message || "").includes(String(reason))) {
        const wrapped = new Error(`${error.message}（${reason}）`);
        wrapped.cause = error;
        throw wrapped;
      }
      throw error;
    }
  }

  apiUrl(pathname) {
    const path = String(pathname).startsWith("/api/") ? String(pathname) : `/api${String(pathname).startsWith("/") ? pathname : `/${pathname}`}`;
    return `${this.baseUrl}${path}`;
  }

  async integration() { return this.store.readIntegration(); }

  async request(pathname, options = {}, retryCsrf = true) {
    const integration = await this.integration();
    if (!integration?.token) throw new Error("尚未配置大观园登录，请先完成配置向导");
    const method = String(options.method || "GET").toUpperCase();
    const mutating = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (mutating && !this.csrfToken) await this.refreshCsrf();
    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${integration.token}`,
      ...(this.csrfToken ? { "X-CSRF-Token": this.csrfToken } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    };
    const response = await this.fetchWithDiagnostics(this.apiUrl(pathname), {
      ...options,
      headers,
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
      const error = new Error(`${pathname}: ${textOf(data) || `HTTP ${response.status}`}`);
      error.status = response.status;
      if (response.status === 401) error.code = "AUTH_EXPIRED";
      if (response.status === 403 && retryCsrf && /csrf/i.test(error.message)) {
        this.csrfToken = null;
        await this.refreshCsrf();
        return this.request(pathname, options, false);
      }
      throw error;
    }
    return data;
  }

  async refreshCsrf() {
    const integration = await this.integration();
    if (!integration?.token) return null;
    const response = await this.fetchWithDiagnostics(this.apiUrl("/auth/csrf"), {
      headers: { Accept: "application/json", Authorization: `Bearer ${integration.token}` },
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) return null;
    this.csrfToken = data?.data?.csrf_token || data?.csrf_token || null;
    return this.csrfToken;
  }

  async saveTokenFromAuthResponse(data) {
    const token = tokenFrom(data);
    if (!token) throw new Error("登录成功响应中没有找到 Token，请检查大观园登录接口格式");
    const previous = await this.integration();
    const profile = await this.fetchWithDiagnostics(this.apiUrl("/auth/me"), {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    });
    const profileText = await profile.text();
    let profileData = null;
    try { profileData = profileText ? JSON.parse(profileText) : null; } catch { profileData = null; }
    if (!profile.ok) throw new Error(textOf(profileData) || "Token 校验失败");
    const safeProfile = redactSecrets(profileData?.user || profileData?.data || profileData);
    await this.store.writeIntegration({
      format: "daguan-cxyonly-integration",
      version: 1,
      base_url: this.baseUrl,
      token,
      profile: safeProfile,
      logged_in_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...(previous?.last_pull_at ? { last_pull_at: previous.last_pull_at } : {}),
      ...(previous?.last_push_at ? { last_push_at: previous.last_push_at } : {}),
      ...(previous?.last_reconcile_at ? { last_reconcile_at: previous.last_reconcile_at } : {}),
    });
    const unwrapped = unwrapData(data);
    this.csrfToken = typeof unwrapped?.csrf_token === "string" && unwrapped.csrf_token
      ? unwrapped.csrf_token
      : (typeof data?.csrf_token === "string" && data.csrf_token ? data.csrf_token : null);
    return { profile: safeProfile };
  }

  pruneQrSessions() {
    const now = Date.now();
    for (const [id, entry] of this.qrSessions) {
      if (now >= entry.expiresAt) this.qrSessions.delete(id);
    }
    while (this.qrSessions.size >= QR_MAX_SESSIONS) {
      const oldest = this.qrSessions.keys().next().value;
      if (!oldest) break;
      this.qrSessions.delete(oldest);
    }
  }

  trustedQrImageUrl(rawUrl) {
    let parsed;
    try { parsed = new URL(String(rawUrl || ""), `${this.baseUrl}/`); }
    catch { throw new Error("官网返回的二维码地址无效"); }
    if (parsed.username || parsed.password) throw new Error("二维码地址包含非法凭据");
    let baseOrigin = "";
    try { baseOrigin = new URL(this.baseUrl).origin; } catch {}
    if (baseOrigin && parsed.origin === baseOrigin) return parsed.href;
    const host = parsed.hostname.toLowerCase();
    const trustedHost = host === "mp.weixin.qq.com"
      || host.endsWith(".weixin.qq.com")
      || host === "cxyonly.fans"
      || host.endsWith(".cxyonly.fans");
    if (parsed.protocol !== "https:" || !trustedHost) {
      throw new Error(`不受信任的二维码图片来源：${parsed.origin}`);
    }
    return parsed.href;
  }

  async fetchQrImageDataUrl(rawUrl) {
    const target = this.trustedQrImageUrl(rawUrl);
    const response = await this.fetchWithDiagnostics(target, { redirect: "error" });
    if (!response.ok) throw new Error(`获取官方微信二维码失败（HTTP ${response.status}）`);
    const rawMime = String(response.headers?.get?.("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    if (!QR_ALLOWED_MIMES.has(mime)) throw new Error(`官方二维码返回了不支持的图片类型：${rawMime || "未知"}`);
    if (Number(response.headers?.get?.("content-length")) > QR_MAX_IMAGE_BYTES) throw new Error("官方二维码图片大小异常");
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body || []) {
      length += chunk.byteLength;
      if (length > QR_MAX_IMAGE_BYTES) throw new Error("官方二维码图片大小异常");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (!bytes.length || bytes.length > QR_MAX_IMAGE_BYTES) throw new Error("官方二维码图片大小异常");
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }

  async createQrSession() {
    this.pruneQrSessions();
    const response = await this.fetchWithDiagnostics(this.apiUrl("/auth/wechat-qr/sessions"), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (!response.ok) {
      const error = new Error(textOf(payload) || `无法创建微信扫码会话（HTTP ${response.status}）`);
      error.status = response.status;
      throw error;
    }
    const session = unwrapData(payload);
    const sessionId = String(session?.session_id || "").trim();
    const pollToken = String(session?.poll_token || "").trim();
    const qrImageUrl = String(session?.qr_image_url || "").trim();
    const expiresAt = Date.parse(session?.expires_at || "");
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(sessionId) || !pollToken || !qrImageUrl || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new Error("官网返回的扫码会话格式无效或已过期");
    }
    const qrImageDataUrl = await this.fetchQrImageDataUrl(qrImageUrl);
    const pollIntervalMs = Math.max(800, Math.min(10_000, Number(session?.poll_interval_ms) || 1500));
    this.qrSessions.set(sessionId, { sessionId, pollToken, expiresAt, pollIntervalMs, consuming: null });
    return {
      sessionId,
      qrImageDataUrl,
      expiresAt: new Date(expiresAt).toISOString(),
      pollIntervalMs,
    };
  }

  async pollQrSession(sessionId) {
    const id = String(sessionId || "").trim();
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(id)) {
      const error = new Error("扫码会话 ID 无效");
      error.status = 400;
      throw error;
    }
    const entry = this.qrSessions.get(id);
    if (!entry || Date.now() >= entry.expiresAt) {
      this.qrSessions.delete(id);
      return { status: "expired" };
    }
    if (entry.consuming) return entry.consuming;
    const response = await this.fetchWithDiagnostics(this.apiUrl(`/auth/wechat-qr/sessions/${encodeURIComponent(id)}`), {
      headers: { Accept: "application/json", "X-WeChat-QR-Poll-Token": entry.pollToken },
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (response.status === 404 || response.status === 410) {
      this.qrSessions.delete(id);
      return { status: "expired" };
    }
    if (!response.ok) {
      const error = new Error(textOf(payload) || `查询扫码状态失败（HTTP ${response.status}）`);
      error.status = response.status;
      throw error;
    }
    const data = unwrapData(payload);
    if (data?.status === "expired") {
      this.qrSessions.delete(id);
      return { status: "expired" };
    }
    if (data?.status === "scanned") {
      entry.consuming = (async () => {
        const consumeResponse = await this.fetchWithDiagnostics(this.apiUrl(`/auth/wechat-qr/sessions/${encodeURIComponent(id)}/consume`), {
          method: "POST",
          headers: { Accept: "application/json", "X-WeChat-QR-Poll-Token": entry.pollToken },
        });
        const consumeText = await consumeResponse.text();
        let consumePayload = null;
        try { consumePayload = consumeText ? JSON.parse(consumeText) : null; } catch { consumePayload = null; }
        if (!consumeResponse.ok) {
          const error = new Error(textOf(consumePayload) || `确认扫码登录失败（HTTP ${consumeResponse.status}）`);
          error.status = consumeResponse.status;
          throw error;
        }
        const saved = await this.saveTokenFromAuthResponse(consumePayload);
        this.qrSessions.delete(id);
        return { status: "authenticated", profile: saved.profile };
      })();
      try {
        return await entry.consuming;
      } catch (error) {
        entry.consuming = null;
        throw error;
      }
    }
    return {
      status: String(data?.status || "pending"),
      expiresAt: data?.expires_at || new Date(entry.expiresAt).toISOString(),
    };
  }

  async login(credentials = {}) {
    const payload = credentials.payload && typeof credentials.payload === "object"
      ? credentials.payload
      : credentials.code
        ? { verification_code: String(credentials.code).trim(), login_mode: "new" }
        : Object.fromEntries(Object.entries({
            username: credentials.username,
            password: credentials.password,
          }).filter(([, value]) => value != null && String(value) !== ""));
    if (!Object.keys(payload).length) throw new Error("请输入登录码或账号信息");
    const response = await this.fetchWithDiagnostics(this.apiUrl("/auth/login"), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) throw new Error(textOf(data) || `登录失败（HTTP ${response.status}）`);
    return this.saveTokenFromAuthResponse(data);
  }

  async status() {
    const integration = await this.integration();
    if (!integration?.token) return { configured: false, authenticated: false };
    try {
      const data = await this.request("/auth/me");
      return { configured: true, authenticated: true, profile: redactSecrets(data?.data || data), lastPullAt: integration.last_pull_at || null, lastPushAt: integration.last_push_at || null };
    } catch (error) {
      return { configured: true, authenticated: false, error: error.message, code: error.code || null };
    }
  }

  async fetchStates() {
    let payload;
    try {
      payload = await this.request("/api/questions/mastery-map");
      const direct = normalizeRemoteStates(unwrapPageItems(payload));
      if (direct.length) return direct;
    } catch (error) {
      if (error.code === "AUTH_EXPIRED") throw error;
    }
    const items = [];
    const perPage = 200;
    for (let page = 1; page <= 200; page += 1) {
      const response = await this.request(`/api/questions?page=${page}&per_page=${perPage}`);
      const batch = unwrapPageItems(response);
      items.push(...batch);
      const total = pageTotal(response);
      if (!batch.length || batch.length < perPage || (total != null && items.length >= total)) break;
    }
    const states = normalizeRemoteStates(items);
    if (!states.length) throw new Error("大观园接口没有返回可识别的掌握状态");
    return states;
  }

  async pullDocument() {
    const states = await this.fetchStates();
    return { states, document: remoteStatesDocument(states) };
  }

  async fetchActivityCalendar(limit = 400) {
    try {
      const payload = await this.request(`/api/user/activity_calendar?limit=${Math.max(1, Math.min(400, Number(limit) || 400))}`);
      return payload?.data || payload;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async fetchLastStudy() {
    try {
      const payload = await this.request("/api/questions/user/last_study");
      // 官网返回 last_question_id，本地界面要 question_id；这里统一归一成本地形状。
      return remoteLastStudyToLocal(unwrapData(payload));
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async saveLastStudy(value) {
    // 官网必填 category_id + last_page，题号字段名是 last_question_id；
    // 直接把本地 last_study 透传会得到 422 validation_error。
    const payload = localLastStudyToRemote(value);
    if (!payload) return null;
    try {
      const response = await this.request("/api/questions/user/last_study", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      return remoteLastStudyToLocal(unwrapData(response)) || payload;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async fetchRemoteSnapshot() {
    const [document, activity, lastStudy] = await Promise.all([
      this.pullDocument(),
      this.fetchActivityCalendar(),
      this.fetchLastStudy(),
    ]);
    return { ...document, activity, lastStudy };
  }

  async pushPreview(localState, knownIds = null) {
    const { states } = await this.pullDocument();
    return buildPushPlan(localState, states, knownIds);
  }

  async patchState(operation) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.request(`/api/questions/${operation.questionId}/state`, {
          method: "PATCH",
          body: JSON.stringify(operation.payload),
        });
      } catch (error) {
        lastError = error;
        if (attempt >= 3 || (error.status !== 429 && (!error.status || error.status < 500))) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 600));
      }
    }
    throw lastError;
  }
}
