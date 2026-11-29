import { normalizeRetest } from "./retest-service.mjs";

const MASTERY_VALUES = new Set(["not_started", "mastered", "needs_practice", "not_known"]);

export function normalizeMastery(value, fallback = "not_started") {
  if (value === "forgot") return "not_known";
  if (value === "learning") return "needs_practice";
  return MASTERY_VALUES.has(value) ? value : fallback;
}

export function nowIso() {
  return new Date().toISOString();
}

export function asQuestionId(value) {
  const id = String(value ?? "").trim();
  if (!/^\d+$/.test(id) || Number(id) <= 0) throw new Error(`无效题目 ID：${id}`);
  return id;
}

function asState(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function readMastery(value) {
  const state = asState(value);
  const mastery = state.mastery || state.status || "not_started";
  return normalizeMastery(mastery);
}

function readFavorite(value) {
  const state = asState(value);
  return state.favorite === true || state.is_favorite === true || state.favorited_at != null;
}

function readBlocked(value) {
  const state = asState(value);
  return typeof state.blocked === "boolean" ? state.blocked : typeof state.is_blocked === "boolean" ? state.is_blocked : undefined;
}

function readUpdatedAt(value) {
  const state = asState(value);
  return state.updated_at || state.updatedAt || null;
}

function parsedTimestamp(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!text) return null;
  const numeric = Number(text);
  const parsed = Number.isFinite(numeric) ? numeric : Date.parse(text);
  return Number.isFinite(parsed) && Math.abs(parsed) <= 8640000000000000 ? parsed : null;
}

function timestamp(value) {
  return parsedTimestamp(value) ?? 0;
}

function isoTimestamp(value, fallback) {
  const at = parsedTimestamp(value);
  return at == null ? fallback : new Date(at).toISOString();
}

export function normalizeLocalState(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const progress = source.progress && typeof source.progress === "object" && !Array.isArray(source.progress)
    ? source.progress
    : {};
  const favorites = Array.isArray(source.favorites)
    ? [...new Set(source.favorites.map(String))]
    : [];
  const picked = Array.isArray(source.picked)
    ? [...new Set(source.picked.map(String))]
    : [];
  const normalizedProgress = {};
  for (const [id, rawValue] of Object.entries(progress)) {
    const item = asState(rawValue);
    const legacyForgot = item.mastery === "forgot" || (item.mastery === "learning" && item.legacy_mastery === "forgot");
    normalizedProgress[String(id)] = {
      ...item,
      mastery: legacyForgot ? "not_known" : normalizeMastery(item.mastery),
      error_prone: item.error_prone === true || legacyForgot,
      ...(legacyForgot ? { legacy_mastery: "forgot" } : {}),
    };
  }
  return {
    format: "daguan-local-state",
    version: 3,
    revision: Math.max(0, Math.floor(Number(source.revision) || 0)),
    progress: normalizedProgress,
    retest: normalizeRetest(source.retest),
    annotations: source.annotations && typeof source.annotations === "object" && !Array.isArray(source.annotations) ? { ...source.annotations } : {},
    favorites,
    picked,
    last_study: source.last_study && typeof source.last_study === "object" ? { ...source.last_study } : null,
    local_activity: source.local_activity && typeof source.local_activity === "object" ? { ...source.local_activity } : {},
    remote_activity: source.remote_activity && typeof source.remote_activity === "object" ? { ...source.remote_activity } : null,
    remote_last_study: source.remote_last_study && typeof source.remote_last_study === "object" ? { ...source.remote_last_study } : null,
    remote_seeded_at: source.remote_seeded_at || null,
    pending_unknown_states: source.pending_unknown_states && typeof source.pending_unknown_states === "object" ? { ...source.pending_unknown_states } : {},
    pending_remote_operations: Array.isArray(source.pending_remote_operations) ? [...source.pending_remote_operations] : [],
    updated_at: source.updated_at || null,
  };
}

