import { randomUUID } from "node:crypto";
import { buildPushPlan, localLastStudyToRemote, normalizeRemoteStates, pageTotal, remoteLastStudyToLocal, remoteStatesDocument, unwrapPageItems } from "./sync-format.mjs";

function unwrapData(payload) {
  return payload?.data && typeof payload.data === "object" ? payload.data : payload;
}

const DEFAULT_BASE_URL = "https://www.cxyonly.fans";
const QR_PATH = "/auth/wechat-qr/sessions";
const QR_LIFETIME = 5 * 60_000;
const QR_IMAGE_LIMIT = 256 * 1024;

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

export class CxyonlyClient {
  constructor({ store, baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch } = {}) {
    this.store = store;
    this.baseUrl = String(baseUrl).replace(/\/api\/?$/, "").replace(/\/$/, "");
    this.fetchImpl = fetchImpl;
    this.csrfToken = null;
    this.wechatQrSessions = new Map();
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
    const response = await this.fetchImpl(this.apiUrl(pathname), {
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
    const response = await this.fetchImpl(this.apiUrl("/auth/csrf"), {
      headers: { Accept: "application/json", Authorization: `Bearer ${integration.token}` },
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) return null;
    this.csrfToken = data?.data?.csrf_token || data?.csrf_token || null;
    return this.csrfToken;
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
    const response = await this.fetchImpl(this.apiUrl("/auth/login"), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) throw new Error(textOf(data) || `登录失败（HTTP ${response.status}）`);
    const token = tokenFrom(data);
    if (!token) throw new Error("登录成功响应中没有找到 Token，请检查大观园登录接口格式");
    return this.saveLogin(token, unwrapData(data)?.csrf_token);
  }

  async saveLogin(token, csrfToken) {
    const previous = await this.integration();
    const profile = await this.fetchImpl(this.apiUrl("/auth/me"), {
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
    });
    this.csrfToken = typeof csrfToken === "string" && csrfToken ? csrfToken : null;
    this.wechatQrSessions.clear();
    return { profile: safeProfile };
  }

  async wechatQrRequest(pathname, method) {
    const response = await this.fetchImpl(this.apiUrl(pathname), {
      method,
      headers: { Accept: "application/json", ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      ...(method === "POST" ? { body: "{}" } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const error = new Error(data ? textOf(data) : `微信扫码请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async wechatQrImage(value) {
    if (typeof value !== "string") throw new Error("官网未返回可用的微信二维码");
    const mimePattern = /^image\/(?:png|jpeg|gif|webp)$/i;
    if (value.length <= Math.ceil(QR_IMAGE_LIMIT * 4 / 3) + 24 &&
        /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)) return value;
    const url = new URL(value, this.baseUrl);
    const base = new URL(this.baseUrl);
    if (url.username || url.password || (url.origin !== base.origin &&
        !(url.protocol === "https:" && (url.hostname === "weixin.qq.com" || url.hostname.endsWith(".weixin.qq.com"))))) {
      throw new Error("官网返回的微信二维码链接无效");
    }
    const response = await this.fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    const mime = response.headers.get("content-type")?.split(";")[0];
    if (!response.ok || !mimePattern.test(mime || "") || !response.body ||
        Number(response.headers.get("content-length")) > QR_IMAGE_LIMIT) throw new Error("官网返回的微信二维码图片无效");
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > QR_IMAGE_LIMIT) throw new Error("微信二维码图片超过大小限制");
      chunks.push(chunk);
    }
    if (!size) throw new Error("官网返回的微信二维码图片为空");
    return `data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`;
  }

  async createWechatQrSession() {
    const now = Date.now();
    for (const [id, session] of this.wechatQrSessions) {
      if (session.expiresAt <= now) this.wechatQrSessions.delete(id);
    }
    const data = unwrapData(await this.wechatQrRequest(QR_PATH, "POST"));
    const remoteId = data.session_id ?? data.sessionId ?? data.id;
    if (typeof remoteId !== "string" || !remoteId || remoteId.length > 400) throw new Error("官网微信二维码会话无效");
    const image = data.qr_image_url ?? data.qrcode_url ?? data.qr_code_url ?? data.qrUrl ?? data.qr_url ?? data.qr_image ?? data.qr_code ?? data.qrcode;
    const qrUrl = await this.wechatQrImage(image);
    const expiry = Date.parse(data.expires_at ?? data.expiresAt);
    const ttl = Number(data.expires_in ?? data.expires_in_seconds);
    const expiresAt = Math.min(now + QR_LIFETIME, Number.isFinite(expiry) ? expiry : (ttl > 0 ? now + ttl * 1000 : Infinity));
    if (expiresAt <= now) throw new Error("微信二维码已过期，请重新获取");
    const sessionId = randomUUID();
    this.wechatQrSessions.set(sessionId, { remoteId, expiresAt, polling: null });
    return { sessionId, qrUrl, status: "pending", expiresAt: new Date(expiresAt).toISOString() };
  }

  async pollWechatQrSession(sessionId) {
    const session = this.wechatQrSessions.get(sessionId);
    if (!session || session.expiresAt <= Date.now()) {
      this.wechatQrSessions.delete(sessionId);
      return { sessionId, status: "expired" };
    }
    session.polling ??= (async () => {
      let payload;
      try {
        payload = await this.wechatQrRequest(`${QR_PATH}/${encodeURIComponent(session.remoteId)}`, "GET");
      } catch (error) {
        if (error.status !== 404 && error.status !== 410) throw error;
        this.wechatQrSessions.delete(sessionId);
        return { sessionId, status: "expired" };
      }
      if (this.wechatQrSessions.get(sessionId) !== session) return { sessionId, status: "expired" };
      const data = unwrapData(payload);
      const token = tokenFrom(payload);
      if (token) return { sessionId, status: "authenticated", ...(await this.saveLogin(token, data.csrf_token)) };
      const status = String(data.status ?? data.state ?? "").toLowerCase();
      if (["expired", "cancelled", "canceled", "rejected", "denied", "failed"].includes(status)) {
        this.wechatQrSessions.delete(sessionId);
        return { sessionId, status: status === "expired" ? status : "cancelled" };
      }
      return { sessionId, status: ["scanned", "confirming", "confirmed"].includes(status) ? "scanned" : "pending" };
    })().finally(() => { session.polling = null; });
    return session.polling;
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
