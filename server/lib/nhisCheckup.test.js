import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { handleNhisCheckupRequest } from "./nhisCheckupApi.js";
import { createNhisStore } from "./nhisCheckupStore.js";
import { getAssignmentId, CURRENT_SCHOOL_YEAR, CURRENT_SEMESTER } from "./staffDirectory.js";
import { PRODUCTION_FIREBASE_PROJECT_ID } from "../../common/firebaseEnvironment.js";
import { nhisReleaseEnvironment } from "../../common/nhisReleasePolicy.js";
import { makeNhisDeferralXlsx } from "./nhisDeferralXlsx.js";

const context = { APP_ENV: "qa", QA_FIREBASE_PROJECT_ID: "isolated-health-qa", NHIS_CHECKUP_QA_ENABLED: "true" };
const time = "2026-11-25T03:00:00.000Z";
const teacher = { uid: "teacher", staffId: "T1", roles: ["health_teacher"] };
const clerk = { uid: "clerk", staffId: "C1", roles: ["staff"] };
const staff = { uid: "staff", staffId: "S1", roles: ["staff"] };
const approvedProduction = { VERCEL_ENV: "production", NHIS_CHECKUP_PRODUCTION_ENABLED: "true",
  NHIS_CHECKUP_PRODUCTION_APPROVAL: "release-v1" };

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
  const { change: write, store } = fixture();
  const change = (actor, action, revision, values, target = {}, timestamp = "2027-11-25T03:00:00Z") =>
    write(actor, action, revision, values, { calendarYear: 2027, ...target }, timestamp);
  const survey = { eligibility: "eligible", plan: "already_examined" };
  await assert.rejects(change(staff, "survey", 0, survey), { status: 409 });
  await change(teacher, "settings", 0, { survey: { start: "2027-01-01", end: "2027-02-28" } });
  await assert.rejects(change(staff, "yearEnd", 0, { choice: "defer_requested" }), { status: 409 });
  await change(teacher, "settings", 1, { yearEnd: { start: "2027-11-01", end: "2027-12-31" } });
  await assert.rejects(change(staff, "survey", 0, survey, { staffId: "C1" }), { status: 403 });
  const early = "2027-01-15T00:00:00Z";
  await assert.rejects(change(staff, "survey", 0, { ...survey, plan: "nhis", month: 2, plannedDate: "2027-03-15" }, {}, early), { status: 400 });
  await change(staff, "survey", 0, { ...survey, plan: "nhis", month: 3, plannedDate: "2027-03-15" }, {}, early);
  assert.equal((await store.get(staff, { calendarYear: 2027 })).item.edi, null);
  await change(teacher, "edi", 1, { asOf: "2027-11-20", state: "not_examined" }, { staffId: staff.staffId });
  await change(staff, "yearEnd", 2, { choice: "defer_requested" });
  await assert.rejects(change(teacher, "deferral", 3, { state: "processing" }, { staffId: staff.staffId }), { status: 403 });
  await change(teacher, "grant", 0, { confirmed: true }, { targetUid: clerk.uid, staffId: clerk.staffId });
  const grant = await store.get(teacher, { calendarYear: 2026, scope: "grant", targetUid: clerk.uid, staffId: clerk.staffId });
  assert.deepEqual(grant.grant, { active: true, canGrant: true, revision: 1 });
  assert.equal((await store.get(clerk, { calendarYear: 2026 }, undefined, time)).capabilities.clerk, true);
  await assert.rejects(store.get(clerk, { calendarYear: 2026, scope: "grant", targetUid: clerk.uid, staffId: clerk.staffId }), { status: 403 });
  await change(clerk, "deferral", 3, { state: "processing" }, { staffId: staff.staffId });
  await change(clerk, "deferral", 4, { state: "edi_processed", processedDate: "2027-11-25" }, { staffId: staff.staffId }, "2027-12-31T15:00:00Z");
  const { item } = await store.get(staff, { calendarYear: 2027 });
  assert.equal(item.edi.state, "not_examined");
  assert.equal(item.survey.plannedDate, "2027-03-15");
  assert.equal(item.yearEnd.choice, "defer_requested");
  assert.equal(item.deferral.state, "edi_processed");
  assert.equal((await store.get(staff, { calendarYear: 2026 })).item, null);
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
  records.set("nhis_records_qa/2026_C1", { calendarYear: 2026, staffId: "C1", revision: 1, survey: { eligibility: "unsure", plan: "undecided" } });
  await assert.rejects(change(teacher, "settings", 0, { survey: { start: "2026-01-01", end: "2026-02-28" } }), { status: 409 });
  await change(teacher, "settings", 0, { yearEnd: { start: "2026-11-01", end: "2026-12-31" } });
  await assert.rejects(change(clerk, "survey", 1, { eligibility: "unsure", plan: "undecided" }, {}, "2026-01-15T00:00:00Z"), { status: 409 });
  const { items } = await store.get(teacher, { scope: "management", calendarYear: 2026 }, directory);
  assert.deepEqual(items.map((item) => item.staffId), ["C1", "S1"]);
  assert.equal(items[0].planState, "not_conducted");
  assert.equal(items[0].surveyResponseState, "not_conducted");
  assert.equal(records.get("nhis_records_qa/2026_C1").survey.plan, "undecided");
  assert.equal(items[1].eligibilityState, "unknown");
  assert.equal(items[1].surveyResponseState, "not_conducted");
  assert.equal(items[1].ediState, "unknown");
  assert.equal(records.has("nhis_records_qa/2026_S1"), false);
});

