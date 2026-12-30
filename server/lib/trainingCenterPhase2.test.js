import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { PNG } from "pngjs";
import { staffDirectoryHandler } from "../../api/firebase/staff-directory.js";
import { TARGET_HEADERS, TRAINING_HEADERS, TRAINING_RUNTIME_HEADERS, TrainingSourceNotReadyError } from "./trainingCenter.js";
import { createTrainingPhase2Handler } from "./trainingCenterPhase2Api.js";
import { AttendanceConflictError, cancelAttendanceLock, finishAttendance, markAttendanceAppendStarted, reserveAttendance } from "./trainingAttendanceCoordinator.js";
import { listAttendanceRecoveryCandidates } from "./trainingAttendanceRecovery.js";
import { managedCellUpdates, TrainingCenterStore } from "./trainingCenterStore.js";
import { attendanceEligibility, decodeInkSignature, finalSheetModel, issueQrChallenge, parseTrainingSource, readQrChallenge, resolveEventsByIds, SIGNATURE_HEADERS, validateTrainingInput, verifyQrChallenge } from "./trainingCenterPhase2.js";
import { selectTrainingTargets } from "../../common/trainingTargetSelection.js";
import { trainingAbsenceLabel } from "./trainingAbsenceStatus.js";
import { makeTrainingRosterXlsx } from "./trainingFinalSheet.js";
import { SignatureStorageError } from "./trainingSignatureStorage.js";
import { TrainingSignatureConflictError } from "./trainingSignatureLedger.js";
import { TrainingEventStore } from "./trainingEventStore.js";

process.env.APP_ENV = "qa";
process.env.QA_FIREBASE_PROJECT_ID = "isolated-health-qa";
process.env.VERCEL_ENV = "preview";
process.env.VERCEL_GIT_COMMIT_REF = "qa";
process.env.QA_STAFF_ROSTER_SOURCE_SPREADSHEET_ID = "QA_WORKBOOK_TEST_ONLY";

const row = (headers, values) => headers.map((header) => values[header] ?? "");
const open = "2026-10-06T08:00:00+09:00";
const close = "2026-10-06T20:00:00+09:00";
const event = (eventId, extra = {}) => row(TRAINING_RUNTIME_HEADERS, {
  eventId, eventGroupId: "GROUP-1", ownerStaffId: eventId === "EVENT-1" ? "QA001" : "QA002", 교육연도: "2026", 사용여부: "사용", 상태: "진행중", 교육명: `교육 ${eventId}`,
  담당부서: "보건실", 일자: "2026-10-06", 시작시간: "10:00", 종료시간: "11:00", 장소: "강당",
  signatureOpenAt: open, signatureCloseAt: close, ...extra,
});
const target = (eventId, staffId, extra = {}) => row(TARGET_HEADERS, { eventId, 교직원ID: staffId, 대상상태: "대상", 필수여부: "Y", 제외여부: "N", ...extra });
const source = () => ({
  trainings: [TRAINING_RUNTIME_HEADERS, event("EVENT-1"), event("EVENT-2")],
  targets: [TARGET_HEADERS, target("EVENT-1", "QA001"), target("EVENT-2", "QA001"), target("EVENT-1", "QA002")],
  signatures: [SIGNATURE_HEADERS],
});

test("managed bundle QR binds the exact revision and event digest", () => {
  const token = issueQrChallenge({ eventGroupId: "GROUP-1", groupRevision: 4, groupDigest: "a".repeat(64), secret, now: now().getTime() });
  assert.equal(verifyQrChallenge(token, { eventGroupId: "GROUP-1", groupRevision: 4, groupDigest: "a".repeat(64), secret, now: now().getTime() }), true);
  assert.equal(verifyQrChallenge(token, { eventGroupId: "GROUP-1", groupRevision: 5, groupDigest: "b".repeat(64), secret, now: now().getTime() }), false);
  assert.deepEqual(readQrChallenge(token, { secret, now: now().getTime() }), {
    eventId: "", eventGroupId: "GROUP-1", groupRevision: 4, groupDigest: "a".repeat(64),
  });
});

test("managed bundle resolves only the event IDs fixed in its document", () => {
  const parsed = parseTrainingSource(source());
  assert.deepEqual(resolveEventsByIds(parsed, ["EVENT-2", "EVENT-1"]).map((item) => item.eventId), ["EVENT-1", "EVENT-2"]);
  assert.deepEqual(resolveEventsByIds(parsed, ["EVENT-1", "MISSING"]), []);
});
const directory = [{ staffId: "QA001", name: "테스트 교직원", department: "보건실", position: "교사", employmentStatus: "재직" },
  { staffId: "QA002", name: "다른 교직원", department: "교무실", position: "교사", employmentStatus: "재직" }];
const now = () => new Date("2026-10-06T04:00:00.000Z");
const secret = "test-only-phase2-challenge-secret";

test("QA attendance locks never appear in production recovery or duplicate checks", async () => {
  const db = fakeDb();
  const originalEnvironment = process.env.VERCEL_ENV;
  const originalRef = process.env.VERCEL_GIT_COMMIT_REF;
  try {
    const qaLock = await reserveAttendance(db, ["EVENT-1"], "QA001", 0);
    assert.equal(qaLock.refs.length, 1);
    process.env.APP_ENV = "production";
    process.env.VERCEL_ENV = "production";
    process.env.VERCEL_GIT_COMMIT_REF = "main";
    assert.deepEqual((await listAttendanceRecoveryCandidates({ db, now: 20 * 60 * 1000 })).items, []);
    const productionLock = await reserveAttendance(db, ["EVENT-1"], "QA001", 0);
    assert.equal(productionLock.refs.length, 1);
    assert.equal(db.records.size, 2);
    process.env.APP_ENV = "qa";
process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "qa";
    assert.equal((await listAttendanceRecoveryCandidates({ db, now: 20 * 60 * 1000 })).items.length, 1);
  } finally {
    if (originalEnvironment === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = originalEnvironment;
    process.env.APP_ENV = "qa";
    if (originalRef === undefined) delete process.env.VERCEL_GIT_COMMIT_REF; else process.env.VERCEL_GIT_COMMIT_REF = originalRef;
  }
});

test("feature Preview cannot write training rows or inspect attendance recovery", async () => {
  const originalRef = process.env.VERCEL_GIT_COMMIT_REF;
  try {
    delete process.env.APP_ENV;
    process.env.VERCEL_GIT_COMMIT_REF = "feature/training-center-phase2";
    const { call, store } = harness();
    const write = await call("training-admin-save", { method: "POST", body: {} });
    const recovery = await call("training-attendance-recovery-candidates");
    assert.equal(write.statusCode, 503);
    assert.equal(recovery.statusCode, 503);
    assert.equal(store.calls.saved, 0);
  } finally {
    process.env.APP_ENV = "qa";
    if (originalRef === undefined) delete process.env.VERCEL_GIT_COMMIT_REF; else process.env.VERCEL_GIT_COMMIT_REF = originalRef;
  }
});

function inkPng(ink = true) {
  const image = new PNG({ width: 300, height: 100, colorType: 6 });
  image.data.fill(0);
  if (ink) for (let x = 10; x < 100; x += 1) {
    const offset = (25 * image.width + x) * 4;
    image.data[offset] = 20; image.data[offset + 1] = 20; image.data[offset + 2] = 20; image.data[offset + 3] = 255;
  }
  return PNG.sync.write(image);
}

function fakeDb() {
  const records = new Map();
  const assignments = {
    "uid-admin_2026_2": { active: true, uid: "uid-admin", schoolYear: 2026, semester: 2, staffId: "QA001", roles: ["health_teacher"] },
    "uid-admin2_2026_2": { active: true, uid: "uid-admin2", schoolYear: 2026, semester: 2, staffId: "QA001", roles: ["admin"] },
    "uid-staff_2026_2": { active: true, uid: "uid-staff", schoolYear: 2026, semester: 2, staffId: "QA001", roles: ["staff"] },
    "uid-homeroom_2026_2": { active: true, uid: "uid-homeroom", schoolYear: 2026, semester: 2, staffId: "QA001", roles: ["homeroom"] },
    "uid-training-a_2026_2": { active: true, uid: "uid-training-a", schoolYear: 2026, semester: 2, staffId: "QA001", roles: ["staff", "training_admin"] },
    "uid-training-b_2026_2": { active: true, uid: "uid-training-b", schoolYear: 2026, semester: 2, staffId: "QA002", roles: ["staff", "training_admin"] },
  };
  let chain = Promise.resolve();
  return {
    app: { options: { projectId: process.env.APP_ENV === "production" ? "sehwa-health-portal-v2" : "isolated-health-qa" } },
    records,
    collection(name) {
      return { where(field, operator, value) {
        assert.equal(operator, "==");
        return { limit(count) { return { get: async () => ({ docs: [...records.entries()]
          .filter(([key, data]) => key.startsWith(`${name}/`) && data[field] === value)
          .slice(0, count).map(([key, data]) => ({ id: key.slice(name.length + 1), data: () => data })) }) }; } };
      }, doc(id) {
        const key = `${name}/${id}`;
        return { get: async () => {
          const data = name === "user_assignments" ? assignments[id] : records.get(key);
          return { exists: Boolean(data), data: () => data };
        }, set: async (data, options) => { records.set(key, options?.merge ? { ...records.get(key), ...data } : data); } };
      } };
    },
    async runTransaction(callback) {
      const prior = chain;
      let release;
      chain = new Promise((resolve) => { release = resolve; });
      await prior;
      try {
        const changes = [];
        const transaction = { get: (ref) => ref.get(), set: (ref, data, options) => changes.push([ref, data, options]) };
        const result = await callback(transaction);
        for (const [ref, data, options] of changes) await ref.set(data, options);
        return result;
      } finally { release(); }
    },
  };
}

function fakeStore({ appendMode = "success", snapshotMode = false, snapshotEnvironment = "qa" } = {}) {
  const values = source();
  const calls = { uploads: 0, appended: 0, saved: 0, sheetWrites: 0, bootstraps: 0 };
  const readCalls = { base: 0, source: [], scoped: [] };
  const snapshots = new Map();
  return {
    calls, readCalls, values, snapshots,
    ...(snapshotMode ? { events: { environment: snapshotEnvironment, getEvent: async (eventId) => snapshots.get(eventId) || null } } : {}),
    signatureStorageConfigured: true,
    assertSignatureStorageConfigured: () => {},
    inspectSignatureStorage: async () => ({ authReady: true, rootReady: true, rootPrivate: true,
      readReady: true, needsBootstrap: false, writeReady: null }),
    bootstrapSignatureStorage: async () => { calls.bootstraps += 1; return { created: true }; },
    isSignatureSheetReady: async () => true,
    listSignatureFilesByRequest: async () => [],
    readBase: async () => { readCalls.base += 1; return values; },
    readSource: async (eventId = "") => { readCalls.source.push(eventId); return values; },
    readSourceForEvents: async (eventIds) => { readCalls.scoped.push([...eventIds]); return values; },
    saveEvent: async (fields, existing) => {
      if (existing) values.trainings[existing.rowNumber - 1] = row(TRAINING_RUNTIME_HEADERS, fields);
      else values.trainings.push(row(TRAINING_RUNTIME_HEADERS, fields));
      if (fields.targetSnapshot) {
        snapshots.set(fields.eventId, { eventId: fields.eventId, targetSnapshot: fields.targetSnapshot });
        fields.targetSnapshot.members.forEach((person) => values.targets.push(target(fields.eventId, person.staffId)));
      }
      calls.saved += 1;
    },
    saveSnapshotTarget: async (eventId, fields, person) => {
      const rows = values.targets.filter((item) => item[0] !== eventId || item[1] !== person.staffId);
      if (fields["대상상태"] !== "비대상") rows.push(row(TARGET_HEADERS, fields));
      values.targets = rows;
      calls.saved += 1;
    },
    saveTargetSnapshot: async (eventId, snapshot, expectedSnapshot) => {
      assert.deepEqual(snapshots.get(eventId)?.targetSnapshot || null, expectedSnapshot);
      snapshots.set(eventId, { eventId, targetSnapshot: snapshot,
        targetStaffIds: snapshot.members.filter((person) => person.targetStatus === "대상").map((person) => person.staffId) });
      values.targets = [values.targets[0], ...values.targets.slice(1).filter((item) => item[0] !== eventId),
        ...snapshot.members.map((person) => target(eventId, person.staffId, {
          대상상태: person.targetStatus, 필수여부: person.required ? "Y" : "N",
          제외여부: person.targetStatus === "제외" ? "Y" : "N", 제외사유: person.excludedReason || "",
        }))];
      calls.saved += 1;
    },
    saveRow: async (name, headers, fields, rowNumber) => {
      const table = name === "앱_교직원교육" ? values.trainings : name === "교직원교육전자서명" ? values.signatures : values.targets;
      if (rowNumber) table[rowNumber - 1] = row(headers, fields); else table.push(row(headers, fields));
      calls.saved += 1;
      calls.sheetWrites += 1;
    },
    cancelSignature: async (record, corrected) => {
      values.signatures[record.rowNumber - 1] = row(SIGNATURE_HEADERS, corrected);
      calls.saved += 1;
    },
    uploadSignature: async () => { calls.uploads += 1; return "PRIVATE_FILE_1"; },
    appendSignatures: async (records) => {
      calls.appended += 1;
      if (appendMode !== "before") records.forEach((record) => values.signatures.push(row(SIGNATURE_HEADERS, record)));
      if (appendMode !== "success") throw new Error("simulated Sheets failure");
    },
    downloadSignature: async () => inkPng(),
  };
}

function response() {
  return { statusCode: 200, headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, send(bytes) { this.bytes = bytes; return this; }, end() { return this; } };
}

function harness(options = {}) {
  const db = fakeDb();
  const store = options.store || fakeStore(options);
  const handler = createTrainingPhase2Handler({
    auth: () => ({ verifyIdToken: async (token) => {
      if (token === "admin") return { uid: "uid-admin" };
      if (token === "admin2") return { uid: "uid-admin2" };
      if (token === "staff") return { uid: "uid-staff" };
      if (token === "homeroom") return { uid: "uid-homeroom" };
      if (token === "training-a") return { uid: "uid-training-a" };
      if (token === "training-b") return { uid: "uid-training-b" };
      throw new Error("invalid token");
    } }),
    db: () => db,
    directory: options.directory || (async () => ({ directory, stats: { duplicateStaffIds: 0 } })),
    store, groups: options.groups, rosterPdf: options.rosterPdf || { render: async () => Buffer.from("%PDF-test") },
    secret: () => options.secret ?? secret, now: options.now || now,
    ...(options.saveCprGroupStatus ? { saveCprGroupStatus: options.saveCprGroupStatus } : {}),
    ...(options.reconcileCprStatus ? { reconcileCprStatus: options.reconcileCprStatus } : {}),
  });
  async function call(resource, { token = "admin", method = "GET", query = {}, body = null } = {}) {
    const res = response();
    await handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {}, query: { resource, ...query }, body }, res);
    return res;
  }
  return { call, db, store, handler };
}

