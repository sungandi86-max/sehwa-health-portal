import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import { summarizeResearchRows, summarizeSourceOnlyExceptions } from "./healthMandatoryTrainingAnalysis.js";
import { buildTrainingReportModel, makeTrainingReportXlsx } from "./trainingReports.js";
import { hasDirectoryAdminAccess } from "./lib/staffDirectory.js";
import { createTrainingReportsHandler } from "../api/firebase/admin/training-reports.js";

const sourceHeader = ["순", "직책", "성명", "이수 번호", "교육수료일", "이수상태", "과정명", "교육기관", "사이트 주소"];
const exceptionHeader = ["적용연도", "성명", "직책", "제외사유", "확인상태", "비고"];

function fixture(titleRows = [["2026 법정의무연수 묶음 과정"]]) {
  const source = summarizeResearchRows([
    ...titleRows,
    sourceHeader,
    [1, "교장", "가교장", "CERT-001", "2026. 9. 22.", "이수완료", "합성 과정", "합성 기관", "https://example.test/course"],
    [2, "교사", "나교사", "CERT-002", "", "이수완료"],
    [3, "교사", "다교사", "", "", ""],
    [4, "교사", "라휴직", "CERT-004", "", "이수완료"],
    [5, "시간강사", "마강사", "CERT-005", "", "이수완료"],
    [6, "교사", "바퇴직", "CERT-006", "", "이수완료"],
  ]);
  const exceptions = summarizeSourceOnlyExceptions([
    exceptionHeader,
    [2026, "바퇴직", "교사", "퇴직", "확인완료", ""],
  ], 2026);
  const directory = [
    { staffId: "T001", name: "가교장", position: "교장", department: "관리자", target: "대상", employmentStatus: "재직", seniorLeader: "O", newEmployee: "", nonRegular: "" },
    { staffId: "T002", name: "나교사", position: "교사", department: "교무부", target: "대상", employmentStatus: "재직", seniorLeader: "", newEmployee: "O", nonRegular: "" },
    { staffId: "T003", name: "다교사", position: "교사", department: "교무부", target: "대상", employmentStatus: "재직", seniorLeader: "", newEmployee: "", nonRegular: "O" },
    { staffId: "T004", name: "라휴직", position: "교사", department: "교무부", target: "대상", employmentStatus: "휴직", seniorLeader: "", newEmployee: "", nonRegular: "" },
    { staffId: "T005", name: "마강사", position: "시간강사", department: "교무부", target: "대상", employmentStatus: "재직", seniorLeader: "", newEmployee: "", nonRegular: "" },
  ];
  return { source, exceptions, directory, directoryStats: { reportFlagColumnsPresent: true }, taskEnabled: true };
}

test("completed current targets alone appear in preview and performance counts", () => {
  const model = buildTrainingReportModel({ ...fixture(), reportId: "violence" });
  assert.equal(model.preview.targetCount, 3);
  assert.equal(model.preview.completedCount, 2);
  assert.equal(model.preview.unknownCount, 1);
  assert.deepEqual(model.rows.map((row) => row.name), ["가교장", "나교사"]);
  assert.deepEqual(model.preview.performance, {
    all: { target: 3, completed: 2 },
    senior: { target: 1, completed: 1 },
    newEmployee: { target: 1, completed: 1 },
    nonRegular: { target: 1, completed: 0 },
    principalCompleted: true,
  });
  assert.equal(JSON.stringify(model.preview).includes("CERT-"), false);
});

test("missing certificate blocks download and source reconciliation errors block preview", () => {
  const data = fixture();
  data.source.rows[0].completionNumber = "";
  const model = buildTrainingReportModel({ ...data, reportId: "violence" });
  assert.equal(model.preview.canDownload, false);
  assert.equal(model.preview.certificateMissing, 1);
  data.source.rows.push({ realName: "미확인", position: "교사", sourceStatus: "", completionNumber: "", completionDate: "" });
  data.source.stats.validRows += 1;
  assert.throws(() => buildTrainingReportModel({ ...data, reportId: "violence" }), /source-only/);
});

