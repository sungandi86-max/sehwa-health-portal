import test from "node:test";
import assert from "node:assert/strict";
import { filterNhisRoster, nextDeferralState, nhisEntry, openNhisDeferralWindow, summarizeNhisRoster } from "./nhisCheckups.js";

test("deferral shortcut uses only the server date and the configured period", () => {
  const period = { start: "2026-12-20", end: "2026-12-28" };
  for (const today of [undefined, "2026-12-19", "2026-12-29"]) {
    assert.equal(openNhisDeferralWindow({ today, window: { yearEnd: period }, capabilities: { yearEnd: true } }), null);
  }
  for (const today of [period.start, period.end]) {
    assert.equal(openNhisDeferralWindow({ today, window: { yearEnd: period }, capabilities: { yearEnd: false } }), period);
  }
  assert.equal(openNhisDeferralWindow({ today: period.start, window: {} }), null);
});

test("deep links do not confer health-teacher or clerk access", () => {
  const clerk = { clerk: true };
  const teacher = { health: true };
  for (const entry of ["admin", "edi", "bogus", null]) assert.equal(nhisEntry({}, entry).mode, "self");
  assert.equal(nhisEntry(clerk, "admin").adminLayout, false);
  assert.equal(nhisEntry(teacher, "edi").mode, "self");
  assert.deepEqual(nhisEntry(clerk, "edi"), { mode: "management", role: "clerk", tab: "edi", adminLayout: false });
  assert.deepEqual(nhisEntry(teacher, "admin"), { mode: "management", role: "health", tab: "all", adminLayout: true });
  assert.equal(nhisEntry({ ...teacher, ...clerk }, "edi").role, "clerk");
});

test("NHIS filters distinguish official non-examination, unanswered and deferral", () => {
  const entries = [
    { staffId: "S1", name: "합성 가", department: "연구부", ediState: "unknown", surveyResponseState: "unanswered" },
    { staffId: "S2", name: "합성 나", department: "행정실", ediState: "not_examined", surveyResponseState: "answered",
      yearEnd: { choice: "defer_requested" } },
  ];
  const ids = (filter, term = "") => filterNhisRoster(entries, filter, term).map((row) => row.staffId);
  assert.deepEqual(ids("not_examined"), ["S2"]);
  assert.deepEqual(ids("unanswered"), ["S1"]);
  assert.deepEqual(ids("defer_requested"), ["S2"]);
  assert.deepEqual(ids("all", " 연구부 "), ["S1"]);
  assert.deepEqual(ids("not_examined", "합성 가"), []);
});

test("batch processing choices follow existing deferral transitions", () => {
  const item = { yearEnd: { choice: "defer_requested" } };
  assert.equal(nextDeferralState(item), "processing");
  assert.equal(nextDeferralState({ ...item, deferral: { state: "processing" } }), "edi_processed");
  assert.equal(nextDeferralState({ ...item, deferral: { state: "edi_processed" } }), "");
  assert.equal(nextDeferralState({ yearEnd: { choice: "contact_requested" } }), "");
});

test("official examination rate requires complete EDI classification at one reference date", () => {
  const classify = (ediState, asOf = "2026-11-20") => ({ ediState, edi: { asOf } });
  const rows = [classify("examined"), classify("not_examined"), classify("not_eligible")];
  assert.equal(summarizeNhisRoster(rows).rate, 50);
  assert.equal(summarizeNhisRoster([...rows, { ediState: "unknown", planState: "combined" }]).rate, null);
  assert.equal(summarizeNhisRoster([...rows, classify("examined", "2026-11-21")]).rate, null);
  assert.equal(summarizeNhisRoster([{ ediState: "unknown", planState: "already_examined" }]).examined, 0);
});