test("QR challenge is scoped, short lived, and tamper resistant", () => {
  const token = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  assert.equal(verifyQrChallenge(token, { eventId: "EVENT-1", secret, now: now().getTime() }), true);
  assert.equal(verifyQrChallenge(token, { eventId: "EVENT-2", secret, now: now().getTime() }), false);
  assert.equal(verifyQrChallenge(`${token}x`, { eventId: "EVENT-1", secret, now: now().getTime() }), false);
  assert.equal(verifyQrChallenge(token, { eventId: "EVENT-1", secret, now: now().getTime() + 16 * 60 * 1000 }), false);
});

test("eligibility checks target, exclusion, duplicate, and time per group event", () => {
  const parsed = parseTrainingSource(source());
  assert.deepEqual(attendanceEligibility(parsed, parsed.trainings, "QA001", now()).map((item) => item.eligible), [true, true]);
  assert.deepEqual(attendanceEligibility(parsed, parsed.trainings, "QA002", now()).map((item) => item.eligible), [true, false]);
  parsed.targets.find((row) => row.eventId === "EVENT-2")["제외여부"] = "Y";
  assert.equal(attendanceEligibility(parsed, parsed.trainings, "QA001", now())[1].eligible, false);
  assert.equal(attendanceEligibility(parsed, parsed.trainings, "QA001", new Date("2026-10-07T04:00:00Z"))[0].eligible, false);
});

test("blank signature fails server validation; real PNG ink passes", () => {
  assert.throws(() => decodeInkSignature(`data:image/png;base64,${inkPng(false).toString("base64")}`), /빈 서명/);
  assert.deepEqual(decodeInkSignature(`data:image/png;base64,${inkPng().toString("base64")}`), inkPng());
});

test("staff cannot access administrator education resources", async () => {
  const { call } = harness();
  assert.equal((await call("training-admin-list", { token: "" })).statusCode, 401);
  assert.equal((await call("training-admin-list", { token: "bad" })).statusCode, 401);
  assert.equal((await call("training-admin-list", { token: "staff" })).statusCode, 403);
  assert.equal((await call("training-admin-list", { token: "homeroom" })).statusCode, 403);
  assert.equal((await call("training-admin-list")).statusCode, 200);
  assert.equal((await call("training-admin-list", { token: "admin2" })).statusCode, 200);
  assert.equal((await call("training-targets", { token: "staff", query: { eventId: "EVENT-1" } })).statusCode, 403);
  assert.equal((await call("training-final-sheet", { token: "staff", query: { eventId: "EVENT-1" } })).statusCode, 403);
});

test("training admins can manage only owned education while top-level admins retain full access", async () => {
  const { call } = harness();
  const aList = await call("training-admin-list", { token: "training-a" });
  const bList = await call("training-admin-list", { token: "training-b" });
  assert.deepEqual(aList.body.items.map((item) => item.eventId), ["EVENT-1"]);
  assert.deepEqual(bList.body.items.map((item) => item.eventId), ["EVENT-2"]);
  assert.equal((await call("training-targets", { token: "training-a", query: { eventId: "EVENT-1" } })).statusCode, 200);
  assert.equal((await call("training-targets", { token: "training-a", query: { eventId: "EVENT-2" } })).statusCode, 403);
  assert.equal((await call("training-attendance-summary", { token: "training-b", query: { eventId: "EVENT-2" } })).statusCode, 200);
  assert.equal((await call("training-attendance-summary", { token: "training-b", query: { eventId: "EVENT-1" } })).statusCode, 403);
  assert.equal((await call("training-final-sheet", { token: "training-a", query: { eventId: "EVENT-1", download: "pdf" } })).statusCode, 200);
  assert.equal((await call("training-final-sheet", { token: "training-a", query: { eventId: "EVENT-2", download: "pdf" } })).statusCode, 403);
  assert.equal((await call("training-final-sheet", { token: "training-b", query: { eventId: "EVENT-2", download: "xlsx" } })).statusCode, 200);
  assert.equal((await call("training-final-sheet", { token: "training-b", query: { eventId: "EVENT-1", download: "xlsx" } })).statusCode, 403);
  assert.equal((await call("training-qr", { token: "training-a", query: { eventId: "EVENT-1" } })).statusCode, 200);
  assert.equal((await call("training-qr", { token: "training-a", query: { eventId: "EVENT-2" } })).statusCode, 403);
  assert.equal((await call("training-qr", { token: "training-a", query: { eventGroupId: "GROUP-1" } })).statusCode, 403);
  assert.equal((await call("training-runtime-preflight", { token: "training-a" })).statusCode, 403);
  assert.equal((await call("training-targets", { query: { eventId: "EVENT-2" } })).statusCode, 200);
});

