import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { transform } from "esbuild";

const source = await readFile(new URL("../src/AuthedApp.tsx", import.meta.url), "utf8");
const helper = await readFile(new URL("../src/authedApp/services/assignmentRequest.ts", import.meta.url), "utf8");
const helperCode = await transform(helper, { loader: "ts" });
const { assignmentRequest } = await import(`data:text/javascript;base64,${Buffer.from(helperCode.code).toString("base64")}`);

async function compileHandler(name, next) {
  const start = source.indexOf(`  const ${name} =`);
  const end = source.indexOf(next, start);
  const { code } = await transform(`${source.slice(start, end)}\n${name};`, { loader: "ts" });
  return code;
}

const takeShiftCode = await compileHandler("handleConfirmTakeShift", "  const handleAssignmentNotesSave");
const dropShiftCode = await compileHandler("handleDropShift", "\n  useEffect");

function setup(code, responses, options = {}) {
  const state = { message: "", loading: false, closed: false, refreshes: 0, writes: [], reads: [], notifications: [] };
  const start = new Date("2026-12-08T16:00:00Z");
  const end = new Date("2026-12-08T19:00:00Z");
  const shift = { id: 42, shift_date: "2026-12-08", starts_at: start.toISOString(), template: { id: "morning" } };
  const assignment = { id: "assignment", shift_instance: shift };
  const profile = { role: options.role ?? "Regular Volunteer" };
  const setMessage = (message) => { state.message = message; };
  const setLoading = (loading) => { state.loading = loading; };
  const close = (open = false) => { state.closed = !open; };
  const noop = () => {};
  const notify = (notification) => {
    state.notifications.push(notification);
    return options.notify?.() ?? Promise.resolve(null);
  };
  const context = {
    Error,
    assignmentRequest: (query) => assignmentRequest(query, options.timeout ?? 1000),
    profile, displayProfile: profile, isAdminAccount: profile.role === "Admin",
    session: { user: { id: "me" } }, showInactiveShiftNotice: Boolean(options.inactive),
    takeShiftInFlightRef: { current: false }, dropInFlightRef: { current: false },
    todayStartMs: Date.parse(options.past ? "2026-12-09" : "2026-12-07"),
    weekAssignments: options.fromCalendar ? { 42: [assignment] } : {},
    assignments: options.fromCalendar ? [] : [assignment],
    instanceShifts: [{ instanceId: 42, templateId: "morning", title: "Morning", start, end }],
    activeShiftInstanceId: 42, takeShiftMode: options.mode ?? "request",
    dropTargetId: assignment.id, dropTargetShiftContext: { ...shift, shift_instance_id: shift.id },
    dropReason: options.reason ?? "  Schedule conflict  ",
    getShiftDayStart: (target) => target ? new Date(target.starts_at) : null,
    startOfDay: (day) => day, getDateKey: (day) => day.toISOString().slice(0, 10),
    setTakeShiftMessage: setMessage, setDropMessage: setMessage,
    setTakeShiftLoading: setLoading, setDropLoading: setLoading,
    closeTakeShiftPrompt: close, setShowDropConfirm: close, setShowDropReason: close,
    setDropTargetId: noop, setDropReason: noop, setDropTargetShiftContext: noop,
    setShiftInstancesRefreshToken: noop, setAssignments: noop, setPersonalShiftKeys: noop,
    setAssignmentNotice: (notice) => { state.notice = notice; },
    openTakeShiftPrompt: (inactiveNotice) => { state.inactiveNotice = inactiveNotice; },
    addWeekAssignmentLocally: (added) => { state.added = added; },
    removeAssignmentLocally: (id, key) => { state.removed = { id, key }; },
    getPersonalShiftKeyForAssignment: (row) => row?.shift_instance.template.id,
    refreshShiftViewsInBackground: () => { state.refreshes += 1; },
    formatDroppedShiftNotificationLabel: () => "Morning",
    formatShortShiftRequestLabel: () => "Morning",
    formatShiftAddedNotificationLabel: () => "Morning",
    sendAdminPush: notify, notifyLeadsOnShiftInstance: notify, recordShiftUpdateNotificationEvent: notify,
    fetchNotificationsRef: { current: noop },
    SELF_DROP_REASON_PREFIX: "Self dropped:",
    ADMIN_REMOVAL_REASON: "Removed by admin",
    supabase: {
      from: () => {
        const filters = [];
        const query = {
          select: () => query, abortSignal: () => query, limit: () => query, maybeSingle: () => query,
          eq: (...filter) => { filters.push(["eq", ...filter]); return query; },
          neq: (...filter) => { filters.push(["neq", ...filter]); return query; },
          then: (resolve, reject) => {
            if (!state.writes.some((write) => write.filters === filters)) state.reads.push(filters);
            const response = responses.shift();
            return Promise.resolve().then(() => typeof response === "function" ? response() : response).then(resolve, reject);
          },
          insert: (payload) => { state.writes.push({ action: "insert", payload, filters }); return query; },
          update: (payload) => { state.writes.push({ action: "update", payload, filters }); return query; },
        };
        return query;
      },
    },
  };
  return { state, run: vm.runInNewContext(code, context) };
}