test("2026 manual follow-up is health-only, auditable and independent from official EDI and self responses", async () => {
  const { change, store, records } = fixture();
  const path = "nhis_records_qa/2026_S1";
  const edi = { state: "not_examined", asOf: "2026-11-20" };
  const yearEnd = { choice: "defer_requested", source: "self" };
  const deferral = { state: "edi_processed" };
  const target = { staffId: staff.staffId };
  const planned = { kind: "planned", date: "2026-12-10", confirmed: true };
  records.set(path, { calendarYear: 2026, staffId: staff.staffId, revision: 1, edi, yearEnd, deferral });
  for (const actor of [staff, clerk]) {
    await assert.rejects(change(actor, "manualFollowup", 1, planned, target), { status: 403 });
  }
  await assert.rejects(change(teacher, "manualFollowup", 1, planned, { ...target, calendarYear: 2027 }), { status: 403 });
  await assert.rejects(change(teacher, "manualFollowup", 1, planned, target, "2026-12-31T15:00:00Z"), { status: 403 });
  await assert.rejects(change(teacher, "manualFollowup", 1, { ...planned, date: "2027-01-01" }, target), { status: 400 });
  await change(teacher, "manualFollowup", 1, planned, target);
  assert.equal(records.get(path).manualFollowup.plannedDate, planned.date);
  await assert.rejects(change(teacher, "manualFollowup", 2, { ...planned, kind: "completed_reported" }, target), { status: 400 });
  await change(teacher, "manualFollowup", 2, { kind: "completed_reported", date: "2026-11-24", confirmed: true }, target);
  assert.equal(records.get(path).manualFollowup.examinedDate, "2026-11-24");
  assert.equal(records.get(path).manualFollowup.plannedDate, null);
  const directory = async () => [{ staffId: staff.staffId, employmentStatus: "재직" }];
  const view = await store.get(teacher, { calendarYear: 2026, scope: "management" }, directory, "2027-01-02T00:00:00Z");
  assert.equal(view.items[0].manualFollowup.source, "staff_reported");
  assert.equal((await store.get(staff, { calendarYear: 2026 })).item.manualFollowup, undefined);
  await change(teacher, "manualFollowup", 3, { kind: "completed_reported", confirmed: true }, target);
  assert.equal(records.get(path).manualFollowup.examinedDate, null);
  await change(teacher, "manualFollowup", 4, { kind: "cancel", confirmed: true }, target);
  const saved = records.get(path);
  assert.deepEqual([saved.edi, saved.yearEnd, saved.deferral, saved.manualFollowup], [edi, yearEnd, deferral, null]);
  assert.equal(records.get(path + "/history/5").before.manualFollowup.kind, "completed_reported");
  assert.equal(records.get(path + "/history/5").actorRole, "health_teacher");
});