test("designated bundle manager issues a revision-bound QR without receiving other event permissions", async () => {
  const managed = { groupId: "GROUP-MANAGED", name: "부서 공동교육", eventIds: ["EVENT-1", "EVENT-2", "EVENT-3"], managerStaffId: "QA001",
    revision: 3, digest: "c".repeat(64), status: "ready", ready: true, lockedAt: null,
    approvals: [{ eventId: "EVENT-1", ownerStaffId: "QA001", approved: true },
      { eventId: "EVENT-2", ownerStaffId: "QA002", approved: true },
      { eventId: "EVENT-3", ownerStaffId: "QA003", approved: true }] };
  const locks = [];
  const groups = { getGroup: async (id) => id === managed.groupId ? managed : null,
    beginAttendance: async (id, input) => { locks.push({ action: "begin", id, ...input }); return managed; },
    completeAttendance: async (id, input) => { locks.push({ action: "complete", id, ...input }); return { ...managed, lockedAt: now().toISOString() }; },
    releaseAttendance: async (id, input) => { locks.push({ action: "release", id, ...input }); return true; } };
  const { call, store } = harness({ groups });
  store.values.trainings.push(event("EVENT-3", { ownerStaffId: "QA003" }));
  store.values.targets.push(target("EVENT-3", "QA001"));
  const denied = await call("training-group-qr", { token: "training-b", query: { groupId: managed.groupId } });
  assert.equal(denied.statusCode, 403);
  const issued = await call("training-group-qr", { token: "training-a", query: { groupId: managed.groupId } });
  assert.equal(issued.statusCode, 200);
  assert.equal(issued.body.group.events.length, 3);
  const challenge = new URL(`https://example.invalid${issued.body.path}`).searchParams.get("challenge");
  const checked = await call("training-attendance-check", { token: "staff",
    query: { eventGroupId: managed.groupId, challenge } });
  assert.equal(checked.statusCode, 200);
  assert.equal(checked.body.group.revision, 3);
  const signed = await call("training-attendance-submit", { token: "staff", method: "POST",
    body: { eventGroupId: managed.groupId, challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` } });
  assert.equal(signed.statusCode, 200);
  assert.deepEqual(signed.body.eventIds, ["EVENT-1", "EVENT-2", "EVENT-3"]);
  assert.deepEqual(locks.map((item) => item.action), ["begin", "complete"]);
  assert.equal(store.calls.uploads, 1);
  assert.equal(store.values.signatures.slice(-3).every((record) => record[SIGNATURE_HEADERS.indexOf("eventGroupId")] === managed.groupId), true);
  assert.equal((await call("training-final-sheet", { token: "training-a", query: { eventId: "EVENT-2" } })).statusCode, 403);
});

test("bundle creation never grants approval for another owner's education", async () => {
  const inputs = [];
  const groups = { createGroup: async (input) => { inputs.push(input); return { groupId: "GROUP-NEW" }; }, getGroup: async () => null };
  const { call } = harness({ groups });
  const denied = await call("training-group-save", { token: "training-a", method: "POST", body: {
    name: "부서 공동교육", eventIds: ["EVENT-1", "EVENT-2"], managerStaffId: "QA002",
  } });
  assert.equal(denied.statusCode, 403);
  const result = await call("training-group-save", { token: "training-a", method: "POST", body: {
    name: "부서 공동교육", eventIds: ["EVENT-1", "EVENT-2"], managerStaffId: "QA001",
  } });
  assert.equal(result.statusCode, 200);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].managerStaffId, "QA001");
  assert.equal("approveAll" in inputs[0], false);
});

test("only a top-level administrator can transfer an education owner", async () => {
  const transfers = [];
  const store = fakeStore();
  store.events = { transferOwner: async (eventId, input) => { transfers.push({ eventId, ...input }); return { eventId, ownerStaffId: input.newOwnerStaffId }; } };
  const { call } = harness({ store });
  const body = { eventId: "EVENT-1", expectedOwnerStaffId: "QA001", newOwnerStaffId: "QA002", reason: "담당 부서 변경" };
  assert.equal((await call("training-owner-transfer", { token: "training-a", method: "POST", body })).statusCode, 403);
  const allowed = await call("training-owner-transfer", { method: "POST", body });
  assert.equal(allowed.statusCode, 200);
  assert.equal(transfers.length, 1);
  assert.deepEqual({ eventId: transfers[0].eventId, expectedOwnerStaffId: transfers[0].expectedOwnerStaffId,
    newOwnerStaffId: transfers[0].newOwnerStaffId, actorStaffId: transfers[0].actorStaffId, reason: transfers[0].reason },
  { eventId: "EVENT-1", expectedOwnerStaffId: "QA001", newOwnerStaffId: "QA002", actorStaffId: "QA001", reason: "담당 부서 변경" });
});

test("changed managed bundle revision invalidates an issued QR before attendance writes", async () => {
  const original = { groupId: "GROUP-STALE", name: "변경 전", eventIds: ["EVENT-1", "EVENT-2"], managerStaffId: "QA001",
    revision: 1, digest: "d".repeat(64), status: "ready", ready: true, approvals: [
      { eventId: "EVENT-1", ownerStaffId: "QA001", approved: true }, { eventId: "EVENT-2", ownerStaffId: "QA002", approved: true }] };
  let current = original;
  const groups = { getGroup: async () => current, beginAttendance: async () => { throw new Error("must not lock"); } };
  const { call, store } = harness({ groups });
  const issued = await call("training-group-qr", { token: "training-a", query: { groupId: original.groupId } });
  const challenge = new URL(`https://example.invalid${issued.body.path}`).searchParams.get("challenge");
  current = { ...original, revision: 2, digest: "e".repeat(64) };
  const result = await call("training-attendance-submit", { token: "staff", method: "POST", body: {
    eventGroupId: original.groupId, challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` } });
  assert.equal(result.statusCode, 409);
  assert.equal(store.calls.uploads, 0);
  assert.equal(store.calls.appended, 0);
});

test("bundle attendance releases only confirmed no-write failures and preserves uncertain attempts", async () => {
  const managed = { groupId: "GROUP-OUTCOME", name: "결과별 잠금", eventIds: ["EVENT-1", "EVENT-2"], managerStaffId: "QA001",
    revision: 2, digest: "f".repeat(64), status: "ready", ready: true, lockedAt: null,
    approvals: [{ eventId: "EVENT-1", ownerStaffId: "QA001", approved: true },
      { eventId: "EVENT-2", ownerStaffId: "QA002", approved: true }] };
  const challenge = issueQrChallenge({ eventGroupId: managed.groupId, groupRevision: managed.revision,
    groupDigest: managed.digest, secret, now: now().getTime() });
  const body = { eventGroupId: managed.groupId, challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  const scenario = async ({ appendMode, firestoreLedger = false }) => {
    const actions = [];
    const groups = { getGroup: async () => managed,
      beginAttendance: async (_id, input) => { actions.push(["begin", input.requestId]); return managed; },
      completeAttendance: async (_id, input) => { actions.push(["complete", input.requestId]); return { ...managed, lockedAt: now().toISOString() }; },
      releaseAttendance: async (_id, input) => { actions.push(["release", input.requestId]); return true; } };
    const store = fakeStore({ appendMode });
    store.usesFirestoreSignatureLedger = firestoreLedger;
    const fixture = harness({ groups, store });
    const result = await fixture.call("training-attendance-submit", { token: "staff", method: "POST", body });
    return { result, actions };
  };

  const definite = await scenario({ appendMode: "before", firestoreLedger: true });
  assert.equal(definite.result.statusCode, 503);
  assert.deepEqual(definite.actions.map(([action]) => action), ["begin", "release"]);

  const uncertain = await scenario({ appendMode: "before" });
  assert.equal(uncertain.result.statusCode, 503);
  assert.deepEqual(uncertain.actions.map(([action]) => action), ["begin"]);

  const committed = await scenario({ appendMode: "after" });
  assert.equal(committed.result.statusCode, 200);
  assert.deepEqual(committed.actions.map(([action]) => action), ["begin", "complete"]);
});

test("education list returns all attendance summaries from one scoped source read", async () => {
  const { call, store } = harness();
  const result = await call("training-admin-list");
  assert.equal(result.statusCode, 200);
  assert.deepEqual(Object.keys(result.body.summaries).sort(), ["EVENT-1", "EVENT-2"]);
  assert.deepEqual(result.body.summaries["EVENT-1"].counts, { target: 2, signed: 0, excluded: 0 });
  assert.deepEqual(result.body.summaries["EVENT-2"].counts, { target: 1, signed: 0, excluded: 0 });
  assert.deepEqual(store.readCalls, { base: 1, source: [], scoped: [["EVENT-1", "EVENT-2"]] });
  assert.equal((await call("training-attendance-summary", { query: { eventId: "EVENT-1" } })).statusCode, 200);
  assert.deepEqual(store.readCalls.source, ["EVENT-1"]);
  assert.equal((await call("training-qr", { query: { eventId: "EVENT-1" } })).statusCode, 200);
  assert.deepEqual(store.readCalls.source, ["EVENT-1"], "QR issuance does not need signature history");
});

test("server assigns and preserves education owner regardless of client input", async () => {
  const { call, store } = harness();
  const createBody = Object.fromEntries(TRAINING_HEADERS.map((header) => [header, ""]));
  const targetSelection = { preset: "manual", includeAdministrativeStaff: true, includeHourlyInstructors: true,
    department: "", includeStaffIds: ["QA001"], excludeStaffIds: [] };
  Object.assign(createBody, { ownerStaffId: "QA999", 교육연도: "2026", 사용여부: "미사용", 상태: "예정", 교육명: "새 교육",
    담당부서: "연구부", 일자: "2026-10-07", 시작시간: "10:00", 종료시간: "11:00", 장소: "회의실",
    signatureOpenAt: "2026-10-07T09:00:00+09:00", signatureCloseAt: "2026-10-07T12:00:00+09:00", 정렬순서: "0",
    targetSelection, reviewedTargets: [{ staffId: "QA001", name: "테스트 교직원", position: "교사", department: "보건실" }] });
  const created = await call("training-admin-save", { token: "training-b", method: "POST", body: createBody });
  assert.equal(created.statusCode, 200);
  assert.equal(created.body.item.ownerStaffId, "QA002");

  const existing = Object.fromEntries(TRAINING_RUNTIME_HEADERS.map((header, index) => [header, store.values.trainings[1][index]]));
  const denied = await call("training-admin-save", { token: "training-b", method: "POST", body: { ...existing, ownerStaffId: "QA002" } });
  assert.equal(denied.statusCode, 403);
  const updated = await call("training-admin-save", { token: "training-a", method: "POST", body: { ...existing, ownerStaffId: "QA002", 교육명: "수정 교육" } });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.item.ownerStaffId, "QA001");
});

test("QA and Production education creation commit the same reviewed target snapshot without Sheet target writes", async () => {
  const roster = [
    { staffId: "QA001", name: "교무 교원", department: "교무부", position: "교사", employmentStatus: "재직" },
    { staffId: "QA002", name: "연구 교원", department: "연구부", position: "교사", employmentStatus: "재직" },
    { staffId: "QA003", name: "행정 직원", department: "행정실", position: "주무관", employmentStatus: "재직" },
    { staffId: "QA004", name: "시간강사", department: "교무부", position: "시간강사", employmentStatus: "재직" },
    { staffId: "QA005", name: "휴직자", department: "교무부", position: "교사", employmentStatus: "휴직" },
  ];
  const cases = [
    { name: "A 전체와 행정실", preset: "all", admin: true, instructor: true, department: "", expected: ["QA001", "QA002", "QA003", "QA004"] },
    { name: "B 교원 중심", preset: "teachers", admin: false, instructor: true, department: "", expected: ["QA001", "QA002", "QA004"] },
    { name: "C 시간강사 제외", preset: "all", admin: true, instructor: false, department: "", expected: ["QA001", "QA002", "QA003"] },
    { name: "D 연구부", preset: "all", admin: true, instructor: true, department: "연구부", expected: ["QA002"] },
    { name: "E 개별 제외·추가", preset: "teachers", admin: false, instructor: true, department: "", include: ["QA003"],
      exclude: ["QA001"], expected: ["QA002", "QA003", "QA004"] },
  ];
  for (const environment of ["qa", "production"]) for (const scenario of cases) {
    const { call, store } = harness({ snapshotMode: true, snapshotEnvironment: environment,
      directory: async () => ({ directory: roster, stats: { duplicateStaffIds: 0 } }) });
    const createBody = Object.fromEntries(TRAINING_HEADERS.map((header) => [header, ""]));
    const targetSelection = { preset: scenario.preset, includeAdministrativeStaff: scenario.admin,
      includeHourlyInstructors: scenario.instructor, department: scenario.department,
      includeStaffIds: scenario.include || [], excludeStaffIds: scenario.exclude || [] };
    Object.assign(createBody, { 교육연도: "2026", 사용여부: "미사용", 상태: "예정", 교육명: scenario.name,
      담당부서: "교무부", 일자: "2026-10-07", 시작시간: "10:00", 종료시간: "11:00",
      signatureOpenAt: "2026-10-07T09:00:00+09:00", signatureCloseAt: "2026-10-07T12:00:00+09:00", 정렬순서: "0",
      targetSelection, reviewedTargets: selectTrainingTargets(roster, targetSelection).members.map(({ staffId, name, position, department }) =>
        ({ staffId, name, position, department })) });
    const created = await call("training-admin-save", { token: "training-a", method: "POST", body: createBody });
    assert.equal(created.statusCode, 200, `${environment}: ${scenario.name}`);
    const eventId = created.body.item.eventId;
    const snapshot = store.snapshots.get(eventId).targetSnapshot;
    assert.deepEqual(snapshot.members.map((person) => person.staffId), scenario.expected, `${environment}: ${scenario.name}`);
    assert.deepEqual(snapshot.selection, targetSelection);
    assert.equal(created.body.item.targetCount, scenario.expected.length);
    assert.equal(store.calls.sheetWrites, 0);
    const targets = await call("training-targets", { token: "training-a", query: { eventId } });
    assert.deepEqual(targets.body.items.map((person) => person["교직원ID"]), scenario.expected);
    assert.equal((await call("training-targets", { token: "training-b", query: { eventId } })).statusCode, 403);
    assert.equal((await call("training-target-save", { token: "training-b", method: "POST", body: {
      eventId, staffId: "QA003", targetStatus: "대상", required: true } })).statusCode, 403);
    const parsed = parseTrainingSource({ ...store.values, signatures: [SIGNATURE_HEADERS] });
    assert.equal(finalSheetModel(parsed, roster, eventId).counts.target, scenario.expected.length);
    roster[0].employmentStatus = "휴직";
    assert.deepEqual(store.snapshots.get(eventId).targetSnapshot.members.map((person) => person.staffId), scenario.expected);
    roster[0].employmentStatus = "재직";
  }
});

test("QA target snapshot rejects unknown and inactive staff before creating an event", async () => {
  const { call, store } = harness({ snapshotMode: true });
  const base = { 교육연도: "2026", 사용여부: "미사용", 상태: "예정", 교육명: "QA 교육", 담당부서: "보건실",
    일자: "2026-10-07", 시작시간: "10:00", 종료시간: "11:00", signatureOpenAt: "2026-10-07T09:00:00+09:00",
    signatureCloseAt: "2026-10-07T12:00:00+09:00", targetSelection: { preset: "manual", includeAdministrativeStaff: false,
      includeHourlyInstructors: false, department: "", includeStaffIds: ["UNKNOWN"], excludeStaffIds: [] } };
  const invalid = await call("training-admin-save", { method: "POST", body: base });
  assert.equal(invalid.statusCode, 400);
  assert.equal(store.snapshots.size, 0);
  assert.equal(store.calls.sheetWrites, 0);
});

test("QA target manager reads without writing and saves one reviewed snapshot", async () => {
  const { call, store } = harness({ snapshotMode: true });
  const opened = await call("training-targets", { token: "training-a", query: { eventId: "EVENT-1" } });
  assert.equal(opened.statusCode, 200);
  assert.equal(opened.body.items.length, 2);
  assert.equal(store.calls.saved, 0);
  assert.equal(store.calls.sheetWrites, 0);
  const selection = { preset: "manual", includeAdministrativeStaff: true, includeHourlyInstructors: true,
    department: "", includeStaffIds: ["QA001"], excludeStaffIds: ["QA002"] };
  const reviewedTargets = selectTrainingTargets(directory, selection).members
    .map(({ staffId, name, position, department }) => ({ staffId, name, position, department }));
  const body = { eventId: "EVENT-1", revision: opened.body.revision, targetSelection: selection, reviewedTargets,
    targetDetails: [{ staffId: "QA002", targetStatus: "제외", required: false, excludedReason: "연수 대상 제외" }] };
  assert.equal((await call("training-targets-batch-save", { token: "training-b", method: "POST", body })).statusCode, 403);
  assert.equal(store.calls.saved, 0);
  assert.equal((await call("training-targets-batch-save", { token: "training-a", method: "POST", body })).statusCode, 200);
  const snapshot = store.snapshots.get("EVENT-1");
  assert.deepEqual(snapshot.targetStaffIds, ["QA001"]);
  assert.equal(snapshot.targetSnapshot.members.find((person) => person.staffId === "QA002").excludedReason, "연수 대상 제외");
  assert.equal(store.calls.sheetWrites, 0);
  assert.equal((await call("training-targets-batch-save", { token: "training-a", method: "POST", body })).statusCode, 409);
  assert.equal((await call("training-targets-batch-save", { token: "training-a", method: "POST", body: {
    ...body, revision: (await call("training-targets", { token: "training-a", query: { eventId: "EVENT-1" } })).body.revision,
    targetSelection: { ...selection, includeStaffIds: ["UNKNOWN"] },
  } })).statusCode, 400);
});

test("QA target manager rejects a changed canonical roster after review", async () => {
  const { call, store } = harness({ snapshotMode: true });
  const opened = await call("training-targets", { token: "training-a", query: { eventId: "EVENT-1" } });
  const selection = { preset: "manual", includeAdministrativeStaff: true, includeHourlyInstructors: true,
    department: "", includeStaffIds: ["QA001"], excludeStaffIds: ["QA002"] };
  const result = await call("training-targets-batch-save", { token: "training-a", method: "POST", body: {
    eventId: "EVENT-1", revision: opened.body.revision, targetSelection: selection, reviewedTargets: [],
  } });
  assert.equal(result.statusCode, 409);
  assert.equal(store.calls.saved, 0);
});

test("QA legacy row writer cannot race with the reviewed snapshot save", async () => {
  const { call, store } = harness({ snapshotMode: true });
  const result = await call("training-target-save", { token: "training-a", method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", targetStatus: "제외", required: false, excludedReason: "동시 수정",
  } });
  assert.equal(result.statusCode, 409);
  assert.equal(store.calls.saved, 0);
  assert.equal(store.calls.sheetWrites, 0);
});

test("QA and Production education create reject a staff source change after target review", async () => {
  const roster = [{ staffId: "QA001", name: "QA 교원", department: "교무부", position: "교사", employmentStatus: "재직" }];
  const selection = { preset: "all", includeAdministrativeStaff: true, includeHourlyInstructors: true,
    department: "", includeStaffIds: [], excludeStaffIds: [] };
  const reviewedTargets = selectTrainingTargets(roster, selection).members.map(({ staffId, name, position, department }) =>
    ({ staffId, name, position, department }));
  roster.push({ staffId: "QA002", name: "새 교원", department: "교무부", position: "교사", employmentStatus: "재직" });
  for (const environment of ["qa", "production"]) {
    const { call, store } = harness({ snapshotMode: true, snapshotEnvironment: environment,
      directory: async () => ({ directory: roster, stats: { duplicateStaffIds: 0 } }) });
    const created = await call("training-admin-save", { token: "training-a", method: "POST", body: {
    교육연도: "2026", 사용여부: "미사용", 상태: "예정", 교육명: "QA 변경 검증", 담당부서: "교무부",
    일자: "2026-10-07", 시작시간: "10:00", 종료시간: "11:00",
    signatureOpenAt: "2026-10-07T09:00:00+09:00", signatureCloseAt: "2026-10-07T12:00:00+09:00",
    targetSelection: selection, reviewedTargets,
    } });
    assert.equal(created.statusCode, 409);
    assert.match(created.body.message, /대상자 명단이 변경/);
    assert.equal(store.snapshots.size, 0);
    assert.equal(store.calls.sheetWrites, 0);
  }
});

test("attendance correction and cancellation enforce the same education ownership gate", async () => {
  const { call } = harness();
  const correction = { method: "POST", body: { eventId: "EVENT-1", staffId: "QA002", action: "mark-attended", reason: "현장 확인" } };
  assert.equal((await call("training-attendance-correct", { token: "training-b", ...correction })).statusCode, 403);
  assert.equal((await call("training-attendance-correct", { token: "training-a", ...correction })).statusCode, 200);
  const cancellation = { method: "POST", body: { eventId: "EVENT-1", staffId: "QA002", action: "cancel", reason: "기록 정정" } };
  assert.equal((await call("training-attendance-correct", { token: "training-b", ...cancellation })).statusCode, 403);
  assert.equal((await call("training-attendance-correct", { token: "training-a", ...cancellation })).statusCode, 200);
});

test("unowned correction hides attendance and target existence before lookup", async () => {
  const { call } = harness();
  for (const action of ["mark-attended", "cancel", "set-absence-reason"]) {
    const result = await call("training-attendance-correct", { token: "training-a", method: "POST", body: {
      eventId: "EVENT-2", staffId: "NOT-A-REAL-STAFF", action, reason: "권한 순서 확인", absenceReason: "business_trip",
    } });
    assert.equal(result.statusCode, 403);
  }
});

test("owned missing attendance target returns not found after ownership succeeds", async () => {
  const { call } = harness();
  const result = await call("training-attendance-correct", { token: "training-a", method: "POST", body: {
    eventId: "EVENT-1", staffId: "NOT-A-REAL-STAFF", action: "cancel", reason: "없는 대상 확인",
  } });
  assert.equal(result.statusCode, 404);
});

test("absence reasons persist for absent targets and clear when attendance is restored", async () => {
  const { call } = harness();
  const saved = await call("training-attendance-correct", { token: "training-a", method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA002", action: "set-absence-reason", reason: "미참석 사유 등록",
    absenceReason: "other", absenceNote: "공식 일정",
  } });
  assert.equal(saved.statusCode, 200);
  let summary = await call("training-attendance-summary", { token: "training-a", query: { eventId: "EVENT-1" } });
  let person = summary.body.rows.find((item) => item.staffId === "QA002");
  assert.deepEqual([person.status, person.absenceReason, person.absenceNote, person.absenceLabel], ["미서명", "other", "공식 일정", "기타(공식 일정)"]);

  assert.equal((await call("training-attendance-correct", { token: "training-a", method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA002", action: "mark-attended", reason: "현장 출석 확인",
  } })).statusCode, 200);
  summary = await call("training-attendance-summary", { token: "training-a", query: { eventId: "EVENT-1" } });
  person = summary.body.rows.find((item) => item.staffId === "QA002");
  assert.deepEqual([person.status, person.absenceReason, person.absenceNote], ["서명 완료", null, ""]);

  assert.equal((await call("training-attendance-correct", { token: "training-a", method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA002", action: "cancel", reason: "출석 기록 취소",
  } })).statusCode, 200);
  summary = await call("training-attendance-summary", { token: "training-a", query: { eventId: "EVENT-1" } });
  person = summary.body.rows.find((item) => item.staffId === "QA002");
  assert.deepEqual([person.status, person.absenceReason, person.absenceNote], ["미서명", null, ""]);
});

test("absence labels preserve unknown legacy absence and format approved reasons", () => {
  assert.equal(trainingAbsenceLabel(null, ""), "미참석");
  assert.equal(trainingAbsenceLabel("business_trip", ""), "출장");
  assert.equal(trainingAbsenceLabel("other", "학교 행사"), "기타(학교 행사)");
});

test("retired event mirror endpoint cannot write or expose source rows", async () => {
  const { call } = harness();
  assert.equal((await call("training-event-mirror")).statusCode, 400);
  assert.equal((await call("training-event-mirror", { method: "POST", body: {} })).statusCode, 400);
  assert.equal("mirrorAvailable" in (await call("training-admin-list")).body, false);
});

test("admin education and canonical target management use existing Sheet schema", async () => {
  const { call, store } = harness();
  assert.equal((await call("training-admin-list")).body.items.length, 2);
  const saved = await call("training-admin-save", { method: "POST", body: Object.fromEntries(TRAINING_HEADERS.map((header, index) => [header, source().trainings[1][index]])) });
  assert.equal(saved.statusCode, 200);
  assert.equal(store.calls.saved, 1);
  const targetResult = await call("training-target-save", { method: "POST", body: { eventId: "EVENT-1", staffId: "QA002", targetStatus: "제외", required: true, excludedReason: "테스트 제외" } });
  assert.equal(targetResult.statusCode, 200);
  const excluded = (await call("training-targets", { query: { eventId: "EVENT-1" } })).body.items.find((item) => item["교직원ID"] === "QA002");
  assert.equal(excluded["대상상태"], "제외");
  assert.equal(excluded["필수여부"], "N");
});

test("group submission validates every target and creates one private image plus two atomic rows", async () => {
  const { call, store } = harness();
  const challenge = issueQrChallenge({ eventGroupId: "GROUP-1", secret, now: now().getTime() });
  const check = await call("training-attendance-check", { token: "staff", query: { eventGroupId: "GROUP-1", challenge, staffId: "QA002" } });
  assert.equal(check.statusCode, 200);
  assert.equal((await call("training-attendance-check", { token: "homeroom", query: { eventGroupId: "GROUP-1", challenge } })).statusCode, 200);
  assert.equal(check.body.canSubmit, true);
  assert.equal(JSON.stringify(check.body).includes("QA002"), false);
  const signed = await call("training-attendance-submit", { token: "staff", method: "POST", body: { eventGroupId: "GROUP-1", challenge, staffId: "QA002", signature: `data:image/png;base64,${inkPng().toString("base64")}` } });
  assert.equal(signed.statusCode, 200);
  assert.equal(signed.body.eventIds.length, 2);
  assert.equal(store.calls.uploads, 1);
  assert.equal(store.calls.appended, 1);
  assert.equal(store.values.signatures.length, 3);
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: { eventGroupId: "GROUP-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` } })).statusCode, 409);
});

test("group submission blocks all rows when one event is not targeted", async () => {
  const { call, store } = harness();
  const challenge = issueQrChallenge({ eventGroupId: "GROUP-1", secret, now: now().getTime() });
  store.values.targets = store.values.targets.filter((row) => row[0] !== "EVENT-2");
  const result = await call("training-attendance-submit", { token: "staff", method: "POST", body: { eventGroupId: "GROUP-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` } });
  assert.equal(result.statusCode, 409);
  assert.equal(store.calls.uploads, 0);
  assert.equal(store.calls.appended, 0);
});

test("concurrent submissions reserve the same event and staff only once", async () => {
  const { call, store } = harness();
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const body = { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  const results = await Promise.all([call("training-attendance-submit", { token: "staff", method: "POST", body }), call("training-attendance-submit", { token: "staff", method: "POST", body })]);
  assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
  assert.equal(store.calls.appended, 1);
  assert.equal(store.values.signatures.length, 2);
});

test("pending lock cannot be replaced after lease time and a retry cannot cancel it", async () => {
  const db = fakeDb();
  const first = await reserveAttendance(db, ["EVENT-1"], "QA001", 0);
  await assert.rejects(reserveAttendance(db, ["EVENT-1"], "QA001", 16 * 60 * 1000), AttendanceConflictError);
  await assert.rejects(cancelAttendanceLock(db, "EVENT-1", "QA001", "ADMIN"), AttendanceConflictError);
  await finishAttendance(first, "completed");
  await assert.rejects(reserveAttendance(db, ["EVENT-1"], "QA001", 17 * 60 * 1000), AttendanceConflictError);
});

test("a delayed upload cannot overlap a second attendance submission", async () => {
  let clock = now();
  const store = fakeStore();
  const originalUpload = store.uploadSignature;
  let releaseUpload;
  let enteredUpload;
  const started = new Promise((resolve) => { enteredUpload = resolve; });
  const blocked = new Promise((resolve) => { releaseUpload = resolve; });
  store.uploadSignature = async (...args) => { enteredUpload(); await blocked; return originalUpload(...args); };
  const { call } = harness({ store, now: () => clock });
  const signature = `data:image/png;base64,${inkPng().toString("base64")}`;
  const firstChallenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: clock.getTime() });
  const first = call("training-attendance-submit", { token: "staff", method: "POST", body: { eventId: "EVENT-1", challenge: firstChallenge, signature } });
  await started;
  clock = new Date(clock.getTime() + 16 * 60 * 1000);
  const secondChallenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: clock.getTime() });
  const second = await call("training-attendance-submit", { token: "staff", method: "POST", body: { eventId: "EVENT-1", challenge: secondChallenge, signature } });
  assert.equal(second.statusCode, 409);
  releaseUpload();
  assert.equal((await first).statusCode, 200);
  assert.equal(store.calls.appended, 1);
});

test("existing Sheet updates touch only managed columns", () => {
  const changes = managedCellUpdates(17, 4, ["eventId", "교육명"], { eventId: "EVENT-1", "교육명": "수정" }, ["eventId", "운영 수식", "교육명"]);
  assert.deepEqual(changes.map((change) => change.updateCells.start.columnIndex), [0, 2]);
  assert.equal(changes.every((change) => change.updateCells.rows[0].values.length === 1), true);
});

test("training input rejects impossible dates and clock times", () => {
  const fields = Object.fromEntries(TRAINING_HEADERS.map((header, index) => [header, source().trainings[1][index]]));
  assert.throws(() => validateTrainingInput({ ...fields, "일자": "2026-02-31" }), RangeError);
  assert.throws(() => validateTrainingInput({ ...fields, "시작시간": "25:00" }), RangeError);
  assert.throws(() => validateTrainingInput({ ...fields, "종료시간": "09:00" }), RangeError);
});

test("stale pending without a Sheet row becomes retryable only for an administrator", async () => {
  const { call, db, store } = harness();
  const reservation = await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  store.listSignatureFilesByRequest = async () => [{ id: "PRIVATE_FILE_1" }];
  const query = { eventId: "EVENT-1", staffId: "QA001" };
  assert.equal((await call("training-attendance-recovery-candidates", { token: "staff" })).statusCode, 403);
  assert.deepEqual((await call("training-attendance-recovery-candidates")).body.items.map((item) => item.eventId), ["EVENT-1"]);
  assert.equal((await call("training-attendance-recovery-check", { token: "staff", query })).statusCode, 403);
  const checked = await call("training-attendance-recovery-check", { query });
  assert.deepEqual([checked.statusCode, checked.body.status, checked.body.orphanFileCount], [200, "retryable", 1]);
  const applied = await call("training-attendance-recovery-apply", { method: "POST", body: query });
  assert.deepEqual([applied.statusCode, applied.body.status], [200, "retryable"]);
  assert.equal((await reservation.refs[0].get()).data().state, "failed");
  assert.deepEqual((await reservation.refs[0].get()).data().orphanFileIds, ["PRIVATE_FILE_1"]);
  await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime());
});

