import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { handleNhisCheckupRequest } from "./nhisCheckupApi.js";
import { createNhisStore } from "./nhisCheckupStore.js";
import { getAssignmentId, CURRENT_SCHOOL_YEAR, CURRENT_SEMESTER } from "./staffDirectory.js";

const context = { APP_ENV: "qa", QA_FIREBASE_PROJECT_ID: "isolated-health-qa", NHIS_CHECKUP_QA_ENABLED: "true" };
const time = "2026-11-25T03:00:00.000Z";
const teacher = { uid: "teacher", staffId: "T1", roles: ["health_teacher"] };
const clerk = { uid: "clerk", staffId: "C1", roles: ["staff"] };
const staff = { uid: "staff", staffId: "S1", roles: ["staff"] };

function fixture() {
  const records = new Map();
  const read = (path) => ({ exists: records.has(path), data: () => structuredClone(records.get(path)) });
  const ref = (path) => ({ path, collection: (name) => ref(`${path}/${name}`),
    doc: (key) => ref(`${path}/${key}`), get: async () => read(path),
    where: (key, operator, value) => {
      assert.equal(operator, "==");
      const get = async () => ({ docs: [...records].filter(([name, row]) =>
        name.startsWith(`${path}/`) && !name.slice(path.length + 1).includes("/") && row[key] === value)
        .map(([name]) => ({ id: name.slice(path.length + 1), ...read(name) })) });
      return { get };
    } });
  let pending = Promise.resolve();
  const db = {
    projectId: "isolated-health-qa", collection: ref, getAll: async (...refs) => refs.map(({ path }) => read(path)),
    runTransaction(callback) {
      const run = pending.then(async () => {
        const writes = new Map();
        const result = await callback({
          get: async (ref) => { assert.equal(writes.size, 0, "Firestore requires reads before writes"); return ref.get(); },
          set: ({ path }, value) => writes.set(path, value),
          create: ({ path }, value) => { assert.ok(!records.has(path) && !writes.has(path)); writes.set(path, value); },
        });
        for (const [key, value] of writes) records.set(key, structuredClone(value));
        return result;
      });
      pending = run.catch(() => {});
      return run;
    },
  };
  const store = createNhisStore(db, context);
  const change = (actor, action, expectedRevision, values, extra = {}, timestamp = time) =>
    store.change(actor, { action, calendarYear: 2026, expectedRevision, requestId: `${action}-${expectedRevision}`,
      values, ...extra }, timestamp, async (staffId) => assert.ok(["S1", "C1"].includes(staffId)));
  records.set(`user_assignments/${getAssignmentId(clerk.uid)}`, { uid: clerk.uid, staffId: clerk.staffId,
    active: true, roles: clerk.roles, schoolYear: CURRENT_SCHOOL_YEAR, semester: CURRENT_SEMESTER });
  return { db, records, change, store };
}

test("delegation candidate discovery is health-only and a duplicate assignment blocks a grant", async () => {
  const { change, store, records } = fixture();
  const directory = async () => [{ staffId: clerk.staffId, name: "Synthetic clerk", employmentStatus: "재직" }];
  const query = { scope: "grantCandidates", calendarYear: 2026 };
  await assert.rejects(store.get(staff, query, directory), { status: 403 });
  assert.equal((await store.get(teacher, query, directory)).items[0].canGrant, true);
  records.set(`user_assignments/${getAssignmentId("duplicate")}`, {
    uid: "duplicate", staffId: clerk.staffId, active: true, schoolYear: CURRENT_SCHOOL_YEAR, semester: CURRENT_SEMESTER, roles: ["staff"],
  });
  assert.equal((await store.get(teacher, query, directory)).items[0].reason, "중복 연결");
  await assert.rejects(change(teacher, "grant", 0, { confirmed: true }, { staffId: clerk.staffId, targetUid: clerk.uid }), { status: 403 });
});