test("year-end self service only accepts deferral requests and protects history and EDI processing", async () => {
  const { change, store, records } = fixture();
  const path = "nhis_records_qa/2026_S1";
  const legacy = { choice: "planned", plannedDate: "2026-12-12", source: "self" };
  const request = { choice: "defer_requested" };
  const cancel = { choice: "cancel_deferral" };
  await change(teacher, "settings", 0, { yearEnd: { start: "2026-11-01", end: "2026-12-31" } });
  await assert.rejects(change(staff, "yearEnd", 0, request), { status: 409 });
  records.set(path, { calendarYear: 2026, staffId: "S1", revision: 1, edi: { state: "not_examined" }, yearEnd: legacy });
  for (const choice of ["planned", "already_examined", "contact_requested"]) {
    await assert.rejects(change(staff, "yearEnd", 1, { choice }), { status: 400 });
  }
  await assert.rejects(change(staff, "yearEnd", 1, request, { staffId: "C1" }), { status: 403 });
  await change(staff, "yearEnd", 1, request);
  assert.equal((await store.get(staff, { calendarYear: 2026 })).capabilities.cancelYearEnd, true);
  assert.deepEqual(records.get(path + "/history/2").before.yearEnd, legacy);
  await assert.rejects(change(staff, "yearEnd", 2, request), { status: 409 });
  await assert.rejects(change(staff, "yearEnd", 2, cancel, {}, "2026-12-31T15:00:00Z"), { status: 409 });
  await change(staff, "yearEnd", 2, cancel);
  assert.deepEqual(records.get(path).yearEnd, legacy);
  await change(staff, "yearEnd", 3, request);
  records.set(path, { ...records.get(path), deferral: { state: "edi_processed" } });
  await assert.rejects(change(staff, "yearEnd", 4, cancel), { status: 409 });
  assert.equal(records.get(path).deferral.state, "edi_processed");
});

test("survey windows are saved and closed separately without exposing the 2026 early survey", async () => {
  const { change, store, records } = fixture();
  const old = { start: "2026-01-01", end: "2026-03-31" };
  records.set("nhis_settings_qa/2026", { revision: 1, survey: old });
  assert.equal((await store.get(staff, { calendarYear: 2026 }, undefined, "2026-02-01T03:00:00Z")).capabilities.survey, false);
  await change(teacher, "settings", 1, { yearEnd: { start: "2026-12-01", end: "2026-12-31" } });
  assert.deepEqual(records.get("nhis_settings_qa/2026").survey, old);
  const target = { calendarYear: 2027 };
  const late = { start: "2027-11-01", end: "2027-12-31" };
  await change(teacher, "settings", 0, { yearEnd: late }, target);
  const early = { start: "2027-01-01", end: "2027-03-31" };
  await assert.rejects(change(staff, "survey", 0, { eligibility: "eligible", plan: "nhis" }, target, "2027-02-01T03:00:00Z"), { status: 409 });
  await assert.rejects(change(teacher, "settings", 1, { survey: { ...early, start: "2026-12-30" } }, target), { status: 400 });
  await assert.rejects(change(teacher, "settings", 1, { survey: { ...early, start: "2027-04-01" } }, target), { status: 400 });
  await change(teacher, "settings", 1, { survey: early }, target);
  assert.deepEqual(records.get("nhis_settings_qa/2027").yearEnd, late);
  assert.equal((await store.get(staff, target, undefined, "2027-03-31T15:00:00Z")).capabilities.survey, false);
  await change(teacher, "settings", 2, { yearEnd: null }, target);
  assert.deepEqual(records.get("nhis_settings_qa/2027").survey, early);
  assert.equal(records.get("nhis_settings_qa/2027").yearEnd, null);
});

