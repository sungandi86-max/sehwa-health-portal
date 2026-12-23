import assert from "node:assert/strict";
import test from "node:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { makeSyntheticEdiPdf } from "../../tools/browser/nhisEdiFixture.mjs";
import { extractNhisEdiLayout, planNhisEdiImport } from "./nhisEdiPdfLayout.js";

test("three-page EDI report returns only dates and permitted cells", async () => {
  const task = getDocument({ data: await makeSyntheticEdiPdf(), verbosity: 0, isEvalSupported: false });
  try {
    const data = await extractNhisEdiLayout(await task.promise);
    assert.deepEqual([data.received, data.printed, data.entries.length], ["2026-12-16", "2026-12-21", 39]);
    assert.deepEqual(["examined", "not_examined", "not_eligible"].map((state) => data.entries.filter((row) => row.state === state).length), [22, 16, 1]);
    assert.ok(data.entries.every((row) => Object.keys(row).join(",") === "number,name,department,state"));
    assert.doesNotMatch(JSON.stringify(data), /000000|주민등록|구강검진|암검진/);
  } finally { await task.destroy(); }
});

test("empty or foreign layouts are rejected instead of being interpreted as a roster", async () => {
  const pdf = (items) => ({ numPages: 1, getPage: async () => ({ view: [0, 0, 841.89, 595.28], getTextContent: async () => ({ items }) }) });
  await assert.rejects(extractNhisEdiLayout(pdf([])), /스캔본/);
  await assert.rejects(extractNhisEdiLayout(pdf([{ str: "unrelated", transform: [1, 0, 0, 1, 65, 400] }])), /양식/);
});

test("matches require operator selection and omit duplicate, conflicting, stale or absent rows", () => {
  const row = (number, name, department, state = "examined") => ({ number, name, department, state });
  const roster = [
    { staffId: "A", name: "합성가", department: "행정실", edi: { asOf: "2026-11-16", state: "examined" } },
    { staffId: "B", name: "합성가", department: "교무부" },
    { staffId: "C", name: "합성나", department: "연구부", edi: { asOf: "2026-12-01" } },
    { staffId: "E", name: "합성마", department: "연구부" },
  ];
  const entries = [row(1, "합성가", "행정실"), row(2, "합성나", "교무부"), row(3, "합성다", ""), row(4, "합성라", ""), row(5, "합성라", "", "not_examined")];
  assert.equal(planNhisEdiImport(entries, roster, {}, "2026-11-16").filter((r) => r.ready).length, 0);
  const actual = planNhisEdiImport(entries, roster, { 1: "A", 2: "C" }, "2026-11-16");
  assert.equal(actual[0].unchanged, true);
  assert.deepEqual(actual.slice(1).map((r) => r.reason), ["더 최신인 기록 있음", "명단에 없음", "상충하는 상태", "상충하는 상태"]);
  assert.deepEqual(actual.flatMap((r) => r.candidates.map((c) => c.staffId)), ["A", "B", "C"]);
});