test("server-approved delegation, per-record EDI history, concurrent writes and idempotent retry", async () => {
  const { change, records } = fixture();
  const target = { staffId: clerk.staffId, targetUid: clerk.uid };
  const person = { staffId: staff.staffId };
  const first = { asOf: "2026-10-30", state: "not_examined" };
  await assert.rejects(change(clerk, "grant", 0, { confirmed: true }, target), { status: 403 });
  await assert.rejects(change(teacher, "grant", 0, { confirmed: false }, target), { status: 400 });
  await assert.rejects(change(clerk, "edi", 0, first, person), { status: 403 });
  await change(teacher, "grant", 0, { confirmed: true }, target);
  const [saved, retry] = await Promise.all([change(clerk, "edi", 0, first, person), change(clerk, "edi", 0, first, person)]);
  assert.deepEqual([saved.duplicate, retry.duplicate], [false, true]);
  await assert.rejects(change(clerk, "edi", 0, { ...first, state: "examined" }, person), { status: 409 });
  await assert.rejects(change(clerk, "edi", 1, first, person), { status: 409 });
  assert.equal(records.get("nhis_records_qa/2026_S1").edi.state, "not_examined");
  assert.equal(records.get("nhis_records_qa/2026_S1/ediRounds/2026-10-30").previous, null);
  await change(clerk, "ediCorrect", 1, { ...first, state: "examined" }, person);
  await assert.rejects(change(clerk, "ediCorrect", 1, { ...first, state: "not_eligible" }, person), { status: 409 });
  assert.equal(records.get("nhis_records_qa/2026_S1/ediRounds/2026-10-30").state, "not_examined");
  assert.equal(records.get("nhis_records_qa/2026_S1/ediRounds/2026-10-30/corrections/2").state, "examined");
  await change(teacher, "revoke", 1, { confirmed: true }, target);
  await assert.rejects(change(clerk, "edi", 1, { asOf: "2026-11-25", state: "examined" }, person), { status: 403 });
});

test("calendar windows, self-report, official status and deferral remain independent", async () => {
  const { change, store } = fixture();
  const survey = { eligibility: "eligible", plan: "already_examined" };
  await assert.rejects(change(staff, "survey", 0, survey), { status: 409 });
  await change(teacher, "settings", 0, { survey: { start: "2026-01-01", end: "2026-02-28" },
    yearEnd: { start: "2026-11-01", end: "2026-12-31" } });
  await assert.rejects(change(staff, "survey", 0, survey, { staffId: "C1" }), { status: 403 });
  const early = "2026-01-15T00:00:00Z";
  await assert.rejects(change(staff, "survey", 0, { ...survey, plan: "nhis", month: 2, plannedDate: "2026-03-15" }, {}, early), { status: 400 });
  await change(staff, "survey", 0, { ...survey, plan: "nhis", month: 3, plannedDate: "2026-03-15" }, {}, early);
  assert.equal((await store.get(staff, { calendarYear: 2026 })).item.edi, null);
  await change(teacher, "edi", 1, { asOf: "2026-11-20", state: "not_examined" }, { staffId: staff.staffId });
  await change(staff, "yearEnd", 2, { choice: "defer_requested" });
  await assert.rejects(change(teacher, "deferral", 3, { state: "processing" }, { staffId: staff.staffId }), { status: 403 });
  await change(teacher, "grant", 0, { confirmed: true }, { targetUid: clerk.uid, staffId: clerk.staffId });
  const grant = await store.get(teacher, { calendarYear: 2026, scope: "grant", targetUid: clerk.uid, staffId: clerk.staffId });
  assert.deepEqual(grant.grant, { active: true, canGrant: true, revision: 1 });
  assert.equal((await store.get(clerk, { calendarYear: 2026 }, undefined, time)).capabilities.clerk, true);
  await assert.rejects(store.get(clerk, { calendarYear: 2026, scope: "grant", targetUid: clerk.uid, staffId: clerk.staffId }), { status: 403 });
  await change(clerk, "deferral", 3, { state: "processing" }, { staffId: staff.staffId });
  await change(clerk, "deferral", 4, { state: "edi_processed", processedDate: "2026-11-25" }, { staffId: staff.staffId });
  const { item } = await store.get(staff, { calendarYear: 2026 });
  assert.equal(item.edi.state, "not_examined");
  assert.equal(item.survey.plannedDate, "2026-03-15");
  assert.equal(item.yearEnd.choice, "defer_requested");
  assert.equal(item.deferral.state, "edi_processed");
  assert.equal((await store.get(staff, { calendarYear: 2027 })).item, null);
});