test("stale pending with exactly one active Sheet row becomes completed", async () => {
  const { call, db, store } = harness();
  const reservation = await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: "SIG-1", eventId: "EVENT-1", "교직원ID": "QA001", "상태": "완료", "취소여부": "N" }));
  const applied = await call("training-attendance-recovery-apply", { method: "POST", body: { eventId: "EVENT-1", staffId: "QA001" } });
  assert.deepEqual([applied.statusCode, applied.body.status], [200, "completed"]);
  assert.deepEqual((await reservation.refs[0].get()).data().signatureIds, ["SIG-1"]);
  assert.equal((await reservation.refs[0].get()).data().originalRequestId, reservation.requestId);
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body: { eventId: "EVENT-1", staffId: "QA001" } })).statusCode, 409);
  assert.equal(store.calls.uploads, 0);
});

test("duplicate or partially recorded group stays in manual review", async () => {
  const duplicated = harness();
  await reserveAttendance(duplicated.db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  duplicated.store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: "SIG-1", eventId: "EVENT-1", "교직원ID": "QA001", "상태": "완료" }));
  duplicated.store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: "SIG-2", eventId: "EVENT-1", "교직원ID": "QA001", "상태": "완료" }));
  const query = { eventId: "EVENT-1", staffId: "QA001" };
  assert.equal((await duplicated.call("training-attendance-recovery-check", { query })).body.status, "manual-review-required");
  assert.equal((await duplicated.call("training-attendance-recovery-apply", { method: "POST", body: query })).statusCode, 409);
  const grouped = harness();
  await reserveAttendance(grouped.db, ["EVENT-1", "EVENT-2"], "QA001", now().getTime() - 16 * 60 * 1000);
  grouped.store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: "SIG-3", eventId: "EVENT-1", "교직원ID": "QA001", "상태": "완료" }));
  assert.equal((await grouped.call("training-attendance-recovery-check", { query })).body.status, "manual-review-required");
  assert.equal((await grouped.call("training-attendance-recovery-apply", { method: "POST", body: query })).statusCode, 409);
});

