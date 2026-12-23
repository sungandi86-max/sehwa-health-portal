import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { collection, doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, query, where,
  documentId, getCountFromServer, orderBy, limit, runTransaction, serverTimestamp, writeBatch } from "firebase/firestore";
import { actors, resources, serverLedgers, assignment, status, submission, infection, accessRequest } from "./fixtures.mjs";
import { PROJECT_ID, requireLocalTarget } from "./safety.mjs";
import { auditAssignments, runAudit } from "../../scripts/auditAssignmentsReadOnly.mjs";
import { initializeApp as initAdmin, deleteApp } from "firebase-admin/app";
import { getFirestore as adminFirestore } from "firebase-admin/firestore";
import { createNhisStore } from "../../server/lib/nhisCheckupStore.js";
import { verifyCurrentStaffSubmissionIdentity } from "../../server/lib/tbSubmissionGuard.js";
import { getAssignmentId, CURRENT_SCHOOL_YEAR, CURRENT_SEMESTER } from "../../server/lib/staffDirectory.js";

// Deliberately outside Node's default test discovery: npm test must not silently
// skip integration cases. npm run test:rules requires a real local emulator.
if (process.env.SEHWA_RULES_RUNNER !== "local-only") throw new Error("USE_LOCAL_RULES_RUNNER");
const target = requireLocalTarget(process.env.GCLOUD_PROJECT, process.env.FIRESTORE_EMULATOR_HOST);
let environment;
const evidence = [];