test("only matching certificate and live review qualify; no evidence reference leaks", async () => {
  const { change, records, store } = fixture();
  const evidencePath = "tb_certificate_submissions_qa/receipt";
  const statusPath = "staff_submission_status_qa/S1_tb-screening-2026";
  const evidence = { environment: "qa", staffId: "S1", subjectStaffId: "S1", submissionId: "receipt",
    schoolYear: 2026, checkupDate: "2026-10-01", documentType: "흉부 X-ray 확인 자료", evidenceRoute: "nhis",
    reviewState: "confirmed", status: "completed", reviewedBy: "T1", reviewedAt: time, fileId: "private-file" };
  records.set(evidencePath, evidence);
  records.set(statusPath, { staffId: "S1", schoolYear: 2026, revision: 1, evidenceSubmissionId: "receipt" });
  records.set(`${statusPath}/confirmationHistory/1`, { action: "confirm", schoolYear: 2026,
    confirmedBy: "T1", confirmedAt: time, evidenceSubmissionId: "receipt", evidenceSnapshot: { fileId: "private-file" } });
  const link = () => change(teacher, "evidence", 0, { submissionId: "receipt" }, { staffId: "S1" });
  await assert.rejects(link(), { status: 409 });
  evidence.documentType = "국민건강보험공단 발급 건강검진확인서";
  evidence.subjectStaffId = "C1";
  await assert.rejects(link(), { status: 409 });
  evidence.subjectStaffId = "S1";
  evidence.reviewState = "invalid";
  await assert.rejects(link(), { status: 409 });
  evidence.reviewState = "confirmed";
  await link();
  const { item } = await store.get(staff, { calendarYear: 2026 });
  assert.equal(item.edi, null);
  assert.equal(item.evidenceState, "verified");
  assert.doesNotMatch(JSON.stringify(item), /receipt|private-file/);
  evidence.reviewState = "invalid";
  const rechecked = (await store.get(staff, { calendarYear: 2026 })).item;
  assert.equal(rechecked.evidenceState, "invalid");
  assert.equal(rechecked.edi, null);
});

test("management joins the active roster without writing missing records or merging unknown states", async () => {
  const { change, store, records } = fixture();
  const directory = async () => [staff, clerk].map(({ staffId }) => ({ staffId, employmentStatus: "재직" }));
  await assert.rejects(store.get(clerk, { scope: "management", calendarYear: 2026 }, directory), { status: 403 });
  await change(teacher, "settings", 0, { survey: { start: "2026-01-01", end: "2026-02-28" },
    yearEnd: { start: "2026-11-01", end: "2026-12-31" } });
  await change(clerk, "survey", 0, { eligibility: "unsure", plan: "undecided" }, {}, "2026-01-15T00:00:00Z");
  const { items } = await store.get(teacher, { scope: "management", calendarYear: 2026 }, directory);
  assert.deepEqual(items.map((item) => item.staffId), ["C1", "S1"]);
  assert.equal(items[0].planState, "undecided");
  assert.equal(items[0].surveyResponseState, "answered");
  assert.equal(items[1].eligibilityState, "unknown");
  assert.equal(items[1].surveyResponseState, "unanswered");
  assert.equal(items[1].ediState, "unknown");
  assert.equal(records.has("nhis_records_qa/2026_S1"), false);
});

test("evidence read failure returns recheck_required without changing official status", async () => {
  const { db, records } = fixture();
  records.set("nhis_records_qa/2026_S1", { staffId: "S1", calendarYear: 2026, revision: 1,
    evidence: { submissionId: "unavailable", approvalRevision: 1 }, edi: { state: "examined", asOf: "2026-11-25" } });
  const base = db.collection;
  db.collection = (name) => name === "tb_certificate_submissions_qa"
    ? { doc: () => ({ get: async () => { throw new Error("unavailable"); } }) } : base(name);
  const store = createNhisStore(db, context);
  const { item } = await store.get(staff, { calendarYear: 2026 });
  assert.equal(item.evidenceState, "recheck_required");
  assert.equal(item.edi.state, "examined");
  assert.equal(records.get("nhis_records_qa/2026_S1").revision, 1);
});

