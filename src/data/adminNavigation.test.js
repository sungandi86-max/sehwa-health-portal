import assert from "node:assert/strict";
import test from "node:test";
import { ADMIN_HOME, ADMIN_NAV_GROUPS, getAdminNavGroups, getActiveAdminNavigation, getAdminBreadcrumbs } from "./adminNavigation.js";

const location = (pathname, search = "", hash = "") => ({ pathname, search, hash });

test("admin navigation preserves the dashboard and five workflow groups", () => {
  assert.equal(ADMIN_HOME.to, "/firebase-dashboard");
  assert.deepEqual(ADMIN_NAV_GROUPS.map(({ label }) => label), ["제출·검토", "검진·검사", "교육·연수", "계정·권한", "감염병"]);
  assert.equal(ADMIN_NAV_GROUPS.flatMap(({ items }) => items).filter(({ to }) => to).length, 20);
});

test("screening group distinguishes TB workflow, mixed receipts, NHIS and the existing live schedule", () => {
  const group = getAdminNavGroups(true).find(({ id }) => id === "screening");
  assert.deepEqual(group.items.map(({ label }) => label), ["결핵검진 유형·경로 확인", "결핵검진 완료 현황", "검진 확인자료 접수", "공단 건강검진 관리", "별도검사 운영 도우미"]);
  assert.equal(group.items[2].to, "/firebase-admin/submissions?tab=staff");
  assert.equal(group.items[4].to, "/firebase-checkups/live?view=admin");
  assert.equal(getAdminNavGroups(false).find(({ id }) => id === "screening").items.some(({ id }) => id === "nhis-management"), false);
  assert.equal(getActiveAdminNavigation(location("/firebase-checkups/nhis", "?view=admin")).itemId, "nhis-management");
  assert.equal(getActiveAdminNavigation(location("/firebase-checkups/nhis", "?view=edi")).itemId, null);
});

test("specific query and hash destinations win over their parent screen", () => {
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/submissions", "?tab=infection")).itemId, "infection-reports");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/submission-status", "?item=cpr")).itemId, "cpr-receipts");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "?view=cpr-completion&task=cpr-training-2026")).itemId, "cpr-completion");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "?view=tb-completion&task=tb-screening-2026")).itemId, "tb-completion");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/trainings", "?mode=manual-cpr-2026")).itemId, "cpr-batch");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "?view=research-check", "#training-source-refresh")).itemId, "research-refresh");
});

test("existing direct URLs keep a useful active destination", () => {
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/submissions")).itemId, "submissions");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/submission-status")).itemId, "submission-status");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status")).itemId, "completion-status");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/trainings")).itemId, "trainings");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "?task=cpr-training-2026")).itemId, "cpr-completion");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "?task=cpr-training-2026", "#completion-status")).itemId, "cpr-completion");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "?view=research-check")).itemId, "research-check");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "", "#annual-screening-type")).itemId, "screening-types");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "", "#training-source-check")).itemId, "research-check");
  assert.equal(getActiveAdminNavigation(location("/firebase-admin/staff-submission-status", "", "#legal-training-exceptions")).itemId, "training-exceptions");
});

test("breadcrumbs describe the workflow without changing the destination", () => {
  assert.deepEqual(getAdminBreadcrumbs(location("/firebase-dashboard")), [{ label: "관리자 홈" }]);
  assert.deepEqual(getAdminBreadcrumbs(location("/firebase-admin/staff-submission-status", "", "#training-source-check")), [
    { label: "관리자 홈", to: "/firebase-dashboard" },
    { label: "교육·연수" },
    { label: "연구부 연수 원본 점검" },
  ]);
});