test("child abuse uses official roster cells; disability workbook excludes dates", async () => {
  const data = fixture();
  const child = buildTrainingReportModel({ ...data, reportId: "childAbuse" });
  assert.equal(child.preview.completedCount, 2);
  assert.equal(child.preview.onlineRoster.count, child.preview.completedCount);
  assert.equal(child.rows.length, child.preview.completedCount);
  assert.equal(child.preview.completionDateMissing, 1);
  assert.equal(child.preview.invalidDates, 0);
  const childBook = new ExcelJS.Workbook();
  await childBook.xlsx.load(await makeTrainingReportXlsx(child));
  const childSheet = childBook.getWorksheet("이수자 명단(학교용 서식)");
  assert.ok(childBook.getWorksheet("(시트2)온라인과정 예시"));
  assert.deepEqual(childSheet.model.merges, ["A1:J1", "F2:J2"]);
  assert.equal(childSheet.getCell("I3").value, "교육수료일");
  assert.equal(childSheet.getCell("A4").value, "예시1");
  assert.equal(childSheet.getCell("A5").value, "예시2");
  const commonCourse = ["2026 법정의무연수 묶음 과정", "서울특별시교육청교육연수원", "www.seti.go.kr"];
  assert.deepEqual(childSheet.getRow(6).values.slice(3, 10), ["세화여자고등학교", "교장", "가교장", ...commonCourse, "2026-09-22"]);
  assert.equal(childSheet.getCell("I7").value, null);
  assert.equal(childSheet.getCell("E7").value, "나교사");
  assert.deepEqual(childSheet.getRow(7).values.slice(6, 9), commonCourse);
  assert.equal(childSheet.getRow(8).hasValues, false);
  assert.equal(JSON.stringify(childSheet.getRow(6).values).includes("CERT-"), false);

  const disability = buildTrainingReportModel({ ...data, reportId: "disability" });
  const disabilityBook = new ExcelJS.Workbook();
  await disabilityBook.xlsx.load(await makeTrainingReportXlsx(disability));
  assert.equal(disabilityBook.getWorksheet("이수명부").getCell("E3").value, "이수번호");
  assert.equal(disabilityBook.getWorksheet("이수명부").getCell("D4").value, "장애인식개선(사회적)");
});

test("child abuse follows a renamed top-of-sheet course and blocks missing or ambiguous titles", async () => {
  const renamed = fixture([["연수 과정명", "2026 변경된 공통 연수"]]);
  const model = buildTrainingReportModel({ ...renamed, reportId: "childAbuse" });
  assert.equal(model.preview.canDownload, true);
  assert.ok(model.rows.every((row) => row.courseName === "2026 변경된 공통 연수"));
  for (const top of [[], [["과정명: 과정 A"], ["과정명: 과정 B"]]]) {
    const data = fixture(top);
    const blocked = buildTrainingReportModel({ ...data, reportId: "childAbuse" });
    assert.equal(blocked.preview.canDownload, false);
    assert.match(blocked.preview.blockingReasons.join(" "), /시트 상단의 공통 연수 과정명/);
    await assert.rejects(makeTrainingReportXlsx(blocked));
    assert.equal(buildTrainingReportModel({ ...data, reportId: "disability" }).preview.canDownload, true);
  }
});

test("child abuse retains certificate validation without printing certificate numbers", () => {
  const data = fixture();
  data.source.rows[0].completionNumber = "";
  const model = buildTrainingReportModel({ ...data, reportId: "childAbuse" });
  assert.equal(model.preview.certificateMissing, 1);
  assert.equal(model.preview.canDownload, false);
});