test("authorized 2026 register, correction, cancellation and export preserve consent and the EDI processing boundary", async () => {
  const { change, store, records } = fixture();
  const person = { staffId: staff.staffId };
  const grant = { targetUid: clerk.uid, staffId: clerk.staffId };
  const confirmed = { confirmed: true, replaceExisting: false };
  const selfResponse = { choice: "contact_requested", source: "self", submittedAt: time };
  const record = "nhis_records_qa/2026_S1";
  records.set(record, { calendarYear: 2026, staffId: "S1", revision: 1, yearEnd: selfResponse });
  await assert.rejects(change(staff, "registerDeferral", 1, confirmed, person), { status: 403 });
  await assert.rejects(change(clerk, "registerDeferral", 1, confirmed, person), { status: 403 });
  await assert.rejects(change(teacher, "registerDeferral", 1, { ...confirmed, confirmed: false }, person), { status: 400 });
  await assert.rejects(change(teacher, "registerDeferral", 1, confirmed, person), { status: 409 });
  await assert.rejects(change(teacher, "registerDeferral", 1, confirmed, { ...person, calendarYear: 2027 }), { status: 403 });
  await assert.rejects(change(teacher, "registerDeferral", 1, confirmed, person, "2026-12-31T15:00:00Z"), { status: 403 });
  await change(teacher, "registerDeferral", 1, { ...confirmed, replaceExisting: true }, person, "2026-12-31T14:59:59Z");
  assert.equal(records.get(record).yearEnd.source, "staff_recorded");
  assert.equal(records.get(record + "/history/2").actorRole, "health_teacher");
  assert.deepEqual(records.get(record + "/history/2").before.yearEnd, selfResponse);
  assert.equal(records.get(record).deferral, undefined);
  const self = await store.get(staff, { calendarYear: 2026 }, undefined, time);
  assert.equal(self.item.yearEnd.source, "staff_recorded");
  assert.equal(Object.hasOwn(self.item.yearEnd, "previousResponse"), false);
  await change(teacher, "grant", 0, { confirmed: true }, grant);
  const directory = async () => [{ staffId: "S1", name: "Synthetic", employmentStatus: "재직" }];
  const exported = await store.deferralExport(clerk, { calendarYear: 2026, range: "all" }, directory);
  assert.equal(exported.entries.length, 1);
  assert.equal(exported.entries[0].requestedDate, "2026-12-31");
  await assert.rejects(store.deferralExport(teacher, { calendarYear: 2026, range: "all" }, directory), { status: 403 });
  await change(clerk, "cancelDirectDeferral", 2, { confirmed: true }, person);
  assert.deepEqual(records.get(record).yearEnd, selfResponse);
  assert.equal(records.get(record + "/history/3").actorRole, "edi_clerk");
  await change(clerk, "registerDeferral", 3, { ...confirmed, replaceExisting: true }, person);
  await change(clerk, "deferral", 4, { state: "processing" }, person);
  await assert.rejects(change(teacher, "cancelDirectDeferral", 5, { confirmed: true }, person), { status: 409 });
  await change(clerk, "deferral", 5, { state: "edi_processed", processedDate: "2026-11-25" }, person);
  await assert.rejects(change(teacher, "cancelDirectDeferral", 6, { confirmed: true }, person), { status: 409 });
  assert.equal(records.get(record).deferral.state, "edi_processed");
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
  for (const env of [{ VERCEL_ENV: "production" },
    { ...approvedProduction, NHIS_CHECKUP_PRODUCTION_APPROVAL: "" },
    { ...approvedProduction, NHIS_CHECKUP_PRODUCTION_ENABLED: "false" },
    { ...approvedProduction, VERCEL_ENV: "preview" },
    { ...approvedProduction, APP_ENV: "qa" },
    { ...approvedProduction, VERCEL_ENV: undefined, APP_ENV: "production" }]) {
    assert.equal(nhisReleaseEnvironment(env), null);
    assert.equal(await call(env, () => assert.fail("Disabled service must not authenticate or read data")), 503);
  }
  assert.equal(nhisReleaseEnvironment(approvedProduction), "production");
  assert.equal(await call(context, () => ({ ok: false, status: 401 })), 401);
  assert.equal(await call(context, () => ({ ok: true, db, staffId: "S1", roles: ["training_admin"], submitter: { uid: "staff" } })), 403);
  assert.equal(await call(context, () => ({ ok: true, db, staffId: "S1", roles: ["staff"], submitter: { uid: "staff" } }),
    { action: "grant", roles: ["health_teacher"] }), 400);
  assert.throws(() => createNhisStore({ projectId: "sehwa-health-portal-v2" }, context));
});

