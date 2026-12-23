import ExcelJS from "exceljs";

export const NHIS_XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function nhisExportFilename(year) {
  return `${year}년_공단건강검진_유예신청현황.xlsx`;
}

export function nhisDeferralInScope(row, range) {
  if (row?.yearEnd?.choice !== "defer_requested") return false;
  if (range === "pending") return !row.deferral || row.deferral.state === "processing";
  if (range === "completed") return row.deferral?.state === "edi_processed";
  return range === "all" || range === "selected";
}

export async function makeNhisDeferralXlsx(year, entries) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("유예 신청 현황", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [
    { header: "연번", width: 8 }, { header: "성명", width: 21 }, { header: "부서", width: 22 },
    { header: "검진 연도", width: 13 }, { header: "신청일", width: 15 },
    { header: "처리 상태", width: 20 }, { header: "처리일", width: 15 },
  ];
  const states = { processing: "처리 중", edi_processed: "EDI 처리 완료", closed_unprocessed: "미처리 종결" };
  entries.forEach((entry, index) => sheet.addRow([
    index + 1, String(entry.name ?? ""), String(entry.department ?? ""), year, entry.requestedDate || "",
    states[entry.deferral?.state] || "처리 대기", entry.deferral?.processedDate || "",
  ]));
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0D4EA6" } };
  sheet.autoFilter = `A1:G${sheet.rowCount}`;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
