import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ExcelJS from "exceljs";

// Use ExcelJS's ZIP dependency to preserve parts it cannot round-trip (drawings and printer settings).
const require = createRequire(import.meta.url);
const JSZip = createRequire(require.resolve("exceljs"))("jszip");
const template = new URL("./templates/child-abuse-online-roster.xlsx", import.meta.url);
const escapeXml = (value) => String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
  .replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);

export async function makeChildAbuseRosterXlsx(rows) {
  const bytes = await readFile(template);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.getWorksheet("이수자 명단(학교용 서식)");
  if (!sheet || !workbook.getWorksheet("(시트2)온라인과정 예시")) throw new Error("교육청 엑셀 서식을 확인해 주세요.");

  const zip = await JSZip.loadAsync(bytes);
  const path = "xl/worksheets/sheet1.xml";
  let xml = await zip.file(path).async("string");
  const lastRow = sheet.rowCount;
  const rowXml = [...xml.matchAll(/<row r="(\d+)"[^>]*>.*?<\/row>/gs)];
  const templates = new Map(rowXml.map(([source, index]) => [Number(index), source]));
  const dataRow = templates.get(6);
  if (!dataRow) throw new Error("교육청 엑셀 서식의 명단 행을 확인해 주세요.");
  const end = Math.max(lastRow, rows.length + 5);
  const output = [];
  for (let index = 6; index <= end; index++) {
    const item = rows[index - 6];
    if (!item) {
      const blankRow = templates.get(index);
      if (!blankRow) throw new Error("교육청 엑셀 서식의 명단 행을 확인해 주세요.");
      output.push(blankRow.replace(/(<c r="A\d+"[^>]*>)<v>\d+<\/v><\/c>/, "$1</c>"));
      continue;
    }
    const values = [index - 5, "", "세화여자고등학교", item.position, item.name,
      item.courseName, item.educationProvider, item.courseSite,
      item.completionDate instanceof Date ? item.completionDate.toISOString().slice(0, 10) : "", ""];
    // The template switches to non-wrapping styles after its first 60 roster rows.
    output.push(dataRow.replace('<row r="6"', `<row r="${index}" ht="48" customHeight="1"`).replace(
      /<c r="([A-J])\d+"([^>]*?)(?:\/>|>.*?<\/c>)/gs,
      (_, column, style) => {
        const value = values?.[column.charCodeAt(0) - 65];
        const start = `<c r="${column}${index}"${style}`;
        if (value == null || value === "") return `${start}/>`;
        if (typeof value === "number") return `${start}><v>${value}</v></c>`;
        return `${start} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
      },
    ));
  }
  const last = templates.get(lastRow);
  xml = xml.slice(0, xml.indexOf(dataRow)) + output.join("") + xml.slice(xml.indexOf(last) + last.length);
  xml = xml.replace(/(<dimension ref="A1:J)\d+/, (_, prefix) => `${prefix}${end}`);
  zip.file(path, xml);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