test("a fully recorded group is reconciled together, while a public orphan is blocked", async () => {
  const grouped = harness();
  const reservation = await reserveAttendance(grouped.db, ["EVENT-1", "EVENT-2"], "QA001", now().getTime() - 16 * 60 * 1000);
  for (const [index, eventId] of ["EVENT-1", "EVENT-2"].entries()) {
    grouped.store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: `SIG-${index}`, eventId, "교직원ID": "QA001", "상태": "완료" }));
  }
  const query = { eventId: "EVENT-1", staffId: "QA001" };
  assert.equal((await grouped.call("training-attendance-recovery-apply", { method: "POST", body: query })).body.status, "completed");
  assert.equal((await reservation.refs[0].get()).data().state, "completed");
  assert.equal((await reservation.refs[1].get()).data().state, "completed");
  assert.deepEqual((await reservation.refs[0].get()).data().signatureIds, ["SIG-0"]);
  assert.deepEqual((await reservation.refs[1].get()).data().signatureIds, ["SIG-1"]);
  const exposed = harness();
  await reserveAttendance(exposed.db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  exposed.store.listSignatureFilesByRequest = async () => [{ id: "FILE123", private: false }];
  assert.equal((await exposed.call("training-attendance-recovery-check", { query })).body.status, "manual-review-required");
  assert.equal((await exposed.call("training-attendance-recovery-apply", { method: "POST", body: query })).statusCode, 409);
});

test("a stale request that entered Sheet append cannot be unlocked from a zero-row read", async () => {
  const { call, db } = harness();
  const started = now().getTime() - 17 * 60 * 1000;
  const reservation = await reserveAttendance(db, ["EVENT-1"], "QA001", started);
  await markAttendanceAppendStarted(reservation, started + 60 * 1000);
  const query = { eventId: "EVENT-1", staffId: "QA001" };
  assert.equal((await call("training-attendance-recovery-check", { query })).body.status, "manual-review-required");
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body: query })).statusCode, 409);
  assert.equal((await reservation.refs[0].get()).data().state, "pending");
});

test("administrator-reviewed release of an uncertain zero-row append requires age and reason", async () => {
  const { call, db } = harness();
  const started = now().getTime() - 32 * 60 * 1000;
  const reservation = await reserveAttendance(db, ["EVENT-1"], "QA001", started);
  await markAttendanceAppendStarted(reservation, started + 60 * 1000);
  const body = { eventId: "EVENT-1", staffId: "QA001" };
  const checked = await call("training-attendance-recovery-check", { query: body });
  assert.deepEqual([checked.body.status, checked.body.canReviewedRetry], ["manual-review-required", true]);
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body })).statusCode, 409);
  const applied = await call("training-attendance-recovery-apply", { method: "POST", body: {
    ...body, confirmedNoInflight: true, reason: "함수 종료와 Sheet 반영 여부 확인",
  } });
  assert.deepEqual([applied.statusCode, applied.body.status, applied.body.reviewedRelease], [200, "retryable", true]);
  assert.equal((await reservation.refs[0].get()).data().state, "failed");
});

test("stale retry reuses the original private PNG after Sheet append failed", async () => {
  const store = fakeStore();
  const files = new Map();
  let uploads = 0;
  let failAppend = true;
  let clock = now();
  store.uploadSignature = async (_bytes, _eventId, _time, requestId) => {
    if (!files.has(requestId)) files.set(requestId, `PRIVATE_FILE_${++uploads}`);
    return files.get(requestId);
  };
  store.listSignatureFilesByRequest = async (requestId) => files.has(requestId) ? [{ id: files.get(requestId), private: true }] : [];
  store.downloadSignature = async (fileId) => {
    assert.equal([...files.values()].includes(fileId), true);
    return inkPng();
  };
  store.appendSignatures = async (records) => {
    if (failAppend) { failAppend = false; throw new Error("simulated Sheet append failure"); }
    records.forEach((record) => store.values.signatures.push(row(SIGNATURE_HEADERS, record)));
  };
  const { call, db } = harness({ store, now: () => clock });
  const body = () => ({ eventId: "EVENT-1", challenge: issueQrChallenge({ eventId: "EVENT-1", secret, now: clock.getTime() }),
    signature: `data:image/png;base64,${inkPng().toString("base64")}` });
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: body() })).statusCode, 503);
  const original = [...db.records.values()].find((item) => item.eventId === "EVENT-1");
  assert.equal(uploads, 1);
  clock = new Date(clock.getTime() + 31 * 60 * 1000);
  const recoveryBody = { eventId: "EVENT-1", staffId: "QA001", confirmedNoInflight: true, reason: "함수 종료와 Sheet 미반영 확인" };
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body: recoveryBody })).body.status, "retryable");
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: body() })).statusCode, 200);
  const completed = [...db.records.values()].find((item) => item.eventId === "EVENT-1");
  const records = store.values.signatures.slice(1).filter((cells) => cells[SIGNATURE_HEADERS.indexOf("eventId")] === "EVENT-1");
  assert.equal(uploads, 1, "retry must reuse the original PNG instead of uploading another");
  assert.equal(records.length, 1);
  assert.equal(records[0][SIGNATURE_HEADERS.indexOf("서명파일ID")], files.get(original.requestId));
  assert.equal(completed.state, "completed");
  assert.notEqual(completed.requestId, original.requestId);
  assert.equal(completed.originalRequestId, original.requestId);
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body: recoveryBody })).statusCode, 409);
  assert.equal(uploads, 1);
});

