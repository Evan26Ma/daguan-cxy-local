import { shiftDay, studyDay } from "./study-activity.mjs";

const RETEST_INTERVALS = {
  not_known: [1, 3, 7],
  needs_practice: [2, 5, 10],
};
const CLOSED_PHASES = new Set(["removed", "graduated"]);
export const CONFIRMATION_DAYS = [1, 3, 7];
export const DEFAULT_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Hong_Kong";
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function normalizeEntry(value, includeUndo = true) {
  const raw = asObject(value);
  const phase = raw.phase;
  const active = Object.hasOwn(RETEST_INTERVALS, phase) || phase === "confirmation";
  const dueDay = asDay(raw.dueDay);
  if ((!active && !CLOSED_PHASES.has(phase)) || (active && !dueDay)) return null;
  const count = Math.max(0, Math.min(100000, Math.floor(Number(raw.count) || 0)));
  const step = Math.max(-1, Math.min(2, Math.floor(Number(raw.step ?? -1) || 0)));
  const item = { phase, dueDay: active ? dueDay : null, step, count, lastReviewedDay: asDay(raw.lastReviewedDay) };
  if (includeUndo) {
    const undo = asObject(raw.undo);
    const before = normalizeEntry(undo.before, false);
    const day = asDay(undo.day);
    if (before && day) {
      item.undo = {
        before, day,
        mastery: ["not_started", "not_known", "needs_practice", "mastered"].includes(undo.mastery) ? undo.mastery : "not_started",
        errorProne: undo.errorProne === true,
      };
    }
  }
  return item;
}

export function normalizeRetest(value) {
  const raw = asObject(value);
  const confirmationDays = CONFIRMATION_DAYS.includes(raw.confirmationDays) ? raw.confirmationDays : 1;
  const entries = {};
  for (const [id, value] of Object.entries(asObject(raw.entries))) {
    if (!/^\d+$/.test(id)) continue;
    const entry = normalizeEntry(value);
    if (entry) entries[id] = entry;
  }
  return { confirmationDays, entries };
}

function asTimestamp(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  const time = Number.isFinite(number) ? number : Date.parse(value);
  return Number.isFinite(time) && Math.abs(time) < 8640000000000000 ? time : null;
}

function initialEntry(phase, day) {
  return { phase, dueDay: shiftDay(day, 1), step: -1, count: 0, lastReviewedDay: null };
}

function fromPriorProgress(progress, today, timeZone) {
  const mastery = progress?.mastery;
  if (!Object.hasOwn(RETEST_INTERVALS, mastery)) return null;
  const at = asTimestamp(progress.mastery_updated_at ?? progress.updated_at);
  return initialEntry(mastery, at == null ? shiftDay(today, -1) : studyDay(at, timeZone));
}

function scheduleNext(before, mastery, day, confirmationDays) {
  const next = { ...before, count: before.count + 1, lastReviewedDay: day };
  if (mastery === "mastered") {
    return before.phase === "confirmation"
      ? { ...next, phase: "graduated", dueDay: null, step: -1 }
      : { ...next, phase: "confirmation", dueDay: shiftDay(day, confirmationDays), step: -1 };
  }
  const intervals = RETEST_INTERVALS[mastery];
  const step = before.phase === mastery ? Math.min(before.step + 1, intervals.length - 1) : 0;
  return { ...next, phase: mastery, dueDay: shiftDay(day, intervals[step]), step };
}

// Called inside the same revisioned write as the progress update.
export function updateRetest(state, questionId, {
  mastery, blocked = false, action, now = Date.now(), timeZone = DEFAULT_TIME_ZONE,
} = {}) {
  const retest = normalizeRetest(state.retest);
  if (mastery == null && action == null) return { retest };
  if (action != null && action !== "undo" && action !== "remove") throw fail("复测操作无效");
  const id = String(questionId);
  const today = studyDay(now, timeZone);
  const previousProgress = state.progress?.[id] || {};
  const existing = retest.entries[id] || fromPriorProgress(previousProgress, today, timeZone);
  const undo = existing?.undo?.day === today ? existing.undo : null;
  if (action === "undo") {
    if (!undo) throw fail("今天没有可以撤销的复测评价", 409);
    retest.entries[id] = undo.before;
    return { retest, restore: { mastery: undo.mastery, error_prone: undo.errorProne } };
  }
  if (action === "remove" || mastery === "not_started") {
    if (existing) retest.entries[id] = {
      ...existing, phase: "removed", dueDay: null,
      ...(action === "remove" ? { undo: undefined } : {}),
    };
    return { retest };
  }
  if (blocked) return { retest };

  const prior = undo?.before || existing;
  if (!prior || CLOSED_PHASES.has(prior.phase)) {
    if (Object.hasOwn(RETEST_INTERVALS, mastery)) retest.entries[id] = initialEntry(mastery, today);
    return { retest };
  }
  if (prior.dueDay > today) {
    retest.entries[id] = prior;
    return { retest };
  }
  const { undo: ignoredUndo, ...before } = prior;
  retest.entries[id] = {
    ...scheduleNext(before, mastery, today, retest.confirmationDays),
    undo: undo || {
      before, day: today, mastery: previousProgress.mastery || "not_started",
      errorProne: previousProgress.error_prone === true,
    },
  };
  return { retest };
}

export function summarizeRetest(state, { now = Date.now(), timeZone = DEFAULT_TIME_ZONE } = {}) {
  const { confirmationDays, entries } = normalizeRetest(state.retest);
  const today = studyDay(now, timeZone);
  const due = [];
  const planned = [];
  const completed = [];
  for (const id of new Set([...Object.keys(entries), ...Object.keys(state.progress || {})])) {
    if (!/^\d+$/.test(id)) continue;
    const progress = state.progress?.[id];
    const entry = entries[id] || fromPriorProgress(progress, today, timeZone);
    if (!entry) continue;
    const { undo, ...schedule } = entry;
    const row = { id, ...schedule, updatedAt: progress?.mastery_updated_at || progress?.updated_at || null, canUndo: undo?.day === today };
    if (entry.lastReviewedDay === today) completed.push(row);
    if (CLOSED_PHASES.has(entry.phase) || progress?.blocked === true) continue;
    (entry.dueDay <= today ? due : planned).push(row);
  }
  return { today, confirmationDays, due, planned, completed };
}

export function setRetestConfirmation(value, days) {
  if (!CONFIRMATION_DAYS.includes(days)) throw fail("掌握确认间隔必须为 1、3 或 7 天");
  return { ...normalizeRetest(value), confirmationDays: days };
}