test("NHIS Emulator: direct denial, roster, delegated transaction, correction and evidence revalidation", async () => {
  const app = initAdmin({ projectId: PROJECT_ID }, "nhis-integration");
  const db = adminFirestore(app);
  const store = createNhisStore(db, { APP_ENV: "qa", QA_FIREBASE_PROJECT_ID: PROJECT_ID, NHIS_CHECKUP_QA_ENABLED: "true" });
  const teacher = { uid: "nhis-teacher", staffId: "NT", roles: ["health_teacher"] };
  const clerk = { uid: "nhis-clerk", staffId: "NC", roles: ["staff"] };
  const staff = { uid: "nhis-staff", staffId: "NS", roles: ["staff"] };
  const timestamp = "2026-11-25T03:00:00.000Z";
  const input = (action, revision, values, extra = {}) => ({
    calendarYear: 2026, action, expectedRevision: revision, requestId: `${action}-${revision}`, values, ...extra,
  });
  const change = (actor, request) => store.change(actor, request, timestamp, async (id) => {
    assert.ok([staff.staffId, clerk.staffId].includes(id));
  });
  const ref = db.doc("nhis_records_qa/2026_NS");
  try {
    const actorMap = new Map([teacher, clerk, staff].map((actor) => [actor.uid, actor]));
    for (const actor of actorMap.values()) {
      await db.doc(`user_assignments/${getAssignmentId(actor.uid)}`).set({
        uid: actor.uid, staffId: actor.staffId, active: true, roles: actor.roles,
        schoolYear: CURRENT_SCHOOL_YEAR, semester: CURRENT_SEMESTER,
      });
    }
    for (const actor of actorMap.values()) {
      const identity = await verifyCurrentStaffSubmissionIdentity({ headers: { authorization: `Bearer ${actor.uid}` } }, {
        context: { APP_ENV: "qa", QA_FIREBASE_PROJECT_ID: PROJECT_ID },
        auth: () => ({ verifyIdToken: async (token) => ({ uid: actorMap.get(token).uid }) }),
        database: () => db,
      });
      assert.equal(identity.ok, true);
      assert.equal(identity.staffId, actor.staffId);
      assert.deepEqual(identity.roles, actor.roles);
    }
    await assert.rejects(store.get(staff, { calendarYear: 2026, staffId: clerk.staffId }), { status: 403 });
    const { items } = await store.get(teacher, { calendarYear: 2026, scope: "management" },
      async () => [{ staffId: staff.staffId, employmentStatus: "재직", name: "fixture", department: "fixture" }]);
    assert.equal(items[0].surveyResponseState, "unanswered");
    assert.equal((await ref.get()).exists, false);
    const person = { staffId: staff.staffId };
    const target = { targetUid: clerk.uid, staffId: clerk.staffId };
    const edi = input("edi", 0, { asOf: "2026-11-25", state: "not_examined" }, person);
    await assert.rejects(change(clerk, edi), { status: 403 });
    await assert.rejects(change(clerk, input("deferral", 0, { state: "processing" }, person)), { status: 403 });
    await change(teacher, input("grant", 0, { confirmed: true }, target));
    await change(clerk, edi);
    const correction = input("ediCorrect", 1, { asOf: "2026-11-25", state: "examined" }, person);
    const retry = await Promise.all([change(clerk, correction), change(clerk, correction)]);
    assert.deepEqual(retry.map((item) => item.duplicate).sort(), [false, true]);
    assert.equal((await ref.collection("ediRounds").doc("2026-11-25").get()).data().state, "not_examined");
    assert.equal((await ref.collection("ediRounds").doc("2026-11-25").collection("corrections").doc("2").get()).data().state, "examined");
    for (const actor of [staff, clerk, teacher]) {
      const clientDb = environment.authenticatedContext(actor.uid).firestore();
      for (const path of ["nhis_records_qa/2026_NS", "nhis_records_qa/2026_NS/history/1", "nhis_grants_qa/nhis-clerk", "nhis_settings_qa/2026",
        "nhis_records_production/2026_NS", "nhis_grants_production/nhis-clerk", "nhis_settings_production/2026"]) {
        await assertFails(getDoc(doc(clientDb, path)));
        await assertFails(setDoc(doc(clientDb, path), { synthetic: true }));
      }
    }
    const receipt = db.doc("tb_certificate_submissions_qa/nhis-receipt");
    const review = db.doc("staff_submission_status_qa/NS_tb-screening-2026");
    await receipt.set({ environment: "qa", staffId: "NS", subjectStaffId: "NS", submissionId: "nhis-receipt",
      documentType: "국민건강보험공단 발급 건강검진확인서", schoolYear: 2026, checkupDate: "2026-08-12",
      reviewState: "confirmed", status: "completed", reviewedBy: teacher.staffId, reviewedAt: timestamp, fileId: "private-fixture" });
    await review.set({ staffId: "NS", schoolYear: 2026, revision: 1, evidenceSubmissionId: "nhis-receipt" });
    await review.collection("confirmationHistory").doc("1").set({ action: "confirm", schoolYear: 2026,
      confirmedBy: teacher.staffId, confirmedAt: timestamp, evidenceSubmissionId: "nhis-receipt",
      evidenceSnapshot: { fileId: "private-fixture" } });
    await change(teacher, input("evidence", 2, { submissionId: "nhis-receipt" }, person));
    await assert.rejects(store.get(clerk, { scope: "evidence", calendarYear: 2026, ...person }), { status: 403 });
    const visible = await store.get(teacher, { scope: "evidence", calendarYear: 2026, ...person });
    assert.deepEqual(visible, { evidenceState: "verified" });
    await receipt.update({ reviewState: "invalid" });
    const self = (await store.get(staff, { calendarYear: 2026 })).item;
    assert.equal(self.evidenceState, "invalid");
    assert.equal(self.edi.state, "examined");
    assert.doesNotMatch(JSON.stringify(self), /nhis-receipt|private-fixture/);
    assert.equal((await store.get(staff, { calendarYear: 2027 })).item, null);
    await change(teacher, input("revoke", 1, { confirmed: true }, target));
    await assert.rejects(store.get(clerk, { scope: "management", calendarYear: 2026 }), { status: 403 });
    await assert.rejects(change(clerk, correction), { status: 403 });
    evidence.push({ scenario: "nhis-real-local-admin-transaction", project: PROJECT_ID, liveResources: 0 });
  } finally {
    try {
      await db.terminate();
    } finally {
      try { await environment.clearFirestore(); } finally { await deleteApp(app); }
    }
  }
});
before(async () => {
  environment = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: {
    ...target, rules: await readFile(new URL("../../firestore.rules", import.meta.url), "utf8"),
  } });
});
after(async () => {
  if (environment) { await environment.clearFirestore(); await environment.cleanup(); }
  await writeFile("rules-matrix-results.json", JSON.stringify(evidence, null, 2));
});
function client(actor) {
  return actor.uid ? environment.authenticatedContext(actor.uid, { email: `${actor.uid}@example.invalid` }).firestore()
    : environment.unauthenticatedContext().firestore();
}
async function seed(actor, name) {
  const uid = actor.uid || "anonymous";
  const staffId = actor.staffId || "PENDING";
  let id = "existing";
  let data = { value: "synthetic" };
  if (name.startsWith("staff_submission_status")) { id = `${staffId}_tb-screening-2026`; data = status(staffId); }
  if (name === "staff_submissions") data = submission(actor);
  if (name === "users") { id = uid; data = { uid, active: true, email: `${uid}@example.invalid`, displayName: "fixture", createdAt: new Date(0), updatedAt: new Date(0) }; }
  if (name === "user_assignments") { id = actor.health ? "staff-a_2026_2" : `${uid}_2026_2`; data = assignment(actor.health ? actors[2] : actor); }
  if (name === "access_requests") { id = `${uid}_2026_2`; data = { ...accessRequest({ uid }, new Date(0)), status: "pending" }; }
  if (name === "student_care_presence_homeroom") data = { schoolYear: 2026, semester: 2, grade: 1, classNo: 1 };
  if (name === "student_health_submissions") data = infection(actor);
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore(), batch = writeBatch(db);
    for (const member of actors.filter((a) => a.uid && a.roles)) {
      const path = member.qaOnly ? `user_assignments_qa/${member.uid}_2026_2` : `user_assignments/${member.uid}_2026_2`;
      batch.set(doc(db, path), { ...assignment(member), ...(member.qaOnly ? { qaOnly: true, environment: "qa" } : {}) });
    }
    batch.set(doc(db, name, id), data);
    await batch.commit();
  });
  return { id, data };
}
async function expectOperation(actor, resource, operation, allowed, action) {
  try {
    await (allowed ? assertSucceeds(action()) : assertFails(action()));
    evidence.push({ actor: actor.key, resource, operation, expected: allowed ? "ALLOW" : "DENY", result: "PASS" });
  } catch (error) {
    evidence.push({ actor: actor.key, resource, operation, expected: allowed ? "ALLOW" : "DENY", result: "FAIL" });
    throw error;
  }
}
for (const actor of actors) for (const name of resources) {
  test(`${actor.key}: ${name} get/list/create/update/delete`, async () => {
    await environment.clearFirestore();
    const { id, data } = await seed(actor, name);
    const db = client(actor), ref = doc(db, name, id);
    let get = false, list = false, create = false, update = false;
    let listQuery = collection(db, name), createId = "new-document", createData = { value: "fixture" }, updateData = { value: "updated" };
    if (name.startsWith("staff_submission_status")) {
      get = list = actor.approved === true;
      create = update = actor.manager === true;
      listQuery = actor.manager ? listQuery : query(listQuery, where("staffId", "==", actor.staffId || "PENDING"));
      createId = `${actor.staffId || "PENDING"}_cpr-training-2026`; createData = status(actor.staffId || "PENDING", "cpr-training-2026");
      updateData = { status: "completed" };
    } else if (name === "staff_submissions") {
      // Existing contract: signed-in owners retain access to their historical
      // originals even without a currently active assignment. Do not widen it.
      get = list = Boolean(actor.uid);
      listQuery = actor.manager ? listQuery : query(listQuery, where("submitter.uid", "==", actor.uid || "anonymous"));
      // Keep all 184 groups; revoked CPR create now explicitly expects DENY
      // following the confirmed security defect (historical reads unchanged).
      create = actor.approved === true;
      update = actor.manager === true;
      createData = submission(actor); updateData = { status: "completed", updatedAt: serverTimestamp() };
    } else if (name === "staff_submission_tasks" || name === "student_care_presence_public") {
      get = list = actor.approved === true;
    } else if (name === "users") {
      get = list = create = Boolean(actor.uid);
      listQuery = actor.manager ? listQuery : query(listQuery, where(documentId(), "==", id));
      update = Boolean(actor.uid); updateData = { displayName: "updated", updatedAt: serverTimestamp() };
      createId = id; createData = { uid: actor.uid, email: `${actor.uid}@example.invalid`, displayName: "fixture", active: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    } else if (name === "user_assignments") {
      get = list = Boolean(actor.uid);
      listQuery = actor.manager ? listQuery : query(listQuery, where(documentId(), "==", id));
      create = update = actor.health === true;
      createId = "new-staff_2026_2"; createData = { ...assignment({ ...actors[2], uid: "new-staff" }), createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
      updateData = { position: "updated", updatedAt: serverTimestamp() };
    } else if (name === "access_requests") {
      get = list = create = Boolean(actor.uid); update = actor.manager === true;
      listQuery = actor.manager ? listQuery : query(listQuery, where("uid", "==", actor.uid || "anonymous"));
      createId = id; createData = accessRequest(actor, serverTimestamp()); updateData = { status: "approved" };
    } else if (name === "student_care_presence_homeroom") {
      get = list = actor.manager === true;
    } else if (name === "student_health_submissions") {
      get = list = create = update = actor.manager === true;
      createData = infection(actor); updateData = { "report.status": "reviewing", "report.submissionStatus": "reviewed", "report.caseStatus": "checking", updatedAt: serverTimestamp() };
    }
    await expectOperation(actor, name, "get", get, () => getDoc(ref));
    await expectOperation(actor, name, "list", list, () => getDocs(listQuery));
    await expectOperation(actor, name, "update", update, () => updateDoc(ref, updateData));
    await expectOperation(actor, name, "delete", false, () => deleteDoc(ref));
    if (createId === id) await environment.withSecurityRulesDisabled((context) => deleteDoc(doc(context.firestore(), name, id)));
    await expectOperation(actor, name, "create", create, () => setDoc(doc(db, name, createId), createData));
  });
}

test("staff A cannot read B private originals or unscoped status lists", async () => {
  await environment.clearFirestore();
  const a = actors[2], b = actors[3];
  await seed(a, "staff_submission_status");
  await seed(b, "staff_submissions");
  const db = client(a);
  await assertFails(getDoc(doc(db, "staff_submissions/existing")));
  await assertFails(getDocs(collection(db, "staff_submission_status")));
  await assertSucceeds(getDocs(query(collection(db, "staff_submission_status"), where("staffId", "==", a.staffId))));
});

test("homeroom boundaries constrain current class get/list/create", async () => {
  await environment.clearFirestore();
  const homeroom = { key: "homeroom", uid: "homeroom", staffId: "S-HR", roles: ["staff", "homeroom"], approved: true };
  await seed(actors[2], "student_care_presence_homeroom");
  await environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "user_assignments/homeroom_2026_2"), { ...assignment(homeroom), grade: 1, classNo: 1 });
    await setDoc(doc(context.firestore(), "student_care_presence_homeroom/foreign"), { schoolYear: 2026, semester: 2, grade: 2, classNo: 1 });
  });
  const db = client(homeroom);
  await assertSucceeds(getDoc(doc(db, "student_care_presence_homeroom/existing")));
  await assertFails(getDoc(doc(db, "student_care_presence_homeroom/foreign")));
  await assertFails(getDocs(collection(db, "student_care_presence_homeroom")));
  await assertSucceeds(getDocs(query(collection(db, "student_care_presence_homeroom"), where("schoolYear", "==", 2026), where("semester", "==", 2), where("grade", "==", 1), where("classNo", "==", 1))));
  await assertSucceeds(setDoc(doc(db, "student_health_submissions/own"), infection(homeroom)));
  await assertFails(setDoc(doc(db, "student_health_submissions/foreign"), { ...infection(homeroom), student: { grade: 2, classNo: 1, number: 1, name: "fixture" } }));
});

