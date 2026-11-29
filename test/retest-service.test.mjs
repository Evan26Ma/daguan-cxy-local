import assert from "node:assert/strict";
import test from "node:test";
import {
  setRetestConfirmation, summarizeRetest, updateRetest,
} from "../local-server/retest-service.mjs";
import {
  applyLocalChanges, buildPullMerge, buildPushPlan, buildReconcilePlan,
  localToRemoteDocument, normalizeLocalState, remoteStatesDocument,
} from "../local-server/sync-format.mjs";
import { serviceFixture } from "./runtime-fixture.mjs";

const timeZone = "Asia/Hong_Kong";
const at = day => Date.parse(`2026-10-${String(day).padStart(2, "0")}T09:00:00+08:00`);
const initial = () => normalizeLocalState({});

function apply(state, { mastery, action, blocked, now }) {
  const result = updateRetest(state, "17", { mastery, action, blocked, now, timeZone });
  const patch = result.restore || {
    ...(mastery ? { mastery, mastery_updated_at: now } : {}),
    ...(mastery === "not_known" ? { error_prone: true } : {}),
    ...(blocked == null ? {} : { blocked }),
  };
  return { ...state, progress: { ...state.progress, 17: { ...state.progress[17], ...patch } }, retest: result.retest };
}

test("第一次标记的次日由当地 04:00 划分，等待期间重标保持原排期", () => {
  const beforeCutoff = Date.parse("2026-10-02T03:59:59+08:00");
  const atCutoff = Date.parse("2026-10-02T04:00:00+08:00");
  const state = apply(initial(), { mastery: "needs_practice", now: beforeCutoff });
  assert.equal(state.retest.entries[17].dueDay, "2026-10-02");
  assert.equal(summarizeRetest(state, { now: beforeCutoff, timeZone }).due.length, 0);
  assert.equal(summarizeRetest(state, { now: atCutoff, timeZone }).due.length, 1);
  assert.deepEqual(apply(state, { mastery: "needs_practice", now: beforeCutoff }).retest, state.retest);
  assert.equal(apply(initial(), { mastery: "not_known", now: atCutoff }).retest.entries[17].dueDay, "2026-10-03");
});

for (const [mastery, days, dates] of [
  ["not_known", [2, 3, 6, 14], ["2026-10-03", "2026-10-06", "2026-10-13", "2026-10-21"]],
  ["needs_practice", [2, 4, 9, 19], ["2026-10-04", "2026-10-09", "2026-10-19", "2026-10-29"]],
]) {
  test(`复测间隔按阶段递进，最后一档重复，包含逾期作答（${mastery}）`, () => {
    let state = apply(initial(), { mastery, now: at(1) });
    for (const [index, day] of days.entries()) {
      state = apply(state, { mastery, now: at(day) });
      const entry = state.retest.entries[17];
      assert.equal(entry.count, index + 1);
      assert.equal(entry.dueDay, dates[index]);
      assert.equal(summarizeRetest(state, { now: at(day), timeZone }).completed.length, 1);
    }
  });
}

test("改评根据同一天首次复测前状态重算，撤销恢复原评价和次数", () => {
  const start = apply(initial(), { mastery: "needs_practice", now: at(1) });
  let state = apply(start, { mastery: "not_known", now: at(2) });
  state = apply(state, { mastery: "needs_practice", now: at(2) });
  assert.equal(state.retest.entries[17].dueDay, "2026-10-04");
  assert.equal(state.retest.entries[17].count, 1);
  assert.equal(summarizeRetest(state, { now: at(2), timeZone }).completed[0].canUndo, true);
  assert.throws(() => apply(state, { action: "undo", now: at(3) }), { status: 409 });
  state = apply(state, { action: "undo", now: at(2) });
  assert.deepEqual(state.retest.entries[17], start.retest.entries[17]);
  assert.equal(state.progress[17].mastery, "needs_practice");
  assert.equal(state.progress[17].error_prone, false);
  assert.equal(summarizeRetest(state, { now: at(2), timeZone }).completed.length, 0);
});

