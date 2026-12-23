import test from "node:test";
import assert from "node:assert/strict";
import { filterNhisRoster, nextDeferralState } from "./nhisCheckups.js";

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