test("approved production contract isolates the ledger and denies EDI preview writes and evidence linking", async () => {
  const { db, records } = fixture();
  assert.throws(() => createNhisStore(db, approvedProduction));
  db.projectId = PRODUCTION_FIREBASE_PROJECT_ID;
  assert.throws(() => createNhisStore(db, context));
  const touched = new Set();
  const base = db.collection;
  db.collection = (name) => { touched.add(name); return base(name); };
  const directory = async () => ({ directory: [teacher, clerk, staff].map(({ staffId }) =>
    ({ staffId, name: `Synthetic ${staffId}`, employmentStatus: "재직" })) });
  async function call(actor, query = {}, body) {
    const res = { setHeader() {}, status(code) { this.code = code; return this; },
      json(data) { this.data = data; }, send(data) { this.data = data; } };
    await handleNhisCheckupRequest({ method: body ? "POST" : "GET", query: { calendarYear: 2026, ...query },
      ...(body ? { body: { calendarYear: 2026, ...body } } : {}) }, res,
    { context: approvedProduction, now: () => time, directory,
      auth: async () => ({ ok: true, db, staffId: actor.staffId, roles: actor.roles, submitter: { uid: actor.uid } }) });
    return res;
  }
  const change = (actor, action, revision, values, target = {}) =>
    call(actor, {}, { action, expectedRevision: revision, requestId: `${action}-${revision}`, values, ...target });
  const person = { staffId: staff.staffId };
  const target = { staffId: clerk.staffId, targetUid: clerk.uid };
  const edi = { asOf: "2026-11-25", state: "not_examined" };
  records.set("nhis_records_qa/2026_S1", { revision: 99 });
  records.set("nhis_grants_qa/clerk", { active: true, uid: clerk.uid, staffId: clerk.staffId, assignmentId: getAssignmentId(clerk.uid) });
  assert.equal((await call(staff)).data.item, null);
  assert.equal((await call(staff, { staffId: clerk.staffId })).code, 403);
  assert.equal((await call({ ...staff, staffId: "NOT_IN_ROSTER" })).code, 403);
  assert.equal((await call(staff, { scope: "management" })).code, 403);
  const imported = { ...edi, received: "2026-11-25", printed: "2026-11-25", confirmedCorrection: false };
  assert.equal((await change(staff, "ediImport", 0, imported, person)).code, 403);
  assert.equal((await change({ ...staff, roles: ["staff", "homeroom"] }, "ediImport", 0, imported, person)).code, 403);
  assert.equal((await change(teacher, "ediImport", 0, imported, { staffId: clerk.staffId })).code, 200);
  assert.equal(records.get("nhis_records_production/2026_C1/history/1").actorRole, "health_teacher");
  assert.equal((await change(clerk, "edi", 0, edi, person)).code, 403);
  assert.equal((await change(teacher, "settings", 0, {
    yearEnd: { start: "2026-11-01", end: "2026-12-31" },
  })).code, 200);
  assert.equal((await change(teacher, "grant", 0, { confirmed: true }, target)).code, 200);
  assert.equal((await change(clerk, "edi", 0, edi, person)).code, 200);
  assert.equal((await change(staff, "yearEnd", 1, { choice: "defer_requested" })).code, 200);
  assert.equal((await change(teacher, "deferral", 2, { state: "processing" }, person)).code, 403);
  assert.equal((await change(clerk, "deferral", 2, { state: "processing" }, person)).code, 200);
  assert.equal((await change(teacher, "evidence", 3, { submissionId: "synthetic" }, person)).code, 409);
  records.get("nhis_records_production/2026_S1").evidence = { submissionId: "do-not-read" };
  assert.equal((await call(staff)).data.item.evidenceState, "recheck_required");
  assert.equal((await call(teacher, { scope: "evidence", ...person })).data.evidenceState, "recheck_required");
  assert.equal((await call(clerk, { scope: "deferralExport" }, { range: "all" })).code, 200);
  assert.equal((await call(teacher, { scope: "deferralExport" }, { range: "all" })).code, 403);
  assert.equal((await change(teacher, "revoke", 1, { confirmed: true }, target)).code, 200);
  assert.equal((await call(clerk, { scope: "management" })).code, 403);
  assert.equal((await call(clerk, { scope: "deferralExport" }, { range: "all" })).code, 403);
  assert.equal((await change(clerk, "ediCorrect", 3, { ...edi, state: "examined" }, person)).code, 403);
  assert.equal(records.get("nhis_records_qa/2026_S1").revision, 99);
  assert.deepEqual([...touched].sort(), ["nhis_grants_production", "nhis_records_production", "nhis_settings_production", "user_assignments"]);
});

test("deferral workbook auto filter spans all output rows, including header-only export", async () => {
  for (const count of [0, 3, 105]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await makeNhisDeferralXlsx(2026, Array.from({ length: count }, () => ({ name: "Synthetic" }))));
    assert.equal(book.worksheets[0].autoFilter, `A1:G${count + 1}`);
  }
});