test("old assignment path and training_admin role do not grant ordinary staff/admin Rules rights", async () => {
  for (const variant of ["old-path", "role"]) {
    await environment.clearFirestore();
    const actor = { ...actors[2], uid: "boundary", roles: ["training_admin"] };
    await seed(actors[2], "staff_submission_tasks");
    await environment.withSecurityRulesDisabled(async (context) => {
      const path = variant === "old-path" ? "boundary_2025_2" : "boundary_2026_2";
      await setDoc(doc(context.firestore(), "user_assignments", path), assignment(variant === "old-path" ? { ...actor, roles: ["staff"] } : actor));
    });
    await assertFails(getDoc(doc(client(actor), "staff_submission_tasks/existing")));
  }
});

// Safety requirements, not claims that the current Rules satisfy them. If they
// fail on the first real emulator run, preserve the evidence before changing Rules.
for (const mismatch of [{ schoolYear: 2025 }, { semester: 1 }, { uid: "different-owner" }]) {
  test(`safety requirement: misplaced current assignment rejected ${Object.keys(mismatch)[0]}`, async () => {
    await environment.clearFirestore();
    const actor = actors[2];
    await seed(actor, "staff_submission_tasks");
    await environment.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), `user_assignments/${actor.uid}_2026_2`), { ...assignment(actor), ...mismatch }));
    await assertFails(getDoc(doc(client(actor), "staff_submission_tasks/existing")));
  });
}
test("safety requirement: revoked assignment cannot create new CPR evidence", async () => {
  await environment.clearFirestore();
  const actor = actors.find((a) => a.key === "revoked");
  await seed(actor, "staff_submissions");
  await assertFails(setDoc(doc(client(actor), "staff_submissions/new-cpr"), submission(actor)));
});