test("API fails closed before auth in production and checks trusted assignment on QA", async () => {
  const { db } = fixture();
  async function call(env, access, body) {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
    await handleNhisCheckupRequest({ method: "POST", body }, res, { context: env, auth: async () => access() });
    return res.code;
  }
  assert.equal(await call({ APP_ENV: "production", NHIS_CHECKUP_QA_ENABLED: "true" }, () => assert.fail()), 503);
  assert.equal(await call(context, () => ({ ok: false, status: 401 })), 401);
  assert.equal(await call(context, () => ({ ok: true, db, staffId: "S1", roles: ["training_admin"], submitter: { uid: "staff" } })), 403);
  assert.equal(await call(context, () => ({ ok: true, db, staffId: "S1", roles: ["staff"], submitter: { uid: "staff" } }),
    { action: "grant", roles: ["health_teacher"] }), 400);
  assert.throws(() => createNhisStore({ projectId: "sehwa-health-portal-v2" }, context));
});

test("deferral export enforces clerk delegation, canonical scope and literal XLSX cells", async () => {
  const { db, records, change } = fixture();
  const target = { targetUid: clerk.uid, staffId: clerk.staffId };
  const directory = async () => ({ directory: [
    { staffId: "S1", name: "=1+1", department: "+example", employmentStatus: "재직" },
    { staffId: "C1", name: "Example", department: "Office", employmentStatus: "재직" },
    { staffId: "OLD", name: "Inactive", employmentStatus: "퇴직" },
  ] });
  for (const staffId of ["S1", "C1", "OLD"]) {
    records.set(`nhis_records_qa/2026_${staffId}`, { staffId, calendarYear: 2026, revision: 1,
      yearEnd: { choice: "defer_requested", ...(staffId === "C1" ? { submittedAt: time } : {}) },
      deferral: staffId === "C1" ? { state: "edi_processed", processedDate: "2026-11-25" } : null,
      evidence: { submissionId: "do-not-export" },
    });
  }
  records.set("nhis_records_qa/2026_S1/history/1", {
    action: "yearEnd", timestamp: "2026-11-24T16:00:00Z", revision: 1,
    after: { yearEnd: { choice: "defer_requested" } },
  });
  async function call(actor, range, staffIds) {
    const headers = {};
    const res = { setHeader(key, value) { headers[key] = value; }, status(code) { this.code = code; return this; },
      json(data) { this.data = data; }, send(data) { this.data = data; } };
    await handleNhisCheckupRequest({ method: "POST", query: { scope: "deferralExport" },
      body: { calendarYear: 2026, range, ...(staffIds ? { staffIds } : {}) } }, res, { context, directory,
      auth: async () => ({ ok: true, db, staffId: actor.staffId, roles: actor.roles, submitter: { uid: actor.uid } }) });
    return { ...res, headers };
  }
  assert.equal((await call(teacher, "all")).code, 403);
  assert.equal((await call(staff, "all")).code, 403);
  await change(teacher, "grant", 0, { confirmed: true }, target);
  for (const [range, ids, count] of [["all", undefined, 2], ["pending", undefined, 1],
    ["completed", undefined, 1], ["selected", ["S1"], 1]]) {
    const result = await call(clerk, range, ids);
    assert.equal(result.code, 200);
    assert.match(result.headers["Content-Type"], /spreadsheetml/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(result.data);
    const sheet = book.worksheets[0];
    assert.equal(sheet.rowCount, count + 1);
    assert.deepEqual(sheet.getRow(1).values.slice(1), ["연번", "성명", "부서", "검진 연도", "신청일", "처리 상태", "처리일"]);
    assert.doesNotMatch(JSON.stringify(sheet.getSheetValues()), /do-not-export|Inactive/);
    if (range === "selected") {
      assert.equal(sheet.getCell("B2").type, ExcelJS.ValueType.String);
      assert.equal(sheet.getCell("B2").value, "=1+1");
      assert.equal(sheet.getCell("C2").value, "+example");
      assert.equal(sheet.getCell("E2").value, "2026-11-25");
    }
  }
  assert.equal((await call(clerk, "selected", ["OLD"])).code, 400);
  assert.equal((await call(clerk, "selected", ["S1", "S1"])).code, 400);
  await change(teacher, "revoke", 1, { confirmed: true }, target);
  assert.equal((await call(clerk, "all")).code, 403);
});