const ok = (data) => ({ data, error: null });

test("a volunteer can request an open shift without waiting for notifications", async () => {
  const { state, run } = setup(takeShiftCode, [ok([]), ok([{ id: "assignment" }])], {
    notify: () => new Promise(() => {}),
  });
  await run();
  assert.equal(state.writes[0].payload.status, "pending");
  assert.equal(state.writes[0].payload.volunteer_id, "me");
  assert.equal(state.added.status, "pending");
  assert.equal(state.closed, true);
  assert.equal(state.refreshes, 1);
});

test("a lead can request a previously dropped shift without inserting a duplicate", async () => {
  const { state, run } = setup(takeShiftCode, [ok([{ id: "assignment", status: "dropped" }]), ok([{ id: "assignment" }])], { role: "Lead" });
  await run();
  assert.equal(state.writes[0].action, "update");
  assert.equal(state.writes[0].payload.assignment_role, "lead");
  assert.deepEqual(state.writes[0].filters.at(-1), ["eq", "status", "dropped"]);
});

test("an unconfirmed signup leaves the prompt open and can be retried", async () => {
  const { state, run } = setup(takeShiftCode, [ok([]), ok([]), ok([]), ok([{ id: "assignment" }])]);
  await run();
  assert.match(state.message, /could not be confirmed/);
  assert.equal(state.closed, false);
  assert.equal(state.loading, false);
  await run();
  assert.equal(state.closed, true);
});

test("an inactive account or a past shift blocks volunteer signup before writing", async () => {
  for (const options of [{ inactive: true }, { past: true }]) {
    const { state, run } = setup(takeShiftCode, [], options);
    await run();
    assert.equal(state.writes.length, 0);
  }
});

test("a signup reports the inactive notice if the account changed after the calendar loaded", async () => {
  const { state, run } = setup(takeShiftCode, [
    ok([]), { error: { code: "23514", message: "Reactivate this volunteer before assigning them a shift." } },
  ]);
  await run();
  assert.equal(state.inactiveNotice, true);
  assert.equal(state.loading, false);
  assert.equal(state.added, undefined);
});

test("volunteers can drop from the calendar and My Shifts", async () => {
  for (const fromCalendar of [true, false]) {
    const { state, run } = setup(dropShiftCode, [ok({ id: "assignment" })], {
      fromCalendar, notify: () => new Promise(() => {}),
    });
    await run();
    assert.deepEqual(state.removed, { id: "assignment", key: "morning" });
    assert.equal(state.writes[0].payload.dropped_reason, "Self dropped: Schedule conflict");
    assert.ok(state.writes[0].filters.some((filter) => filter.join("/") === "eq/volunteer_id/me"));
    assert.equal(state.closed, true);
    assert.equal(state.loading, false);
    assert.equal(state.refreshes, 1);
  }
});

test("a drop failure keeps the reason prompt available for retry", async () => {
  const { state, run } = setup(dropShiftCode, [
    { error: { message: "Permission denied" } }, ok({ id: "assignment" }),
  ]);
  await run();
  assert.equal(state.message, "Permission denied");
  assert.equal(state.closed, false);
  assert.equal(state.loading, false);
  assert.equal(state.removed, undefined);
  await run();
  assert.equal(state.closed, true);
});

test("an admin can drop their own shift without supplying a reason", async () => {
  const { state, run } = setup(dropShiftCode, [ok({ id: "assignment" })], { role: "Admin", reason: "" });
  await run();
  assert.equal(state.writes[0].payload.dropped_reason, "Removed by admin");
  assert.equal(state.removed.id, "assignment");
  assert.equal(state.closed, true);
});

test("a stalled drop gives the volunteer an error and releases the controls", async () => {
  const { state, run } = setup(dropShiftCode, [() => new Promise(() => {})], { timeout: 10 });
  await run();
  assert.match(state.message, /taking too long/);
  assert.equal(state.loading, false);
  assert.equal(state.closed, false);
  assert.equal(state.removed, undefined);
});

test("rapid submissions only write one drop", async () => {
  let complete;
  const pending = new Promise((resolve) => { complete = resolve; });
  const { state, run } = setup(dropShiftCode, [() => pending]);
  const first = run();
  await run();
  complete(ok({ id: "assignment" }));
  await first;
  assert.equal(state.writes.length, 1);
});

test("retrying an already saved drop clears the slot without another notification", async () => {
  const { state, run } = setup(dropShiftCode, [ok(null), ok({ status: "dropped" })]);
  await run();
  assert.equal(state.removed.id, "assignment");
  assert.equal(state.notifications.length, 0);
});

test("past shifts stay locked and volunteers must enter a drop reason", async () => {
  for (const options of [{ past: true }, { reason: " " }]) {
    const { state, run } = setup(dropShiftCode, [], options);
    await run();
    assert.match(state.message, /locked|drop reason/);
    assert.equal(state.writes.length, 0);
  }
});