test("configured project is synthetic and server ledgers have no client role exception", () => {
  assert.ok(PROJECT_ID.startsWith("demo-"));
  assert.ok(serverLedgers.includes("training_events_production"));
});

const malformedAssignments = [
  ["foreign UID", { uid: "foreign" }], ["wrong year", { schoolYear: 2025 }], ["wrong semester", { semester: 1 }],
  ["UID and year mismatch", { uid: "foreign", schoolYear: 2025 }],
  ["year and semester mismatch", { schoolYear: 2025, semester: 1 }],
  ["UID year semester mismatch", { uid: "foreign", schoolYear: 2025, semester: 1 }],
  ["numeric UID", { uid: 123 }], ["string year", { schoolYear: "2026" }], ["string semester", { semester: "2" }],
  ["missing UID", { uid: undefined }], ["missing year", { schoolYear: undefined }], ["missing semester", { semester: undefined }],
  ["inactive", { active: false }], ["string active", { active: "true" }], ["missing active", { active: undefined }],
  ["string roles", { roles: "admin" }], ["missing roles", { roles: undefined }], ["unrelated role", { roles: ["training_admin"] }],
];
function changedAssignment(base, change) {
  const value = { ...base, ...change };
  for (const key of Object.keys(value)) if (value[key] === undefined) delete value[key];
  return value;
}
for (const role of ["staff", "health_teacher", "admin", "homeroom"]) {
  test(`assignment integrity across ${role} predicate: valid allowed, ${malformedAssignments.length} malformed/revoked denied`, async () => {
    await environment.clearFirestore();
    const actor = { key: role, uid: `integrity-${role}`, staffId: `I-${role}`, roles: [role], approved: true };
    const base = { ...assignment(actor), ...(role === "homeroom" ? { grade: 1, classNo: 1 } : {}) };
    const name = role === "admin" ? "staff_submission_status" : role === "homeroom" ? "student_care_presence_homeroom" : "staff_submission_tasks";
    const { id } = await seed(actor, name);
    const install = (data) => environment.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), `user_assignments/${actor.uid}_2026_2`), data));
    const db = client(actor);
    let sequence = 0;
    const operation = () => role === "health_teacher"
      ? setDoc(doc(db, "announcements", `integrity-${sequence++}`), { title: "synthetic" })
      : getDoc(doc(db, name, id));
    await install(base);
    await assertSucceeds(operation());
    for (const [, change] of malformedAssignments) {
      await install(changedAssignment(base, change));
      await assertFails(operation());
    }
    await install(base);
    await assertSucceeds(operation());
  });
}
for (const [label, change] of malformedAssignments) {
  test(`CPR create denies ${label}; correct approved assignment allows same request`, async () => {
    await environment.clearFirestore();
    const actor = actors[2], base = assignment(actor);
    await seed(actor, "staff_submissions");
    const install = (value) => environment.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), `user_assignments/${actor.uid}_2026_2`), value));
    const ref = doc(client(actor), "staff_submissions/new-integrity-cpr");
    await install(changedAssignment(base, change));
    await assertFails(setDoc(ref, submission(actor)));
    await install(base);
    await assertSucceeds(setDoc(ref, submission(actor)));
  });
}
test("CPR impersonation denied, inactive historical read retained, approval state protected", async () => {
  await environment.clearFirestore();
  const a = actors[2], b = actors[3], revoked = actors.find((actor) => actor.key === "revoked");
  await seed(a, "staff_submissions");
  const db = client(a);
  await assertFails(setDoc(doc(db, "staff_submissions/foreign-staff"), { ...submission(a), staffId: b.staffId }));
  await assertFails(setDoc(doc(db, "staff_submissions/foreign-submitter"), submission(b)));
  await assertFails(updateDoc(doc(db, "staff_submissions/existing"), { status: "completed" }));
  await assertFails(deleteDoc(doc(db, "staff_submissions/existing")));
  await environment.clearFirestore();
  await seed(revoked, "staff_submissions");
  await assertSucceeds(getDoc(doc(client(revoked), "staff_submissions/existing")));
  await assertFails(updateDoc(doc(client(revoked), "staff_submissions/existing"), { status: "completed" }));
});
test("CPR denied without approval/authentication; normal creation does not mutate existing originals or statuses", async () => {
  await environment.clearFirestore();
  const a = actors[2];
  await seed(a, "staff_submissions");
  await seed(a, "staff_submission_status");
  await assertFails(setDoc(doc(client(actors[0]), "staff_submissions/anonymous"), submission(actors[0])));
  await assertFails(setDoc(doc(client(actors[1]), "staff_submissions/pending"), submission(actors[1])));
  await assertSucceeds(setDoc(doc(client(a), "staff_submissions/approved"), submission(a)));
  assert.equal((await getDoc(doc(client(a), "staff_submissions/existing"))).data().status, "submitted");
  assert.equal((await getDoc(doc(client(a), `staff_submission_status/${a.staffId}_tb-screening-2026`))).data().status, "pending");
});
test("TB direct assignment lookup rejects identity/term mismatch without changing existing active-state contract", async () => {
  await environment.clearFirestore();
  const a = actors[2], base = assignment(a), original = submission(a);
  const { trainingDate, institution, ...rest } = original;
  const payload = { ...rest, itemId: "tb", checkupDate: "2026-10-01", documentType: "synthetic" };
  await seed(a, "staff_submissions");
  const install = (data) => environment.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), `user_assignments/${a.uid}_2026_2`), data));
  const db = client(a);
  for (const [, change] of malformedAssignments.filter(([, change]) => ["uid", "schoolYear", "semester"].some((key) => key in change))) {
    await install(changedAssignment(base, change));
    await assertFails(setDoc(doc(db, "staff_submissions/new-tb"), payload));
  }
  await install(base);
  await assertSucceeds(setDoc(doc(db, "staff_submissions/new-tb"), payload));
});

