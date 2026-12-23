import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { personalTbEvidenceRequired, SCREENING_TYPE_OPTIONS, TB_ROUTE_OPTIONS, countTbRouteGroups, retainTbRouteDetail, screeningSourceLabel, screeningConfirmationLabel, screeningSelfConfirmationDateLabel, screeningTypeLabel, tbRouteGroup } from "./healthScreeningTypes.js";
import { hasEvidenceRouteMismatch, joinTbScreeningWorkflow } from "./tbScreeningWorkflowModel.js";

test("route groups preserve legacy detail, distinguish unanswered, and never confer completion", () => {
  const details = ["nhis", "employment", "individual", "group", "none", "other", null];
  assert.deepEqual(TB_ROUTE_OPTIONS.map(({ value }) => value), ["group", "personal_evidence", "individual_review"]);
  assert.deepEqual(details.map(tbRouteGroup), ["personal_evidence", "personal_evidence", "personal_evidence", "group", "individual_review", "individual_review", "unanswered"]);
  assert.deepEqual(countTbRouteGroups(details.map((screeningType) => ({ screeningType }))),
    { group: 1, personal_evidence: 3, individual_review: 2, unanswered: 1 });
  assert.equal(retainTbRouteDetail("employment", "personal_evidence"), "employment");
  assert.equal(retainTbRouteDetail("group", "personal_evidence"), "personal_evidence");
  for (const screeningType of ["personal_evidence", "individual_review"]) {
    assert.equal(joinTbScreeningWorkflow({ staffId: "S1", schoolYear: 2026,
      route: { staffId: "S1", schoolYear: 2026, screeningType } }).completed, false);
  }
  for (const type of ["individual", "nhis", "employment"]) assert.equal(hasEvidenceRouteMismatch("personal_evidence", type), false);
  assert.equal(hasEvidenceRouteMismatch("employment", "nhis"), true);
});

test("migrated routes have a distinct user-safe source label", () => {
  assert.equal(screeningSourceLabel({ source: "legacy_firestore_backfill" }), "기존 자료 이관");
  assert.equal(screeningSourceLabel({ source: "self" }), "본인 선택");
  assert.equal(screeningSourceLabel({ source: "admin", selfChoice: null }), "관리자 입력");
  assert.equal(screeningSourceLabel({ source: "admin", selfChoice: { screeningType: "nhis" } }), "관리자 수정");
  const migrated = { source: "legacy_firestore_backfill", selfChoice: null, confirmedBy: null, confirmedAt: null };
  assert.equal(screeningConfirmationLabel(migrated), "미확인");
  assert.equal(screeningSelfConfirmationDateLabel(migrated), "—");
  assert.equal(screeningSourceLabel(null), "기록 없음");
});
test("school group screening has a distinct label and does not require personal evidence", () => {
  assert.deepEqual(SCREENING_TYPE_OPTIONS.map((item) => item.value), ["nhis", "employment", "individual", "group", "none", "other"]);
  assert.equal(screeningTypeLabel("group"), "학교 단체검진");
  assert.equal(personalTbEvidenceRequired("group"), false);
  for (const type of ["nhis", "employment", "individual", "none", "other", null]) {
    assert.equal(personalTbEvidenceRequired(type), true);
  }
});
test("staff and administrator panels render migration provenance without internal details", () => {
  for (const path of ["../components/HealthScreeningTypePanel.jsx", "../components/HealthScreeningTypeAdminPanel.jsx"]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(source, /screeningSourceLabel/);
    assert.match(source, /personalTbEvidenceRequired/);
    assert.doesNotMatch(source, /manifestHash|sourceDocumentId/);
  }
});
