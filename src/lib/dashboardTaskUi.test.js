import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../pages/FirebaseDashboardPage.jsx", import.meta.url), "utf8");
const notifications = readFileSync(new URL("../components/AdminNotificationPanel.jsx", import.meta.url), "utf8");

test("dashboard prioritizes six work tasks and compact quick navigation", () => {
  assert.match(page, /오늘 확인할 업무/);
  assert.match(page, /buildDashboardTaskCards/);
  assert.match(page, /QUICK_ACTIONS/);
  assert.equal((page.match(/label: "(접수자료 검토|대상자별 제출 현황|결핵검진 유형·경로 확인|연구부 연수 원본 점검|CPR 교육 관리|법정의무연수 보고서)"/g) || []).length, 6);
  assert.ok(page.includes('label: "결핵검진 유형·경로 확인", href: "/firebase-admin/staff-submission-status?view=screening-types"'));
  assert.doesNotMatch(page, /MENU_GROUPS/);
  assert.doesNotMatch(page, /관리 메뉴/);
});

test("dashboard loads one annual TB dataset and joins counts in memory", () => {
  assert.equal((page.match(/loadHealthScreeningTypes\(/g) || []).length, 1);
  assert.match(page, /getTbDashboardCounts\(screeningData\.items\)/);
  assert.match(page, /Promise\.all\(/);
  assert.doesNotMatch(page, /staffId.*loadHealthScreeningTypes/);
});

test("dashboard keeps the optimized notification contract and limits visible rows", () => {
  assert.match(page, /compact maxItems=\{3\}/);
  assert.match(notifications, /notifications\.notifications\.slice\(0, maxItems\)/);
  assert.match(notifications, /useAdminNotifications\(\{ user, enabled, mode, cursor: pages\.at\(-1\) \}\)/);
});

test("dashboard responsive layout uses two mobile columns and three desktop columns", () => {
  assert.match(page, /grid-cols-2 gap-2 lg:grid-cols-3/);
  assert.match(page, /lg:grid-cols-\[minmax\(0,2fr\)_minmax\(280px,1fr\)\]/);
});