test("stale group retry keeps one PNG shared by both completed event rows", async () => {
  const store = fakeStore();
  const files = new Map();
  let uploads = 0;
  let failAppend = true;
  let clock = now();
  store.uploadSignature = async (_bytes, _eventId, _time, requestId) => {
    if (!files.has(requestId)) files.set(requestId, `PRIVATE_FILE_${++uploads}`);
    return files.get(requestId);
  };
  store.listSignatureFilesByRequest = async (requestId) => files.has(requestId) ? [{ id: files.get(requestId), private: true }] : [];
  store.downloadSignature = async () => inkPng();
  store.appendSignatures = async (records) => {
    if (failAppend) { failAppend = false; throw new Error("simulated group Sheet append failure"); }
    records.forEach((record) => store.values.signatures.push(row(SIGNATURE_HEADERS, record)));
  };
  const { call, db } = harness({ store, now: () => clock });
  const body = () => ({ eventGroupId: "GROUP-1", challenge: issueQrChallenge({ eventGroupId: "GROUP-1", secret, now: clock.getTime() }),
    signature: `data:image/png;base64,${inkPng().toString("base64")}` });
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: body() })).statusCode, 503);
  const originalRequestId = [...db.records.values()].find((item) => item.eventId === "EVENT-1").requestId;
  clock = new Date(clock.getTime() + 31 * 60 * 1000);
  const recoveryBody = { eventId: "EVENT-1", staffId: "QA001", confirmedNoInflight: true, reason: "그룹 append 미반영 확인" };
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body: recoveryBody })).body.status, "retryable");
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: body() })).statusCode, 200);
  const records = store.values.signatures.slice(1);
  assert.equal(uploads, 1);
  assert.deepEqual(records.map((cells) => cells[SIGNATURE_HEADERS.indexOf("eventId")]).sort(), ["EVENT-1", "EVENT-2"]);
  assert.equal(new Set(records.map((cells) => cells[SIGNATURE_HEADERS.indexOf("서명파일ID")])).size, 1);
  assert.equal(records[0][SIGNATURE_HEADERS.indexOf("서명파일ID")], files.get(originalRequestId));
  assert.equal([...db.records.values()].filter((item) => item.state === "completed" && item.originalRequestId === originalRequestId).length, 2);
});

test("cancelled attendance starts a new storage lineage, even when retried as a group", async () => {
  const { db, call, store } = harness();
  const old = await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime());
  await finishAttendance(old, "failed");
  const completed = await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime());
  await finishAttendance(completed, "completed");
  await cancelAttendanceLock(db, "EVENT-1", "QA001", "ADMIN");
  const fresh = await reserveAttendance(db, ["EVENT-1", "EVENT-2"], "QA001", now().getTime());
  assert.deepEqual(fresh.priorRequestIds, []);
  assert.equal(fresh.originalRequestId, fresh.requestId);
  assert.deepEqual((await fresh.refs[0].get()).data().orphanAttempts, []);
  assert.equal((await fresh.refs[0].get()).data().historicalOrphanAttempts[0].requestId, old.requestId);
  store.listSignatureFilesByRequest = async (requestId) => requestId === old.requestId ?
    [{ id: "OLD_AUDIT_FILE", private: true }] : [];
  await finishAttendance(fresh, "failed");
  const audit = await call("training-attendance-recovery-check", { query: { eventId: "EVENT-1", staffId: "QA001" } });
  assert.equal(audit.body.orphanFiles.some((file) => file.fileId === "OLD_AUDIT_FILE"), true);
  const retry = await reserveAttendance(db, ["EVENT-1", "EVENT-2"], "QA001", now().getTime());
  assert.deepEqual(retry.priorRequestIds, [fresh.requestId]);
  assert.equal(retry.originalRequestId, fresh.requestId);
});

test("legacy failed requests across a Seoul year boundary reuse the original PNG", async () => {
  const store = fakeStore();
  const lookups = [];
  const originalFileId = "PRIVATE_2026_PNG";
  store.listSignatureFilesByRequest = async (requestId, context) => {
    lookups.push({ requestId, context });
    return requestId === first.requestId && !context.year ? [{ id: originalFileId, private: true }] : [];
  };
  store.downloadSignature = async () => inkPng();
  store.values.trainings[1] = event("EVENT-1", { 일자: "2027-01-01", 교육연도: "2027",
    signatureOpenAt: "2027-01-01T00:00:00+09:00", signatureCloseAt: "2027-01-01T23:59:00+09:00" });
  let clock = new Date("2026-12-31T16:00:00.000Z");
  const { call, db } = harness({ store, now: () => clock });
  const first = await reserveAttendance(db, ["EVENT-1"], "QA001", Date.parse("2026-12-31T14:30:00.000Z"));
  await finishAttendance(first, "failed");
  const second = await reserveAttendance(db, ["EVENT-1"], "QA001", clock.getTime());
  const legacy = (await second.refs[0].get()).data();
  delete legacy.originalRequestId;
  delete legacy.originalCreatedAt;
  delete legacy.legacyYearLookup;
  await second.refs[0].set(legacy);
  clock = new Date(clock.getTime() + 31 * 60 * 1000);
  const recovered = await call("training-attendance-recovery-apply", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001",
  } });
  assert.equal(recovered.body.status, "retryable");
  assert.equal((await second.refs[0].get()).data().legacyYearLookup, true);
  const body = { eventId: "EVENT-1", challenge: issueQrChallenge({ eventId: "EVENT-1", secret, now: clock.getTime() }),
    signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 200);
  assert.equal(store.calls.uploads, 0);
  assert.equal(store.values.signatures[1][SIGNATURE_HEADERS.indexOf("서명파일ID")], originalFileId);
  assert.equal(lookups.some((lookup) => lookup.requestId === first.requestId && !lookup.context.year), true);
  assert.equal((await second.refs[0].get()).data().originalRequestId, first.requestId);
});

test("stale retry creates a PNG only when the original object and Sheet row are absent", async () => {
  const store = fakeStore();
  const files = new Map();
  let uploads = 0;
  let clock = now();
  let failAppend = true;
  store.uploadSignature = async (_bytes, _eventId, _time, requestId) => {
    if (!files.has(requestId)) files.set(requestId, `PRIVATE_FILE_${++uploads}`);
    return files.get(requestId);
  };
  store.listSignatureFilesByRequest = async (requestId) => files.has(requestId) ? [{ id: files.get(requestId), private: true }] : [];
  store.appendSignatures = async (records) => {
    if (failAppend) { failAppend = false; throw new Error("simulated Sheet append failure"); }
    records.forEach((record) => store.values.signatures.push(row(SIGNATURE_HEADERS, record)));
  };
  const { call, db } = harness({ store, now: () => clock });
  const body = () => ({ eventId: "EVENT-1", challenge: issueQrChallenge({ eventId: "EVENT-1", secret, now: clock.getTime() }),
    signature: `data:image/png;base64,${inkPng().toString("base64")}` });
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: body() })).statusCode, 503);
  const originalRequestId = [...db.records.values()].find((item) => item.eventId === "EVENT-1").requestId;
  files.clear();
  clock = new Date(clock.getTime() + 31 * 60 * 1000);
  assert.equal((await call("training-attendance-recovery-apply", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", confirmedNoInflight: true, reason: "Sheet와 Drive 모두 미반영 확인",
  } })).body.status, "retryable");
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body: body() })).statusCode, 200);
  assert.equal(uploads, 2);
  assert.equal(files.size, 1);
  assert.equal(files.has(originalRequestId), true);
  assert.equal(store.values.signatures.length, 2);
});

test("fresh and completed reservations cannot be recovered", async () => {
  const fresh = harness();
  await reserveAttendance(fresh.db, ["EVENT-1"], "QA001", now().getTime() - 60 * 1000);
  const query = { eventId: "EVENT-1", staffId: "QA001" };
  assert.equal((await fresh.call("training-attendance-recovery-check", { query })).body.status, "not-stale");
  assert.equal((await fresh.call("training-attendance-recovery-apply", { method: "POST", body: query })).statusCode, 409);
  const done = harness();
  const reservation = await reserveAttendance(done.db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  await finishAttendance(reservation, "completed");
  assert.equal((await done.call("training-attendance-recovery-check", { query })).body.status, "not-pending");
  assert.equal((await done.call("training-attendance-recovery-apply", { method: "POST", body: query })).statusCode, 409);
});

test("TrainingCenterStore delegates private signature storage to the provider adapter", async () => {
  const requestId = "7b377431-4dc3-4bac-acf0-cbe7c8ea3346";
  const calls = [];
  const storage = {
    configured: true,
    healthCheck: async () => ({ authReady: true, rootReady: true, rootPrivate: true,
      readReady: true, needsBootstrap: false, writeReady: null }),
    bootstrap: async () => { calls.push(["bootstrap"]); return { rootFolderId: "ROOT_FOLDER_123456", created: true }; },
    saveSignature: async (input) => { calls.push(["save", input]); return "DRIVE_FILE_123456"; },
    readSignature: async (storageKey) => { calls.push(["read", storageKey]); return inkPng(); },
    findByRequestId: async (id) => { calls.push(["find", id]); return [{ id: "DRIVE_FILE_123456", private: true }]; },
    deleteSignature: async (id) => { calls.push(["delete", id]); return true; },
  };
  const store = new TrainingCenterStore({ storage });
  assert.deepEqual(await store.inspectSignatureStorage(), { authReady: true, rootReady: true, rootPrivate: true,
    readReady: true, needsBootstrap: false, writeReady: null });
  assert.equal((await store.bootstrapSignatureStorage()).created, true);
  assert.equal(await store.uploadSignature(inkPng(), "EVENT-1", now(), requestId), "DRIVE_FILE_123456");
  assert.equal((await store.downloadSignature("DRIVE_FILE_123456")).length > 100, true);
  assert.equal((await store.listSignatureFilesByRequest(requestId))[0].private, true);
  assert.deepEqual(calls.map(([action]) => action), ["bootstrap", "save", "read", "find"]);
});
test("short QR secret and missing signature storage fail as configuration errors", async () => {
  const short = harness({ secret: "short" });
  assert.equal((await short.call("training-qr", { query: { eventId: "EVENT-1" } })).statusCode, 503);
  const missing = harness();
  missing.store.assertSignatureStorageConfigured = () => { throw new TrainingSourceNotReadyError(); };
  assert.equal((await missing.call("training-qr", { query: { eventId: "EVENT-1" } })).statusCode, 503);
});

test("QR issuance requires authenticated private bootstrapped storage without writes", async () => {
  const failures = [
    { authReady: true, rootReady: false, rootPrivate: false, readReady: false, needsBootstrap: true },
    { authReady: false, rootReady: false, rootPrivate: false, readReady: false, needsBootstrap: false },
    { authReady: true, rootReady: true, rootPrivate: false, readReady: false, needsBootstrap: false },
  ];
  for (const state of failures) {
    const { call, db, store } = harness();
    store.inspectSignatureStorage = async () => state;
    const result = await call("training-qr", { query: { eventId: "EVENT-1" } });
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.needsBootstrap, state.needsBootstrap);
    assert.equal(result.body.path, undefined);
    assert.deepEqual(store.calls, { uploads: 0, appended: 0, saved: 0, sheetWrites: 0, bootstraps: 0 });
    assert.equal(db.records.size, 0);
  }
  const ready = await harness().call("training-qr", { query: { eventId: "EVENT-1" } });
  assert.equal(ready.statusCode, 200);
  assert.equal(ready.body.path.startsWith("/training/attendance/EVENT-1?challenge="), true);
});