test("official roster uses uniform wrapping rows before and after both template boundaries", async () => {
  const model = buildTrainingReportModel({ ...fixture(), reportId: "childAbuse" });
  const item = model.rows[0];
  const course = "2026 법정의무연수 묶음 과정 — 아동학대 예방 및 신고의무자교육 공통 과정";
  const require = createRequire(import.meta.url);
  const zip = createRequire(require.resolve("exceljs"))("jszip");
  const originalBytes = await readFile(new URL("./templates/child-abuse-online-roster.xlsx", import.meta.url));
  const original = await zip.loadAsync(originalBytes);
  const templateBook = new ExcelJS.Workbook();
  await templateBook.xlsx.load(originalBytes);
  for (const count of [59, 60, 61, 77, 103]) {
    model.rows = Array.from({ length: count }, (_, i) => ({ ...item, name: `합성 ${i + 1}`, courseName: course }));
    const workbook = new ExcelJS.Workbook();
    const output = await makeTrainingReportXlsx(model);
    await workbook.xlsx.load(output);
    const sheet = workbook.worksheets[0];
    const finalRow = count + 5;
    assert.equal(sheet.getCell(`A${finalRow}`).value, count);
    assert.equal(sheet.getCell(`E${finalRow}`).value, `합성 ${count}`);
    assert.deepEqual(sheet.model.merges, templateBook.worksheets[0].model.merges);
    assert.deepEqual(sheet.pageSetup, templateBook.worksheets[0].pageSetup);
    assert.equal(sheet.rowCount, Math.max(105, finalRow));
    for (let r = 6; r <= finalRow; r++) {
      const row = sheet.getRow(r);
      assert.equal(row.height, 48, `count ${count}, row ${r}`);
      assert.equal(row.getCell(6).alignment.wrapText, true);
      assert.equal(row.getCell(6).value, course);
      for (let c = 1; c <= 10; c++) {
        assert.deepEqual(row.getCell(c).style, templateBook.worksheets[0].getRow(6).getCell(c).style);
      }
    }
    const generated = await zip.loadAsync(output);
    for (const [path, entry] of Object.entries(original.files)) {
      if (entry.dir || path === "xl/worksheets/sheet1.xml") continue;
      assert.deepEqual(await generated.file(path).async("nodebuffer"), await entry.async("nodebuffer"), path);
    }
  }
});

test("invalid nonblank completion date blocks child abuse download", () => {
  const data = fixture();
  data.source.rows[0].completionDate = "2026. 2. 30.";
  const model = buildTrainingReportModel({ ...data, reportId: "childAbuse" });
  assert.equal(model.preview.invalidDates, 1);
  assert.equal(model.preview.canDownload, false);
});

test("violence workbook uses the requested course column and rejects missing classification headers", async () => {
  const data = fixture();
  const model = buildTrainingReportModel({ ...data, reportId: "violence" });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await makeTrainingReportXlsx(model));
  const sheet = workbook.getWorksheet("이수명부");
  assert.equal(sheet.getCell("D3").value, "연수과정명");
  assert.equal(sheet.getCell("D4").value, "4대폭력예방");
  assert.equal(sheet.getCell("E3").value, "이수번호");
  data.directoryStats.reportFlagColumnsPresent = false;
  assert.throws(() => buildTrainingReportModel({ ...data, reportId: "violence" }), /실적 분류 열/);
});

test("admin role gate accepts only active health teacher or admin assignments", () => {
  assert.equal(hasDirectoryAdminAccess({ active: true, roles: ["admin"] }), true);
  assert.equal(hasDirectoryAdminAccess({ active: true, roles: ["health_teacher"] }), true);
  assert.equal(hasDirectoryAdminAccess({ active: true, roles: ["staff"] }), false);
  assert.equal(hasDirectoryAdminAccess({ active: true, roles: ["homeroom"] }), false);
  assert.equal(hasDirectoryAdminAccess({ active: false, roles: ["admin"] }), false);
});