// Migration imports learning records only; sync queues and seeding metadata belong
// to this installation. Empty or missing backup fields must never clear them.
export function mergeMigratedState(currentValue, incomingValue) {
  const current = normalizeLocalState(currentValue);
  const incoming = normalizeLocalState(incomingValue);
  const mergeRecord = (existing, imported) => {
    if (!imported) return existing;
    if (!existing) return { ...imported };
    const importedAt = parsedTimestamp(imported.updated_at || imported.updatedAt);
    const existingAt = parsedTimestamp(existing.updated_at || existing.updatedAt);
    return importedAt != null && existingAt != null && importedAt > existingAt
      ? { ...existing, ...imported } : existing;
  };
  const mergeMap = (existing, imported) => {
    const result = { ...existing };
    for (const [id, record] of Object.entries(imported)) {
      if (record && typeof record === 'object' && !Array.isArray(record)) {
        result[id] = mergeRecord(result[id], record);
      }
    }
    return result;
  };
  return {
    ...current,
    progress: mergeMap(current.progress, incoming.progress),
    annotations: mergeMap(current.annotations, incoming.annotations),
    favorites: [...new Set([...current.favorites, ...incoming.favorites])],
    picked: [...new Set([...current.picked, ...incoming.picked])],
    last_study: mergeRecord(current.last_study, incoming.last_study),
  };
}

export function normalizeRemoteStates(entries) {
  const source = Array.isArray(entries)
    ? entries
    : entries && typeof entries === "object"
      ? Object.entries(entries).map(([question_id, value]) => ({ question_id, ...asState(value) }))
      : [];
  const byId = new Map();
  for (const entryValue of source) {
    const entry = asState(entryValue);
    const rawId = entry.question_id ?? entry.questionId ?? entry.id;
    if (rawId == null) continue;
    let questionId;
    try {
      questionId = asQuestionId(rawId);
    } catch {
      continue;
    }
    const nested = asState(entry.user_state || entry.state || entry);
    const blocked = readBlocked(nested);
    byId.set(questionId, {
      question_id: questionId,
      mastery: readMastery(nested),
      favorite: readFavorite(nested),
      ...(blocked === undefined ? {} : { blocked }),
      favorited_at: nested.favorited_at || null,
      updated_at: readUpdatedAt(nested),
    });
  }
  return [...byId.values()].sort((a, b) => Number(a.question_id) - Number(b.question_id));
}

export function unwrapPageItems(payload) {
  const body = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.items)) return body.items;
  if (Array.isArray(body?.results)) return body.results;
  if (Array.isArray(body?.states)) return body.states;
  if (body?.states && typeof body.states === "object") return body.states;
  if (body?.items && typeof body.items === "object") return body.items;
  return [];
}