test("receipt upload journals remain server-only for every client identity", async () => {
  for (const name of ["staff_submission_receipts_qa", "staff_submission_receipts_production"]) {
    for (const actor of actors) {
      await environment.clearFirestore();
      await seed(actor, name);
      const db = client(actor), ref = doc(db, name, "existing");
      await assertFails(getDoc(ref));
      await assertFails(getDocs(collection(db, name)));
      await assertFails(setDoc(doc(db, name, "new"), { state: "recorded" }));
      await assertFails(updateDoc(ref, { state: "recorded" }));
      await assertFails(deleteDoc(ref));
    }
  }
});

test("FAQ public read contract stays distinct from staff-only page and protected role data", async () => {
  for (const actor of actors) {
    await environment.clearFirestore();
    await seed(actor, "faqs");
    const db = client(actor);
    await assertSucceeds(getDoc(doc(db, "faqs", "existing")));
    await assertSucceeds(getDocs(collection(db, "faqs")));
    await (actor.health ? assertSucceeds : assertFails)(deleteDoc(doc(db, "faqs", "existing")));
  }
});


test("paged admin receipt queries and CPR transaction retain existing role boundaries", async () => {
  await environment.clearFirestore();
  const manager = actors.find((actor) => actor.health);
  const staff = actors.find((actor) => actor.approved && !actor.manager);
  await seed(staff, "staff_submissions");
  await seed(staff, "staff_submission_status_qa");
  const db = client(manager);
  const ref = collection(db, "staff_submissions");
  await assertSucceeds(getDocs(query(ref, where("status", "==", "submitted"), orderBy("submittedAt", "desc"), orderBy(documentId(), "desc"), limit(51))));
  await assertSucceeds(getCountFromServer(query(ref, where("status", "==", "submitted"))));
  const statusRef = doc(db, "staff_submission_status_qa", `${staff.staffId}_cpr-training-2026`);
  await assertSucceeds(runTransaction(db, async (transaction) => {
    await transaction.get(statusRef);
    transaction.set(statusRef, { staffId: staff.staffId, taskId: "cpr-training-2026", status: "completed",
      training: { completionMethod: "group", eventId: "CPR-1", completionDate: "2026-10-01", evidenceStatus: "completed", note: "synthetic" }, cprProjectionRevision: 1 });
  }));
  await assertFails(updateDoc(doc(client(staff), "staff_submission_status_qa", `${staff.staffId}_cpr-training-2026`), { cprProjectionRevision: 2 }));
});