test("Phase 2 admin GET rejects unapproved Preview before canonical directory or Sheet reads", async () => {
  const prior = process.env.VERCEL_GIT_COMMIT_REF;
  const workbook = process.env.QA_STAFF_ROSTER_SOURCE_SPREADSHEET_ID;
  try {
    delete process.env.APP_ENV;
    process.env.VERCEL_GIT_COMMIT_REF = "feature/other";
    delete process.env.QA_STAFF_ROSTER_SOURCE_SPREADSHEET_ID;
    let directoryReads = 0;
    const { call, store } = harness({ directory: async () => { directoryReads += 1; return { directory, stats: { duplicateStaffIds: 0 } }; } });
    for (const resource of ["training-admin-list", "training-targets", "training-final-sheet"]) {
      const result = await call(resource, { query: { eventId: "EVENT-1" } });
      assert.equal(result.statusCode, 503);
      assert.equal(result.body.code, "ENVIRONMENT_UNRESOLVED");
    }
    assert.equal(directoryReads, 0);
    assert.deepEqual(store.calls, { uploads: 0, appended: 0, saved: 0, sheetWrites: 0, bootstraps: 0 });
    delete process.env.APP_ENV;
    process.env.VERCEL_GIT_COMMIT_REF = "feature/training-center-phase2";
    process.env.QA_STAFF_ROSTER_SOURCE_SPREADSHEET_ID = "QA_WORKBOOK_TEST_ONLY";
    assert.equal((await call("training-admin-list")).statusCode, 503);
    assert.equal(directoryReads, 0);
    assert.equal((await call("training-admin-save", { method: "POST", body: {} })).statusCode, 503);
  } finally {
    process.env.APP_ENV = "qa";
    if (prior === undefined) delete process.env.VERCEL_GIT_COMMIT_REF; else process.env.VERCEL_GIT_COMMIT_REF = prior;
    if (workbook === undefined) delete process.env.QA_STAFF_ROSTER_SOURCE_SPREADSHEET_ID; else process.env.QA_STAFF_ROSTER_SOURCE_SPREADSHEET_ID = workbook;
  }
});

test("Sheet append uncertainty keeps the lock pending; committed response reconciles", async () => {
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const body = { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  const before = harness({ appendMode: "before" });
  assert.equal((await before.call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 503);
  assert.equal([...before.db.records.values()].some((item) => item.state === "pending" && item.appendStartedAt && item.uploadedFileId === "PRIVATE_FILE_1"), true);
  assert.equal(before.store.values.signatures.length, 1);
  assert.equal((await before.call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 409);
  const after = harness({ appendMode: "after" });
  assert.equal((await after.call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 200);
  assert.equal(after.store.values.signatures.length, 2);
});

test("storage response loss with unknown key remains searchable after a retry", async () => {
  const { call, db, store } = harness();
  const failedRequestIds = [];
  store.uploadSignature = async (_bytes, _eventId, _now, requestId) => { failedRequestIds.push(requestId); throw new Error("simulated storage response loss"); };
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const body = { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 503);
  store.listSignatureFilesByRequest = async (requestId) => requestId === failedRequestIds[0] ? [{ id: "PRIVATE_FILE_2", private: true }] : [];
  const query = { eventId: "EVENT-1", staffId: "QA001" };
  assert.equal((await call("training-attendance-recovery-check", { query })).body.status, "orphan-candidate");
  const retry = await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  assert.equal((await retry.refs[0].get()).data().orphanAttempts[0].requestId, failedRequestIds[0]);
  const checked = await call("training-attendance-recovery-check", { query });
  assert.deepEqual(checked.body.orphanFiles, [{ fileId: "PRIVATE_FILE_2", private: true }]);
});

test("administrator correction also preserves an uncertain Sheet append", async () => {
  const { call, db } = harness({ appendMode: "before" });
  const result = await call("training-attendance-correct", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", action: "mark-attended", reason: "현장 확인",
  } });
  assert.equal(result.statusCode, 503);
  assert.equal([...db.records.values()].some((item) => item.state === "pending" && item.appendStartedAt), true);
});

test("QA atomic ledger failure with zero read-back releases a failed lock", async () => {
  const { call, db, store } = harness({ appendMode: "before" });
  store.usesFirestoreSignatureLedger = true;
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const body = { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  const result = await call("training-attendance-submit", { token: "staff", method: "POST", body });
  assert.equal(result.statusCode, 503);
  assert.equal([...db.records.values()].some((item) => item.state === "failed"), true);
  assert.equal([...db.records.values()].some((item) => item.state === "pending"), false);
});

test("admin cancellation cannot rewrite a Sheet row while recovery owns a pending lock", async () => {
  const { call, db, store } = harness();
  await reserveAttendance(db, ["EVENT-1"], "QA001", now().getTime() - 16 * 60 * 1000);
  store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: "SIG-1", eventId: "EVENT-1", "교직원ID": "QA001", "상태": "완료" }));
  const result = await call("training-attendance-correct", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", action: "cancel", reason: "관리자 확인",
  } });
  assert.equal(result.statusCode, 409);
  assert.equal(store.calls.saved, 0);
});

test("final roster model and template XLSX keep the correct active image and omit excluded people", async () => {
  const parsed = parseTrainingSource(source());
  parsed.signatures.push({ signatureId: "SIG-1", eventId: "EVENT-1", eventGroupId: "GROUP-1", "교직원ID": "QA001", "서명일시": now().toISOString(), "출석방식": "qr", "서명파일ID": "PRIVATE_FILE_1", "상태": "완료", "취소여부": "N" });
  parsed.targets.find((item) => item.eventId === "EVENT-1" && item["교직원ID"] === "QA002")["제외여부"] = "Y";
  const model = finalSheetModel(parsed, directory, "EVENT-1");
  assert.deepEqual(model.counts, { target: 1, signed: 1, excluded: 1 });
  const bytes = await makeTrainingRosterXlsx(model, { readSignature: async () => inkPng() });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  assert.equal(book.worksheets[0].getCell("B4").value, "교사");
  assert.equal(book.worksheets[0].getCell("C4").value, "테스트 교직원");
  assert.equal(book.worksheets[0].getCell("E4").value, "10.6.(화)");
  assert.equal(book.worksheets[0].getCell("C5").value, null);
  assert.equal(book.worksheets[0].getImages().length, 1);
});

test("final roster and XLSX render an approved absence reason without changing attendance counts", async () => {
  const parsed = parseTrainingSource(source());
  const model = finalSheetModel(parsed, directory, "EVENT-1", [{ eventId: "EVENT-1", staffId: "QA002",
    attendanceStatus: "absent", absenceReason: "annual_leave", absenceNote: "" }]);
  assert.deepEqual(model.counts, { target: 2, signed: 0, excluded: 0 });
  assert.equal(model.rows.find((item) => item.staffId === "QA002").absenceLabel, "연가");
  const bytes = await makeTrainingRosterXlsx(model);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const rowNumber = model.rows.findIndex((item) => item.staffId === "QA002") + 4;
  assert.equal(book.worksheets[0].getCell(`D${rowNumber}`).value, "연가");
});

test("administrator PDF download uses the final model and server-side renderer", async () => {
  let rendered;
  const { call } = harness({ rosterPdf: { render: async (input) => { rendered = input; return Buffer.from("%PDF-test"); } } });
  const result = await call("training-final-sheet", { query: { eventId: "EVENT-1", download: "pdf" } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["Content-Type"], "application/pdf");
  assert.match(result.headers["Content-Disposition"], /training-roster\.pdf/);
  assert.equal(result.bytes.toString(), "%PDF-test");
  assert.match(rendered.filename, /연수등록부\.pdf$/);
  assert.deepEqual(rendered.model.rows.map((row) => row.name).sort(), ["다른 교직원", "테스트 교직원"].sort());
  assert.equal(typeof rendered.readSignature, "function");
});

test("admin correction preserves the cancelled row and records the reason and actor", async () => {
  const { call, store } = harness();
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const body = { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 200);
  const cancel = await call("training-attendance-correct", { method: "POST", body: { eventId: "EVENT-1", staffId: "QA001", action: "cancel", reason: "서명 확인 오류" } });
  assert.equal(cancel.statusCode, 200);
  assert.equal(store.values.signatures.length, 2);
  assert.equal(store.values.signatures[1][SIGNATURE_HEADERS.indexOf("취소여부")], "Y");
  assert.equal(store.values.signatures[1][SIGNATURE_HEADERS.indexOf("취소사유")], "서명 확인 오류");
  assert.equal(store.values.signatures[1][SIGNATURE_HEADERS.indexOf("정정자")], "QA001");
  const corrected = await call("training-attendance-correct", { method: "POST", body: { eventId: "EVENT-1", staffId: "QA001", action: "mark-attended", reason: "관리자 출석 확인" } });
  assert.equal(corrected.statusCode, 200);
  assert.equal(store.values.signatures.length, 3);
  assert.equal(store.values.signatures[2][SIGNATURE_HEADERS.indexOf("출석방식")], "correction");
});

test("admin correction remains successful when attendance status reconciliation fails after ledger write", async () => {
  const { call, db, store } = harness();
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const signature = `data:image/png;base64,${inkPng().toString("base64")}`;
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST",
    body: { eventId: "EVENT-1", challenge, signature } })).statusCode, 200);

  const collection = db.collection.bind(db);
  db.collection = (name) => {
    const ref = collection(name);
    if (!name.startsWith("training_attendance_status_")) return ref;
    return { ...ref, doc: (id) => ({ ...ref.doc(id), set: async () => { throw new Error("status sidecar unavailable"); } }) };
  };

  const cancel = await call("training-attendance-correct", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", action: "cancel", reason: "기록 정정",
  } });
  assert.equal(store.values.signatures[1][SIGNATURE_HEADERS.indexOf("취소여부")], "Y");
  assert.equal(cancel.statusCode, 200);
  const afterCancel = await call("training-final-sheet", { query: { eventId: "EVENT-1" } });
  assert.equal(afterCancel.body.rows.find((item) => item.staffId === "QA001").status, "미서명");

  const mark = await call("training-attendance-correct", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", action: "mark-attended", reason: "현장 확인",
  } });
  assert.equal(mark.statusCode, 200);
  const afterMark = await call("training-final-sheet", { query: { eventId: "EVENT-1" } });
  assert.equal(afterMark.body.rows.find((item) => item.staffId === "QA001").status, "서명 완료");
});