test("report endpoint returns 401 or 403 before reading source and never returns certificate in preview", async () => {
  const calls = [];
  const response = () => ({
    statusCode: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  });
  for (const access of [{ ok: false, status: 401, message: "로그인이 필요합니다." }, { ok: false, status: 403, message: "관리자 권한이 없습니다." }]) {
    const handler = createTrainingReportsHandler({ verifyAdmin: async () => access, readModel: async () => { calls.push("read"); } });
    const res = response();
    await handler({ method: "GET", query: { report: "violence" } }, res);
    assert.equal(res.statusCode, access.status);
  }
  assert.deepEqual(calls, []);

  const handler = createTrainingReportsHandler({
    verifyAdmin: async () => ({ ok: true, db: {} }),
    readModel: async () => ({ preview: { targetCount: 1, sampleRows: [], canDownload: true }, rows: [{ certificateNumber: "CERT-SECRET" }] }),
  });
  const res = response();
  await handler({ method: "GET", query: { report: "violence" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.stringify(res.body).includes("CERT-SECRET"), false);
});

test("child abuse HWPX endpoint accepts confirmed inputs and returns the official content type", async () => {
  let received = null;
  const handler = createTrainingReportsHandler({
    verifyAdmin: async () => ({ ok: true, db: {} }),
    readModel: async () => ({
      preview: {
        canDownload: false,
        resultReport: {
          institutionName: "세화여자고등학교",
          principal: "교장",
          totalCount: 84,
          completedCount: 51,
        },
      },
    }),
    makeHwpx: async (input) => {
      received = input;
      return Buffer.from("hwpx");
    },
  });
  const res = {
    statusCode: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
  await handler({
    method: "POST",
    query: { report: "childAbuse", action: "hwpx" },
    body: JSON.stringify({
      institutionName: "확인한 기관명",
      address: "서울 서초구",
      principal: "확인한 기관장",
      trainingPeriod: "2026. 3. 2. ~ 9. 30.",
      educationHours: "1시간",
      educationMethod: "(인터넷) 복지부 위탁 기관",
      totalCount: 80,
      completedCount: 50,
      referenceDate: "2026-12-31",
    }),
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "application/hwp+zip");
  assert.match(res.headers["Content-Disposition"], /filename\*=UTF-8''/);
  assert.equal(received.totalCount, 80);
  assert.equal(received.completedCount, 50);
  assert.equal(received.institutionName, "확인한 기관명");
  assert.equal(received.principal, "확인한 기관장");

  const blockedExcel = {
    statusCode: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
  await handler({
    method: "GET",
    query: { report: "childAbuse", action: "download" },
  }, blockedExcel);
  assert.equal(blockedExcel.statusCode, 409);

  const validatingHandler = createTrainingReportsHandler({
    verifyAdmin: async () => ({ ok: true, db: {} }),
    readModel: async () => ({
      preview: {
        canDownload: true,
        resultReport: {
          institutionName: "세화여자고등학교",
          principal: "교장",
          totalCount: 84,
          completedCount: 51,
        },
      },
    }),
  });
  const missingCounts = {
    statusCode: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
  await validatingHandler({
    method: "POST",
    query: { report: "childAbuse", action: "hwpx" },
    body: JSON.stringify({
      institutionName: "확인한 기관명",
      address: "서울 서초구",
      principal: "확인한 기관장",
      trainingPeriod: "2026. 3. 2. ~ 9. 30.",
      educationHours: "1시간",
      educationMethod: "(인터넷) 복지부 위탁 기관",
    }),
  }, missingCounts);
  assert.equal(missingCounts.statusCode, 400);

  const oversized = {
    statusCode: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
  await handler({
    method: "POST",
    query: { report: "childAbuse", action: "hwpx" },
    body: JSON.stringify({ ignored: "가".repeat(20_000) }),
  }, oversized);
  assert.equal(oversized.statusCode, 413);
});

test("child abuse HWPX endpoint keeps fatal source validation blocking", async () => {
  const handler = createTrainingReportsHandler({
    verifyAdmin: async () => ({ ok: true, db: {} }),
    readModel: async () => { throw new Error("연구부 source-only 정합성 오류"); },
  });
  const res = {
    statusCode: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
  await handler({
    method: "POST",
    query: { report: "childAbuse", action: "hwpx" },
    body: "{}",
  }, res);
  assert.equal(res.statusCode, 409);
});