export function pageTotal(payload) {
  const body = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  const value = Number(body?.total ?? body?.count ?? payload?.total);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

// 官网 POST /api/questions/user/last_study 的契约（取自官网前端 persistLastStudy）：
//   { category_id, last_page, last_question_id?, chapter_id?, scope? }
// 其中 category_id 与 last_page 为必填，题号字段名是 last_question_id；
// 本地 last_study 用的是 question_id 且没有 last_page，直接透传会被官网判为 validation_error。
export function localLastStudyToRemote(value) {
  const source = asState(value);
  const categoryId = Number(source.category_id ?? source.categoryId);
  if (!Number.isFinite(categoryId) || categoryId <= 0) return null;
  const questionId = Number(source.last_question_id ?? source.question_id ?? source.questionId);
  const lastPage = Number(source.last_page ?? source.lastPage);
  return {
    category_id: Math.trunc(categoryId),
    last_page: Number.isFinite(lastPage) && lastPage > 0 ? Math.trunc(lastPage) : 1,
    ...(Number.isFinite(questionId) && questionId > 0 ? { last_question_id: Math.trunc(questionId) } : {}),
  };
}

// 官网读回来的形态是 { has_record, category_id, category_name, category_full_path,
// last_page, last_question_id, updated_at }，缺 question_id，本地界面无法直接续学，
// 因此统一归一成 { category_id, question_id, last_page?, updated_at }。
export function remoteLastStudyToLocal(value) {
  const source = asState(value);
  if (source.has_record === false) return null;
  const categoryId = source.category_id ?? source.categoryId;
  const questionId = source.last_question_id ?? source.question_id ?? source.questionId;
  if (categoryId == null || questionId == null) return null;
  const lastPage = Number(source.last_page ?? source.lastPage);
  return {
    category_id: String(categoryId),
    question_id: String(questionId),
    ...(Number.isFinite(lastPage) && lastPage > 0 ? { last_page: Math.trunc(lastPage) } : {}),
    updated_at: source.updated_at || source.updatedAt || null,
  };
}

export function localToRemoteDocument(localState) {
  const states = {};
  const progress = localState?.progress && typeof localState.progress === "object" ? localState.progress : {};
  const favorites = new Set((Array.isArray(localState?.favorites) ? localState.favorites : []).map(String));
  for (const [idValue, value] of Object.entries(progress)) {
    let id;
    try { id = asQuestionId(idValue); } catch { continue; }
    const state = asState(value);
    const mastery = state.mastery === "learning" && state.legacy_mastery === "forgot" ? "not_known" : normalizeMastery(state.mastery);
    const favorite = favorites.has(id);
    const blocked = readBlocked(state);
    if (mastery === "not_started" && !favorite && blocked === undefined && state.mastery_updated_at == null) continue;
    states[id] = {
      mastery,
      favorite,
      ...(blocked === undefined ? {} : { blocked }),
      updated_at: isoTimestamp(state.updated_at, nowIso()),
    };
  }
  for (const idValue of favorites) {
    let id;
    try { id = asQuestionId(idValue); } catch { continue; }
    if (!states[id]) states[id] = { mastery: "not_started", favorite: true, updated_at: nowIso() };
  }
  return {
    format: "daguan-local-progress",
    version: 1,
    exported_at: nowIso(),
    states,
  };
}

export function localToAndroidDocument(localState) {
  const progress = localState?.progress && typeof localState.progress === "object" ? localState.progress : {};
  const favorites = new Set((Array.isArray(localState?.favorites) ? localState.favorites : []).map(String));
  const states = {};
  for (const [idValue, value] of Object.entries(progress)) {
    let id;
    try { id = asQuestionId(idValue); } catch { continue; }
    const state = asState(value);
    const mastery = state.mastery === "learning" && state.legacy_mastery === "forgot" ? "not_known" : normalizeMastery(state.mastery);
    const favorite = favorites.has(id);
    const blocked = readBlocked(state);
    if (mastery === "not_started" && !favorite && blocked !== true) continue;
    states[id] = {
      mastery,
      favorite,
      ...(blocked === undefined ? {} : { blocked }),
      updatedAt: isoTimestamp(state.updated_at, null),
    };
  }
  for (const id of favorites) {
    if (!states[id]) states[id] = { mastery: "not_started", favorite: true, updatedAt: null };
  }
  return {
    format: "daguan-android-progress",
    version: 2,
    updatedAt: nowIso(),
    states,
    events: [],
    lastStudy: null,
  };
}

export function remoteStatesDocument(entries, format = "daguan-browser-sync") {
  const states = normalizeRemoteStates(entries).map((entry) => ({
    question_id: entry.question_id,
    user_state: {
      mastery: entry.mastery,
      favorited_at: entry.favorite ? entry.favorited_at || entry.updated_at || nowIso() : null,
      ...(entry.blocked === undefined ? {} : { blocked: entry.blocked }),
      updated_at: entry.updated_at,
    },
  }));
  return {
    format,
    version: 1,
    exported_at: nowIso(),
    question_states: { total: states.length, states },
  };
}

function localEntry(local, id, favorites) {
  const progress = local.progress?.[id] && typeof local.progress[id] === "object" ? local.progress[id] : {};
  const favorite = favorites.has(id) || progress.favorite === true;
  const mastery = normalizeMastery(progress.mastery);
  const blocked = readBlocked(progress) === true;
  const masteryUpdatedAt = timestamp(progress.mastery_updated_at || progress.updated_at);
  const favoriteUpdatedAt = timestamp(progress.favorite_updated_at || progress.updated_at);
  return {
    mastery,
    favorite,
    blocked,
    masteryUpdatedAt,
    favoriteUpdatedAt,
    blockedUpdatedAt: timestamp(progress.blocked_updated_at),
    masteryExplicit: progress.mastery_updated_at != null,
    present: Boolean(Object.keys(progress).length || favorite),
  };
}

function remoteEntry(remote) {
  const updatedAt = timestamp(remote.updated_at);
  return {
    mastery: remote.mastery || "not_started",
    favorite: remote.favorite === true,
    blocked: remote.blocked,
    updatedAt,
  };
}

function localChange(questionId, field, value, remote, extra = {}) {
  return {
    questionId,
    field,
    value,
    remoteUpdatedAt: remote.updated_at || null,
    ...extra,
  };
}

export function buildReconcilePlan(localValue, remoteEntries, knownIds = null, options = {}) {
  const local = normalizeLocalState(localValue);
  const remote = normalizeRemoteStates(remoteEntries);
  const remoteById = new Map(remote.map((entry) => [entry.question_id, entry]));
  const localChanges = [];
  const remoteOperations = [];
  const conflicts = [];
  const unknownIds = [];
  const remoteAuthoritative = options.remoteAuthoritative === true;
  const forcedWinner = options.forceWinner === "local" || options.forceWinner === "remote" ? options.forceWinner : null;
  const favorites = new Set(local.favorites);
  const localIds = new Set([
    ...Object.keys(local.progress || {}).map(String),
    ...(local.favorites || []).map(String),
  ]);

  for (const remoteRaw of remote) {
    const id = remoteRaw.question_id;
    if (knownIds && !knownIds.has(id)) {
      unknownIds.push(id);
      continue;
    }
    const incoming = remoteEntry(remoteRaw);
    const current = localEntry(local, id, favorites);
    const hasLocalMeaningfulState = current.present && (current.mastery !== "not_started" || current.favorite || current.blocked);
    const masteryDiff = current.mastery !== incoming.mastery;
    const favoriteDiff = current.favorite !== incoming.favorite;
    const incomingBlocked = incoming.blocked === true;
    const blockedDiff = current.blocked !== incomingBlocked;
    if (!masteryDiff && !favoriteDiff && !blockedDiff) continue;

    if (remoteAuthoritative || forcedWinner === "remote") {
      if (masteryDiff) localChanges.push(localChange(id, "mastery", incoming.mastery, remoteRaw, { errorProne: incoming.mastery === "not_known" }));
      if (favoriteDiff) localChanges.push(localChange(id, "favorite", incoming.favorite, remoteRaw));
      if (blockedDiff && incoming.blocked !== undefined) localChanges.push(localChange(id, "blocked", incomingBlocked, remoteRaw));
      continue;
    }

    const localTime = Math.max(current.masteryUpdatedAt, current.favoriteUpdatedAt, current.blockedUpdatedAt);
    const remoteTime = incoming.updatedAt;
    if (hasLocalMeaningfulState && remoteTime > 0 && localTime > 0 && localTime !== remoteTime) {
      conflicts.push({
        questionId: id,
        local: { mastery: current.mastery, favorite: current.favorite, blocked: current.blocked, updatedAt: localTime },
        remote: { mastery: incoming.mastery, favorite: incoming.favorite, blocked: incoming.blocked, updatedAt: remoteTime, updatedAtIso: remoteRaw.updated_at || null },
        defaultWinner: localTime > remoteTime ? "local" : "remote",
      });
    }
    const winner = forcedWinner || (localTime > remoteTime && localTime > 0 ? "local" : "remote");
    const payload = {};
    if (winner === "local") {
      if (masteryDiff) payload.mastery = current.mastery;
      if (favoriteDiff) payload.is_favorite = current.favorite;
    } else {
      if (masteryDiff) localChanges.push(localChange(id, "mastery", incoming.mastery, remoteRaw, { errorProne: incoming.mastery === "not_known" }));
      if (favoriteDiff) localChanges.push(localChange(id, "favorite", incoming.favorite, remoteRaw));
    }
    if (blockedDiff) {
      if (winner === "local" || incoming.blocked === undefined) payload.blocked = current.blocked;
      else localChanges.push(localChange(id, "blocked", incomingBlocked, remoteRaw));
    }
    if (Object.keys(payload).length) remoteOperations.push({ questionId: id, payload });
  }

  for (const id of localIds) {
    if (knownIds && !knownIds.has(id)) {
      unknownIds.push(id);
      continue;
    }
    if (!remoteById.has(id)) {
      const current = localEntry(local, id, favorites);
      if (current.present && (current.mastery !== "not_started" || current.favorite || current.blocked || current.masteryExplicit)) {
        if (remoteAuthoritative || forcedWinner === "remote") {
          if (current.mastery !== "not_started") localChanges.push({ questionId: id, field: "mastery", value: "not_started", remoteUpdatedAt: null });
          if (current.favorite) localChanges.push({ questionId: id, field: "favorite", value: false, remoteUpdatedAt: null });
          if (current.blocked) localChanges.push({ questionId: id, field: "blocked", value: false, remoteUpdatedAt: null });
        } else {
          remoteOperations.push({ questionId: id, payload: { mastery: current.mastery, is_favorite: current.favorite, ...(current.blocked ? { blocked: true } : {}) } });
        }
      }
    }
  }

  const masteryChanges = { mastered: 0, needs_practice: 0, not_known: 0, not_started: 0 };
  const localMasteryChanges = { mastered: 0, needs_practice: 0, not_known: 0, not_started: 0 };
  let favoriteChanges = 0;
  const remoteQuestionIds = new Set();
  const localQuestionIds = new Set();
  for (const operation of remoteOperations) {
    remoteQuestionIds.add(String(operation.questionId));
    if (operation.payload.mastery) masteryChanges[operation.payload.mastery] += 1;
    if (Object.prototype.hasOwnProperty.call(operation.payload, "is_favorite")) favoriteChanges += 1;
  }
  for (const change of localChanges) {
    localQuestionIds.add(String(change.questionId));
    if (change.field !== "mastery") continue;
    const remoteValue = normalizeMastery(change.value);
    localMasteryChanges[remoteValue] += 1;
  }
  return {
    local: normalizeLocalState(local),
    remote: remoteStatesDocument(remote),
    localChanges,
    remoteOperations,
    conflicts,
    unknownIds: [...new Set(unknownIds)],
    summary: {
      remoteEntries: remote.length,
      localToRemote: remoteOperations.length,
      remoteToLocal: localChanges.length,
      localQuestionCount: remoteQuestionIds.size,
      remoteQuestionCount: localQuestionIds.size,
      conflictQuestionCount: new Set(conflicts.map((item) => String(item.questionId))).size,
      conflicts: conflicts.length,
      unknown: new Set(unknownIds).size,
      masteryChanges,
      localMasteryChanges,
      favoriteChanges,
    },
  };
}

export function applyLocalChanges(localValue, changes, metadata = {}) {
  const local = normalizeLocalState(localValue);
  for (const change of changes || []) {
    const id = String(change.questionId);
    const cur = local.progress[id] && typeof local.progress[id] === "object" ? { ...local.progress[id] } : {};
    if (change.field === "mastery") {
      cur.mastery = change.value;
      cur.seen = change.value !== "not_started" || cur.seen === true;
      cur.updated_at = Date.now();
      cur.mastery_updated_at = Date.now();
      cur.remote_updated_at = change.remoteUpdatedAt || null;
      delete cur.legacy_mastery;
      if (change.errorProne === true) cur.error_prone = true;
      local.progress[id] = cur;
    }
    if (change.field === "favorite") {
      cur.favorite = change.value === true;
      cur.favorite_updated_at = Date.now();
      local.progress[id] = cur;
      const favorites = new Set(local.favorites);
      if (cur.favorite) favorites.add(id);
      else favorites.delete(id);
      local.favorites = [...favorites].sort((a, b) => Number(a) - Number(b));
    }
    if (change.field === "blocked") {
      cur.blocked = change.value === true;
      cur.blocked_updated_at = Date.now();
      cur.updated_at = cur.blocked_updated_at;
      local.progress[id] = cur;
    }
  }
  if (metadata.remoteActivity) local.remote_activity = metadata.remoteActivity;
  if (metadata.remoteLastStudy) {
    local.remote_last_study = metadata.remoteLastStudy;
    const remoteAt = timestamp(metadata.remoteLastStudy.updated_at || metadata.remoteLastStudy.updatedAt);
    const localAt = timestamp(local.last_study?.updated_at || local.last_study?.updatedAt);
    if (!local.last_study || remoteAt >= localAt) local.last_study = { ...metadata.remoteLastStudy };
  }
  if (metadata.remoteSeededAt) local.remote_seeded_at = metadata.remoteSeededAt;
  local.updated_at = nowIso();
  return local;
}

export function buildPullMerge(localState, remoteEntries, knownIds = null) {
  const local = normalizeLocalState(localState);
  const favorites = new Set(local.favorites);
  const changes = [];
  const unknownIds = [];
  for (const remote of normalizeRemoteStates(remoteEntries)) {
    const id = remote.question_id;
    if (knownIds && !knownIds.has(id)) {
      unknownIds.push(id);
      continue;
    }
    const cur = local.progress[id] && typeof local.progress[id] === "object" ? local.progress[id] : {};
    const remoteTime = parsedTimestamp(remote.updated_at);
    const localTime = parsedTimestamp(cur.mastery_updated_at ?? cur.updated_at);
    const canUpdateMastery = localTime == null || (remoteTime != null && remoteTime >= localTime);
    const remoteAddsErrorFlag = remote.mastery === "not_known" && cur.error_prone !== true;
    if (remote.mastery !== "not_started" && canUpdateMastery && (cur.mastery !== remote.mastery || remoteAddsErrorFlag)) {
      local.progress[id] = {
        ...cur,
        mastery: remote.mastery,
        error_prone: remote.mastery === "not_known" ? true : cur.error_prone === true,
        seen: true,
        updated_at: Date.now(),
        mastery_updated_at: remote.updated_at || nowIso(),
        remote_updated_at: remote.updated_at || null,
      };
      delete local.progress[id].legacy_mastery;
      changes.push({ question_id: id, type: "mastery", value: local.progress[id].mastery });
    }
    const localBlockedTime = parsedTimestamp(cur.blocked_updated_at);
    if (remote.blocked !== undefined && remote.blocked !== (cur.blocked === true) &&
        (localBlockedTime == null || (remoteTime != null && remoteTime >= localBlockedTime))) {
      local.progress[id] = {
        ...(local.progress[id] || cur), blocked: remote.blocked,
        blocked_updated_at: remote.updated_at || nowIso(), updated_at: Date.now(),
      };
      changes.push({ question_id: id, type: "blocked", value: remote.blocked });
    }
    if (remote.favorite && !favorites.has(id)) {
      favorites.add(id);
      changes.push({ question_id: id, type: "favorite", value: true });
    }
  }
  local.favorites = [...favorites].sort((a, b) => Number(a) - Number(b));
  local.updated_at = nowIso();
  return { state: local, changes, unknownIds: [...new Set(unknownIds)] };
}

export function buildPushPlan(localState, remoteEntries, knownIds = null) {
  const remote = new Map(normalizeRemoteStates(remoteEntries).map((entry) => [entry.question_id, entry]));
  const document = localToRemoteDocument(localState);
  const operations = [];
  const unknownIds = [];
  for (const [id, incoming] of Object.entries(document.states)) {
    if (knownIds && !knownIds.has(id)) {
      unknownIds.push(id);
      continue;
    }
    const existing = remote.get(id) || { mastery: "not_started", favorite: false };
    const payload = {};
    if ((incoming.mastery !== "not_started" || localState?.progress?.[id]?.mastery_updated_at != null) &&
        incoming.mastery !== existing.mastery) payload.mastery = incoming.mastery;
    if (incoming.favorite && !existing.favorite) payload.is_favorite = true;
    if (incoming.blocked !== undefined && incoming.blocked !== (existing.blocked === true)) payload.blocked = incoming.blocked;
    if (Object.keys(payload).length) operations.push({ questionId: id, payload });
  }
  const masteryChanges = { mastered: 0, needs_practice: 0, not_known: 0, not_started: 0 };
  let favoriteAdds = 0;
  for (const operation of operations) {
    if (operation.payload.mastery) masteryChanges[operation.payload.mastery] += 1;
    if (operation.payload.is_favorite) favoriteAdds += 1;
  }
  return {
    document,
    operations,
    summary: {
      inputCount: Object.keys(document.states).length,
      changes: operations.length,
      unknown: unknownIds.length,
      unknownIds,
      masteryChanges,
      favoriteAdds,
      favoriteRemovals: 0,
    },
  };
}