test("QA cancellation ledger race returns conflict instead of generic failure", async () => {
  const { call, store } = harness();
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const body = { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` };
  assert.equal((await call("training-attendance-submit", { token: "staff", method: "POST", body })).statusCode, 200);
  store.cancelSignature = async () => { throw new TrainingSignatureConflictError(); };
  const result = await call("training-attendance-correct", { method: "POST", body: {
    eventId: "EVENT-1", staffId: "QA001", action: "cancel", reason: "QA 경합 확인",
  } });
  assert.equal(result.statusCode, 409);
  assert.equal(result.body.code, "training-signature-conflict");
});

test("existing staff-directory router preserves admin-only default and dispatches Phase 2", async () => {
  const { handler } = harness();
  const res = response();
  await staffDirectoryHandler({ method: "GET", query: { resource: "training-admin-list" }, headers: { authorization: "Bearer staff" } }, res, { trainingPhase2Handler: handler });
  assert.equal(res.statusCode, 403);
});

test("runtime preflight is admin-only, GET-only, redacted, and write-free", async () => {
  const { call, store, db } = harness();
  assert.equal((await call("training-runtime-preflight", { token: "" })).statusCode, 401);
  assert.equal((await call("training-runtime-preflight", { token: "staff" })).statusCode, 403);
  assert.equal((await call("training-runtime-preflight", { token: "homeroom" })).statusCode, 403);
  assert.equal((await call("training-runtime-preflight", { method: "POST" })).statusCode, 405);
  for (const token of ["admin", "admin2"]) {
    const res = await call("training-runtime-preflight", { token });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["Cache-Control"], "private, no-store");
    assert.equal(res.body.ok, true);
    assert.equal(Object.values(res.body.checks).every(Boolean), true);
    assert.deepEqual(Object.keys(res.body.checks), ["qrSecretConfigured", "qrSecretValid", "signatureStorageConfigured",
      "signatureDriveAuthReady", "signatureDriveRootReady", "signatureDriveRootPrivate", "signatureStorageReadReady",
      "signatureSheetReady", "firebaseAdminReady"]);
    assert.equal(JSON.stringify(res.body).includes(secret), false);
    assert.equal(JSON.stringify(res.body).includes("FIREBASE_SERVICE_ACCOUNT"), false);
  }
  assert.deepEqual(store.calls, { uploads: 0, appended: 0, saved: 0, sheetWrites: 0, bootstraps: 0 });
  assert.equal(db.records.size, 0);
});

test("signature storage bootstrap is administrator-only, POST-only, and returns no folder identifier", async () => {
  const { call, store } = harness();
  assert.equal((await call("training-signature-storage-bootstrap", { token: "staff", method: "POST" })).statusCode, 403);
  assert.equal((await call("training-signature-storage-bootstrap")).statusCode, 405);
  const result = await call("training-signature-storage-bootstrap", { method: "POST" });
  assert.deepEqual(result.body, { ok: true, created: true });
  assert.equal(store.calls.bootstraps, 1);
  assert.equal(JSON.stringify(result.body).includes("folder"), false);
});

test("runtime preflight reports invalid config and source without exposing values", async () => {
  const short = await harness({ secret: "짧음" }).call("training-runtime-preflight");
  assert.equal(short.body.checks.qrSecretConfigured, true);
  assert.equal(short.body.checks.qrSecretValid, false);
  assert.equal(short.body.ok, false);
  const missing = harness();
  missing.store.signatureStorageConfigured = false;
  const noStorage = await missing.call("training-runtime-preflight");
  assert.equal(noStorage.body.checks.signatureStorageConfigured, false);
  assert.equal(noStorage.body.checks.signatureDriveAuthReady, false);
  assert.equal(noStorage.body.checks.signatureDriveRootReady, false);
  assert.equal(noStorage.body.checks.signatureDriveRootPrivate, false);
  assert.equal(noStorage.body.needsBootstrap, false);
  const inaccessible = harness();
  inaccessible.store.inspectSignatureStorage = async () => ({ authReady: true, rootReady: false, rootPrivate: false,
    readReady: false, needsBootstrap: true, writeReady: null });
  const needsBootstrap = await inaccessible.call("training-runtime-preflight");
  assert.equal(needsBootstrap.body.checks.signatureDriveRootReady, false);
  assert.equal(needsBootstrap.body.needsBootstrap, true);
  const badSheet = harness();
  badSheet.store.isSignatureSheetReady = async () => false;
  assert.equal((await badSheet.call("training-runtime-preflight")).body.checks.signatureSheetReady, false);
});

test("failed attendance stores stage only and logs a redacted storage category", async () => {
  const { call, db, store } = harness();
  const sensitive = "DO_NOT_LOG_SECRET_OR_SIGNATURE";
  store.uploadSignature = async () => {
    const error = new SignatureStorageError("SIGNATURE_STORAGE_SAVE", { code: "SAVE_FAILED" });
    error.message = sensitive;
    throw error;
  };
  const challenge = issueQrChallenge({ eventId: "EVENT-1", secret, now: now().getTime() });
  const originalError = console.error;
  const logs = [];
  console.error = (value) => logs.push(value);
  let result;
  try {
    result = await call("training-attendance-submit", { token: "staff", method: "POST",
      body: { eventId: "EVENT-1", challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}` } });
  } finally { console.error = originalError; }
  assert.equal(result.statusCode, 503);
  assert.equal(JSON.stringify(result.body).includes(sensitive), false);
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { event: "training_attendance_failure", stage: "SIGNATURE_STORAGE_SAVE",
    status: 0, code: "SAVE_FAILED", errorName: "SignatureStorageError", eventCount: 1 });
  assert.equal(logs[0].includes(sensitive), false);
  assert.equal(logs[0].includes("QA001"), false);
  const [lock] = db.records.values();
  assert.equal(lock.state, "failed");
  assert.equal(lock.failureCategory, "SIGNATURE_STORAGE_SAVE");
  assert.equal(JSON.stringify(lock).includes(sensitive), false);
  assert.equal(store.values.signatures.length, 1);
});

test("runtime signature source is the readiness-gated ledger", async () => {
  let ready = false;
  const store = new TrainingCenterStore({ ledger: { isReady: async () => ready }, environment: () => "production" });
  assert.equal(await store.isSignatureSheetReady(), false);
  ready = true;
  assert.equal(await store.isSignatureSheetReady(), true);
});


test("messenger links share attendance rules while expiring, revoking and rotating independently from QR", async () => {
  let clock = now().getTime();
  const store = fakeStore();
  const doc = { eventId: "EVENT-1", environment: "qa", ownerStaffId: "QA001", useStatus: "사용",
    signatureOpenAt: open, signatureCloseAt: close };
  const ref = { id: doc.eventId, get: async () => ({ id: doc.eventId, exists: true, data: () => ({ ...doc }) }) };
  store.events = new TrainingEventStore({ database: () => ({
    collection: () => ({ doc: () => ref }),
    runTransaction: async (fn) => fn({ get: () => ref.get(), update: (_, data) => Object.assign(doc, data) }),
  }) });
  const { call } = harness({ store, now: () => new Date(clock) });
  const manage = (action, token = "admin") => call("training-messenger-link", { method: "POST", token, body: { eventId: doc.eventId, action } });
  const qr = await call("training-qr", { query: { eventId: doc.eventId } });
  const issued = await manage("issue");
  assert.equal(issued.statusCode, 200);
  assert.equal(issued.body.link.expiresAt, new Date(close).toISOString());
  assert.equal((await manage("revoke", "staff")).statusCode, 403);
  const extract = (path) => new URL(path, "https://fixture.invalid").searchParams.get("challenge");
  const challenge = extract(issued.body.link.path);
  const check = (token = "staff", candidate = challenge) => call("training-attendance-check", { token, query: { eventId: doc.eventId, challenge: candidate } });
  clock += 16 * 60 * 1000;
  assert.equal((await check("staff", extract(qr.body.path))).statusCode, 403);
  assert.equal((await check()).body.canSubmit, true);
  assert.equal((await check("")).statusCode, 401);
  const targets = store.values.targets;
  store.values.targets = [TARGET_HEADERS];
  assert.equal((await check()).body.canSubmit, false);
  store.values.targets = targets;
  assert.equal((await check("staff", challenge.replace(/.$/, (v) => v === "a" ? "b" : "a"))).statusCode, 403);
  doc.useStatus = "미사용";
  assert.equal((await check()).statusCode, 403);
  assert.equal((await manage("issue")).statusCode, 409);
  doc.useStatus = "사용";
  doc.signatureCloseAt = new Date(clock).toISOString();
  assert.equal((await check()).statusCode, 403);
  doc.signatureCloseAt = close;
  const submit = () => call("training-attendance-submit", { token: "staff", method: "POST", body: {
    eventId: doc.eventId, challenge, signature: `data:image/png;base64,${inkPng().toString("base64")}`,
  } });
  assert.equal((await submit()).statusCode, 200);
  assert.equal((await submit()).statusCode, 409);
  assert.equal(store.calls.appended, 1);
  assert.equal((await manage("revoke")).body.link, null);
  assert.equal((await check()).statusCode, 403);
  assert.equal((await submit()).statusCode, 403);
  const reissued = await manage("issue");
  const replacement = extract(reissued.body.link.path);
  assert.notEqual(replacement, challenge);
  clock = Date.parse(close);
  assert.equal((await check("staff", replacement)).statusCode, 403);
});

test("attendance success reports CPR projection failure and authorized rebuild never appends or uploads", async () => {
  let recoveries = 0;
  const f = harness({ saveCprGroupStatus: async () => { throw new Error("synthetic projection failure"); }, reconcileCprStatus: async () => { recoveries++; } });
  const qr = await f.call("training-qr", { query: { eventId: "EVENT-1" } });
  const result = await f.call("training-attendance-submit", { token: "staff", method: "POST", body: { eventId: "EVENT-1", challenge: new URL(qr.body.path, "https://fixture.invalid").searchParams.get("challenge"), signature: `data:image/png;base64,${inkPng().toString("base64")}` } });
  assert.equal(result.statusCode, 200); assert.equal(result.body.ok, true); assert.equal(result.body.cprProjectionSynced, false);
  const before = { ...f.store.calls };
  const body = { eventId: "EVENT-1", staffId: "QA001", action: "reconcile-cpr", reason: "projection repair" };
  assert.equal((await f.call("training-attendance-correct", { token: "staff", method: "POST", body })).statusCode, 403);
  assert.equal((await f.call("training-attendance-correct", { token: "training-b", method: "POST", body })).statusCode, 403);
  assert.equal((await f.call("training-attendance-correct", { method: "POST", body: { ...body, staffId: "FOREIGN" } })).statusCode, 404);
  assert.equal((await f.call("training-attendance-correct", { method: "POST", body })).body.cprProjectionSynced, true);
  assert.equal(recoveries, 1); assert.equal(f.store.calls.uploads, before.uploads); assert.equal(f.store.calls.appended, before.appended);
});

test("CPR binding cannot be changed after signature history exists", async () => {
  const f = harness();
  f.store.values.signatures.push(row(SIGNATURE_HEADERS, { signatureId: "SIG-HISTORY", eventId: "EVENT-1", "교직원ID": "QA001", "상태": "취소", "취소여부": "Y" }));
  const values = Object.fromEntries(TRAINING_RUNTIME_HEADERS.map((key, index) => [key, f.store.values.trainings[1][index]]));
  const changed = await f.call("training-admin-save", { method: "POST", body: { ...values, completionTaskId: "cpr-training-2026" } });
  assert.equal(changed.statusCode, 409); assert.equal(f.store.calls.saved, 0);
});