test("复测掌握后按设置进入确认，确认完成后结业，拉黑和手动移出停止出题", () => {
  let state = apply(initial(), { mastery: "needs_practice", now: at(1) });
  state.retest = setRetestConfirmation(state.retest, 3);
  assert.throws(() => setRetestConfirmation(state.retest, 2), { status: 400 });
  state = apply(state, { mastery: "mastered", now: at(2) });
  assert.equal(state.retest.entries[17].phase, "confirmation");
  assert.equal(state.retest.entries[17].dueDay, "2026-10-05");
  state = apply(state, { mastery: "mastered", now: at(3) });
  assert.equal(state.retest.entries[17].count, 1);
  let blocked = apply(state, { blocked: true, mastery: "not_known", now: at(5) });
  assert.equal(summarizeRetest(blocked, { now: at(5), timeZone }).due.length, 0);
  blocked = apply(blocked, { blocked: false, now: at(5) });
  assert.equal(summarizeRetest(blocked, { now: at(5), timeZone }).due.length, 1);
  const removed = apply(blocked, { action: "remove", now: at(5) });
  assert.equal(summarizeRetest(removed, { now: at(6), timeZone }).due.length, 0);
  state = apply(state, { mastery: "mastered", now: at(5) });
  assert.equal(state.retest.entries[17].phase, "graduated");
  assert.equal(summarizeRetest(state, { now: at(5), timeZone }).planned.length, 0);
  assert.equal(summarizeRetest(state, { now: at(5), timeZone }).completed.length, 1);
});

test("官网同步往返保留四档掌握度及显式拉黑、取消拉黑", () => {
  const remote = [
    { question_id: 1, mastery: "not_started", blocked: true },
    { question_id: 2, mastery: "not_known", blocked: false },
    { question_id: 3, mastery: "needs_practice" },
    { question_id: 4, mastery: "mastered" },
  ];
  const initial = { progress: { 2: { mastery: "mastered", blocked: true } } };
  const plan = buildReconcilePlan(initial, remote, null, { forceWinner: "remote" });
  const local = applyLocalChanges(initial, plan.localChanges);
  const exported = localToRemoteDocument(local).states;
  for (const item of remote) {
    assert.equal(exported[item.question_id].mastery, item.mastery);
    assert.equal(exported[item.question_id].blocked, item.blocked);
  }
  assert.equal(local.progress[2].error_prone, true);
  const pull = buildPullMerge(initial, remote);
  assert.equal(pull.state.progress[1].blocked, true);
  assert.equal(pull.state.progress[2].blocked, false);
  assert.equal(remoteStatesDocument(remote).question_states.states[1].user_state.blocked, false);
  const push = buildPushPlan(local, [{ question_id: 2, mastery: "not_known", blocked: true }]);
  assert.deepEqual(push.operations.find(row => row.questionId === "1").payload, { blocked: true });
  assert.deepEqual(push.operations.find(row => row.questionId === "2").payload, { blocked: false });
  assert.equal(normalizeLocalState({ progress: { 3: { mastery: "learning" } } }).progress[3].mastery, "needs_practice");
  assert.deepEqual(normalizeLocalState({ progress: { 4: { mastery: "forgot" } } }).progress[4], {
    mastery: "not_known", error_prone: true, legacy_mastery: "forgot",
  });
});

test("普通刷题接口原子完成到期复测，重评或撤销同日结果", { timeout: 15_000 }, async t => {
  const { base } = await serviceFixture(t);
  const url = base + "/api/state/questions/17";
  const headers = { "Content-Type": "application/json" };
  const patch = (revision, values) => fetch(url, { method: "PATCH", headers, body: JSON.stringify({ revision, ...values }) });
  const previous = new Date(Date.now() - 2 * 86400000).toISOString();
  let response = await patch(0, { mastery: "needs_practice", reviewed_at: previous, timeZone, favorite: true });
  assert.equal(response.status, 200);
  const state = await response.json();
  const getSummary = async () => (await fetch(base + `/api/retest?timeZone=${encodeURIComponent(timeZone)}`)).json();
  assert.deepEqual((await getSummary()).due.map(row => row.id), ["17"]);
  response = await patch(state.revision, { mastery: "mastered", timeZone });
  assert.equal(response.status, 200);
  assert.equal((await getSummary()).completed[0].phase, "confirmation");
  const raced = await patch(state.revision, { mastery: "not_known", timeZone });
  assert.equal(raced.status, 409);
  response = await patch(state.revision + 1, { mastery: "not_known", timeZone });
  assert.equal(response.status, 200);
  const summary = await getSummary();
  assert.equal(summary.completed[0].phase, "not_known");
  assert.equal(summary.completed[0].count, 1);
  response = await patch(state.revision + 2, { retest_action: "undo", timeZone });
  const undone = await response.json();
  assert.equal(response.status, 200);
  assert.equal(undone.state.progress[17].mastery, "needs_practice");
  assert.deepEqual(undone.state.favorites, ["17"]);
  assert.equal((await getSummary()).due.length, 1);
  assert.equal((await getSummary()).completed.length, 0);
});