test("shared PDF import rejects unauthorized roles, identifiers, stale writes and duplicate rounds", async () => {
  const { change, store, records } = fixture();
  const target = { targetUid: clerk.uid, staffId: clerk.staffId };
  const person = { staffId: staff.staffId };
  const values = { asOf: "2026-11-16", received: "2026-11-16", printed: "2026-11-21", state: "examined", confirmedCorrection: false };
  await assert.rejects(change(staff, "ediImport", 0, values, person), { status: 403 });
  await assert.rejects(change(clerk, "ediImport", 0, values, person), { status: 403 });
  await change(teacher, "grant", 0, { confirmed: true }, target);
  await assert.rejects(change(clerk, "ediImport", 0, { ...values, nationalId: "000000-0000000" }, person), { status: 400 });
  await assert.rejects(change(clerk, "ediImport", 0, { ...values, received: "2025-11-16" }, person), { status: 400 });
  await change(teacher, "ediImport", 0, values, person);
  const retry = await change(clerk, "ediImport", 1, values, { ...person, requestId: "different-retry-id" });
  assert.equal(retry.duplicate, true);
  await assert.rejects(change(clerk, "ediImport", 1, { ...values, state: "not_examined" }, person), { status: 409 });
  await change(clerk, "ediImport", 1, { ...values, state: "not_examined", confirmedCorrection: true }, person);
  const replay = await change(clerk, "ediImport", 2, { ...values, confirmedCorrection: true }, person);
  assert.equal(replay.duplicate, true);
  assert.equal(records.get("nhis_records_qa/2026_S1").edi.state, "not_examined");
  await assert.rejects(change(clerk, "ediImport", 2, { ...values, asOf: "2026-11-15" }, person), { status: 409 });
  await assert.rejects(change(clerk, "ediImport", 2, { ...values, received: "2026-11-10", asOf: "2026-11-17" }, person), { status: 409 });
  const round = records.get("nhis_records_qa/2026_S1/ediRounds/2026-11-16");
  assert.deepEqual(round.source, { type: "edi_pdf", received: values.received, printed: values.printed });
  assert.equal(round.actorRole, "health_teacher");
  assert.equal(round.latestCorrection.actorRole, "edi_clerk");
  assert.equal(round.latestCorrection.actor, clerk.staffId);
  assert.equal(round.latestCorrection.previous.state, "examined");
  assert.equal([...records.keys()].filter((key) => key.includes("/ediRounds/") && !key.includes("/corrections/")).length, 1);
  const directory = async () => [staff, clerk].map(({ staffId }) => ({ staffId, employmentStatus: "재직" }));
  const compare = { scope: "ediComparison", calendarYear: 2026, asOf: values.asOf };
  await assert.rejects(store.get(staff, compare, directory, time), { status: 403 });
  assert.deepEqual((await store.get(teacher, compare, directory, time)).counts,
    { newlyExamined: 0, stillNotExamined: 0, newlyNotEligible: 0, notConfirmed: 1 });
  await change(teacher, "revoke", 1, { confirmed: true }, target);
  await assert.rejects(change(clerk, "ediImport", 2, values, person), { status: 403 });
});

test("EDI document dates distinguish the wrong year from a future print date at Seoul midnight", async () => {
  const { change } = fixture();
  await change(teacher, "grant", 0, { confirmed: true }, { targetUid: clerk.uid, staffId: clerk.staffId });
  const person = { staffId: staff.staffId };
  const values = { asOf: "2026-12-16", received: "2026-12-16", printed: "2026-12-21", state: "examined", confirmedCorrection: false };
  await assert.rejects(change(clerk, "ediImport", 0, { ...values, received: "2025-12-16" }, person, "2026-12-20T14:59:59Z"), /연도가 다릅니다/);
  await assert.rejects(change(clerk, "ediImport", 0, values, person, "2026-12-20T14:59:59Z"), /오늘\(2026-12-20\)보다 늦습니다/);
  await assert.rejects(change(clerk, "ediImport", 0, { ...values, asOf: "2026-12-22" }, person, "2026-12-20T15:00:00Z"), { status: 400 });
  assert.equal((await change(clerk, "ediImport", 0, values, person, "2026-12-20T15:00:00Z")).revision, 1);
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