test("real local Admin SDK: 100 synthetic staff / 80 offline CPR attendees / rollback and concurrent recovery", async () => {
  // This exercises the real server transaction, NOT an Admin SDK permission test:
  // Admin bypasses Rules; the existing role matrix verifies the client boundary.
  requireLocalTarget(PROJECT_ID, process.env.FIRESTORE_EMULATOR_HOST);
  assert.ok(!process.env.GOOGLE_APPLICATION_CREDENTIALS);
  assert.ok(!Object.keys(process.env).some(key => key.startsWith("FIREBASE_SERVICE_ACCOUNT")));
  const { initializeApp, deleteApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const { runManualCprBatch, MANUAL_CPR_MODE } = await import("../../server/lib/cprManualBatch.js");
  const { TrainingEventStore } = await import("../../server/lib/trainingEventStore.js");
  const { signatureKey } = await import("../../server/lib/trainingCenterPhase2.js");
  const { manualCprFixture } = await import("../../tests/fixtures/manualCprDb.js");
  await environment.clearFirestore();
  const app = initializeApp({ projectId: PROJECT_ID }, "local-manual-cpr-integration");
  const database = getFirestore(app);
  // Avoid optional ADC/universe metadata discovery; gRPC remains insecure loopback only.
  database.settings({ universeDomain: "googleapis.com" });
  try {
    assert.equal(database.projectId, PROJECT_ID);
    const fixture = manualCprFixture();
    assert.equal(fixture.directory.length, 100);
    const seedBatch = database.batch();
    for (const [path, data] of fixture.db.records) seedBatch.set(database.doc(path), data);
    await seedBatch.commit();
    let failProjectionOnce = true;
    const failedStatus = "staff_submission_status_qa/S010_cpr-training-2026";
    const db = {
      app: database.app, projectId: database.projectId,
      collection: (...args) => database.collection(...args),
      runTransaction: callback => database.runTransaction(transaction => callback({
        get: (...args) => transaction.get(...args),
        create: (...args) => transaction.create(...args),
        set: (ref, ...args) => {
          const result = transaction.set(ref, ...args);
          if (ref.path === failedStatus && failProjectionOnce) {
            failProjectionOnce = false;
            throw new Error("synthetic transaction rollback before commit");
          }
          return result;
        },
      })),
    };
    const context = { APP_ENV: "qa", QA_FIREBASE_PROJECT_ID: PROJECT_ID };
    const events = new TrainingEventStore({ database: () => db, context: () => context });
    const now = new Date("2026-10-16T06:00:00Z");
    const input = { requestId: "emulator-offline-cpr-2026", schoolYear: 2026,
      title: "합성 학교 단체 CPR 교육", date: "2026-05-20", startTime: "13:00", endTime: "15:00",
      basis: "합성 오프라인 참석 명부 대조 확인", staffIds: fixture.directory.slice(0, 80).map(person => person.staffId) };
    const call = async (body, commit = false) => runManualCprBatch({ db, context, actor: "S000",
      directory: fixture.directory, input: body, commit, now, events: await events.listEvents() });
    const preview = await call(input);
    assert.equal(preview.rows.length, 80);
    assert.equal((await database.collection("training_events_qa").get()).size, 0);
    assert.equal((await database.collection("staff_submission_status_qa").get()).size, 0);
    const confirmed = { ...input, reviewFingerprint: preview.reviewFingerprint, confirmedOfflineRoster: true };
    const first = await call(confirmed, true);
    assert.deepEqual(first.counts, { success: 79, skipped: 0, failed: 1, registered: 79 });
    assert.equal((await database.doc(failedStatus).get()).exists, false);
    assert.equal((await database.doc(`training_signature_ledger_qa/${signatureKey(first.eventId, "S010")}`).get()).exists, false);
    const retries = await Promise.all([call(confirmed, true), call(confirmed, true)]);
    assert.equal(retries.reduce((sum, result) => sum + result.counts.success, 0), 1);
    assert.ok(retries.every(result => result.counts.failed === 0 && result.counts.registered === 80));
    const statuses = await database.collection("staff_submission_status_qa").get();
    assert.equal(statuses.size, 80);
    assert.ok(statuses.docs.every(doc => doc.data().status === "completed" && doc.data().training.eventId === first.eventId));
    assert.equal((await database.doc("staff_submission_status_qa/S080_cpr-training-2026").get()).exists, false);
    assert.equal((await database.collection("training_events_qa").get()).size, 1);
    const pairs = (await database.collection("training_signature_ledger_qa").get()).docs.filter(doc => doc.id !== "__migration");
    assert.equal(pairs.length, 80);
    for (const pair of pairs) {
      const originals = await pair.ref.collection("signatures").get();
      assert.equal(originals.size, 1);
      const original = originals.docs[0].data();
      assert.equal(original.sourceType, MANUAL_CPR_MODE);
      assert.equal(original.signedAt, "");
      assert.equal(original.signatureFileId, null);
      assert.equal(original.manualEvidence.actor, "S000");
      assert.equal(original.manualEvidence.basis, input.basis);
      assert.equal((await originals.docs[0].ref.collection("history").get()).size, 1);
    }
    evidence.push({ scenario: "manual-cpr-real-local-admin-transaction", project: PROJECT_ID,
      syntheticStaff: 100, attendees: 80, firstSuccess: 79, firstFailed: 1,
      newOriginalsAfterConcurrentRetry: 1, totalOriginals: 80, fakeSignatures: 0, liveResources: 0 });
  } finally {
    await database.terminate();
    await deleteApp(app);
  }
});

test('read-only assignment auditor: real Emulator pages, counts, redaction and unchanged documents', async () => {
  await environment.clearFirestore();
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp({projectId:PROJECT_ID}, 'assignment-audit-test');
  const database = getFirestore(app);
  database.settings({universeDomain:'googleapis.com'});
  try {
    const batch = database.batch();
    const fields = uid => ({uid,schoolYear:2026,semester:2,active:true,roles:['staff'],staffId:`S-${uid}`});
    for (let n=0;n<201;n++) {
      const uid=`synthetic-${String(n).padStart(3,'0')}`;
      batch.set(database.doc(`users/${uid}`), {email:'PRIVATE_EMAIL_SENTINEL',displayName:'PRIVATE_NAME_SENTINEL'});
      batch.set(database.doc(`user_assignments/${uid}_2026_2`),fields(uid));
    }
    const variants = [
      ['bad-uid',{uid:'WRONG_UID_SENTINEL'}], ['bad-year',{schoolYear:'2026'}], ['bad-term',{semester:'2'}],
      ['bad-active',{active:'true'}], ['bad-roles',{roles:'admin'}], ['bad-staff',{staffId:null}],
      ['bad-homeroom',{roles:['homeroom'],grade:'1',classNo:1}], ['qa-only',{qaOnly:true}],
      ['inactive',{active:false}], ['training-only',{roles:['training_admin']}],
      ['pending',{assignmentSource:'google_signup_pending',roles:[],staffId:null,active:false}]
    ];
    for (const [uid,patch] of variants) {
      batch.set(database.doc(`users/${uid}`),{});
      batch.set(database.doc(`user_assignments/${uid}_2026_2`),{...fields(uid),...patch});
    }
    batch.set(database.doc('users/missing'),{});
    batch.set(database.doc('user_assignments/orphan_2026_2'),fields('orphan'));
    batch.set(database.doc('user_assignments/historical_2025_2'),{...fields('historical'),schoolYear:2025});
    batch.set(database.doc('user_assignments/misplaced'),fields('misplaced'));
    await batch.commit();
    const dump = async () => JSON.stringify(await Promise.all(['users','user_assignments'].map(async c =>
      (await database.collection(c).orderBy('__name__').get()).docs.map(d=>[d.id,d.data()]))));
    const before = await dump();
    const c = await auditAssignments(database);
    assert.equal(c.usersRead,213); assert.equal(c.assignmentsRead,215);
    assert.equal(c.currentChecked,214); assert.equal(c.historicalSkipped,1);
    assert.equal(c.compatible,204); assert.equal(c.incompatible,9); assert.equal(c.pendingRegistration,1);
    assert.equal(c.activeIncompatible,8);
    assert.equal(Object.entries(c).filter(([k])=>k.startsWith('activeIssues__')).reduce((sum,[,n])=>sum+n,0),8);
    assert.equal(c.inactive,2); assert.equal(c.missingCurrentAssignment,1); assert.equal(c.assignmentWithoutUser,3);
    assert.equal(c.uidOrPathError,2);
    for (const key of ['schoolYearError','semesterError','activeTypeError','rolesError','staffIdError','homeroomFieldsError','qaOnlyInProduction','trainingAdminOnly']) assert.equal(c[key],1,key);
    const args=['--project',PROJECT_ID,'--confirm-read-only',`${PROJECT_ID}:2026:2`], lines=[];
    assert.equal(await runAudit({args,env:{FIRESTORE_EMULATOR_HOST:process.env.FIRESTORE_EMULATOR_HOST},
      connect:async()=>({projectId:database.projectId,collection:name=>database.collection(name),terminate:async()=>{}}),output:x=>lines.push(x)}),2);
    assert.deepEqual(JSON.parse(lines[0]),c);
    assert.ok(Object.values(JSON.parse(lines[0])).every(Number.isInteger));
    assert.doesNotMatch(lines.join(''),/SENTINEL|synthetic-|S-|@/);
    const { spawnSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/auditAssignmentsReadOnly.mjs',import.meta.url)),...args],
      {env:process.env,encoding:'utf8',stdio:['ignore','pipe','pipe']});
    assert.equal(cli.status,2); assert.equal(cli.stderr,'');
    assert.deepEqual(JSON.parse(cli.stdout),c);
    assert.equal(await dump(),before);
  } finally { await database.terminate(); await deleteApp(app); }
});

test('assignment audit synthetic reported totals: four active incompatible documents have four exclusive groups', async () => {
  await environment.clearFirestore();
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp({projectId:PROJECT_ID}, 'assignment-audit-groups');
  const db = getFirestore(app); db.settings({universeDomain:'googleapis.com'});
  try {
    const batch = db.batch();
    const assignment = uid => ({uid,schoolYear:2026,semester:2,active:true,roles:['staff'],staffId:'PRIVATE_STAFF_SENTINEL'});
    for (let i=0;i<42;i++) {
      const uid=`compatible-${i}`;
      batch.set(db.doc(`user_assignments/${uid}_2026_2`),assignment(uid));
      if(i<41) batch.set(db.doc(`users/${uid}`),{displayName:'PRIVATE_NAME_SENTINEL'});
    }
    for (const [uid,patch,profile] of [
      ['qa-marked',{qaOnly:true},false],
      ['qa-role',{qaOnly:true,roles:['qa_PRIVATE_ROLE_SENTINEL']},false],
      ['empty-roles',{roles:[]},true],
      ['missing-staff',{staffId:null},true],
      ['inactive-one',{active:false,qaOnly:true,staffId:null},false],
      ['inactive-two',{active:false,qaOnly:true},false]
    ]) {
      batch.set(db.doc(`user_assignments/${uid}_2026_2`),{...assignment(uid),...patch});
      if(profile) batch.set(db.doc(`users/${uid}`),{});
    }
    batch.set(db.doc('user_assignments/historical_2025_2'),{...assignment('historical'),schoolYear:2025});
    await batch.commit();
    const count = async collection => (await db.collection(collection).count().get()).data().count;
    const c = await auditAssignments(db);
    for (const [k,n] of Object.entries({usersRead:43,assignmentsRead:49,historicalSkipped:1,currentChecked:48,
      compatible:42,incompatible:6,activeCompatible:42,inactive:2,missingCurrentAssignment:0,
      assignmentWithoutUser:5,rolesError:2,staffIdError:2,qaOnlyInProduction:4,activeIncompatible:4})) assert.equal(c[k],n,k);
    const keys = Object.keys(c).filter(k=>k.startsWith('activeIssues__'));
    assert.equal(keys.length,4); assert.equal(keys.reduce((sum,k)=>sum+c[k],0),4);
    for (const key of [
      'activeIssues__qaOnlyInProduction__supportedRolePresent__profileAbsent',
      'activeIssues__rolesError__qaOnlyInProduction__noSupportedRole__profileAbsent',
      'activeIssues__rolesError__noSupportedRole__profilePresent',
      'activeIssues__staffIdError__supportedRolePresent__profilePresent']) assert.equal(c[key],1);
    assert.doesNotMatch(JSON.stringify(c),/SENTINEL|compatible-|inactive-|qa_PRIVATE/);
    assert.equal(await count('users'),43); assert.equal(await count('user_assignments'),49);
  } finally { await db.terminate(); await deleteApp(app); }
});
