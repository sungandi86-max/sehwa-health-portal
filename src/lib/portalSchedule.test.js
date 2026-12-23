import test from "node:test";
import assert from "node:assert/strict";
import { buildHomeSchedules, filterCurrentPortalItems, needsDateReview } from "./portalSchedule.js";

test("home uses published dates in Seoul without reading notice prose or rolling May into next year", () => {
  const now = new Date("2026-12-22T15:00:00Z");
  const rows = [
    { title: "past", date: "5월 21일 5교시" },
    { title: "hidden", visible: false },
    { title: "expired", endAt: "2026-12-22", date: "수시" },
    { title: "finished", status: "운영 종료", schedule: "2026-12-30" },
    { title: "current", schedule: "2026년 12월 21일~23일" },
    { title: "upcoming", schedule: "2026-12-25 ~ 2027-01-02" },
    { title: "ongoing", date: "수시", description: "2026-05-01" },
    { title: "unknown", description: "2026-01-01" },
  ];
  assert.deepEqual(filterCurrentPortalItems(rows, now).map(row => row.title), ["current", "upcoming", "ongoing", "unknown"]);
  assert.deepEqual(buildHomeSchedules([rows], now).map(row => row.title), ["current", "upcoming", "ongoing"]);
  assert.equal(needsDateReview(rows[0]), true);
  assert.equal(needsDateReview(rows[6]), false);
  assert.equal(needsDateReview(rows[7]), true);
});
