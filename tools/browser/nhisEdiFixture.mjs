import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { demoEdiDates } from "./nhisDemoDates.js";

export const sampleEdiName = (index) => `합성검진${"가나다라마바사아자차카타파하"[Math.floor(index / 14)]}${"가나다라마바사아자차카타파하"[index % 14]}`;
export const sampleEdiDepartment = (index) => ["연구부", "교무부", "행정실"][index % 3];

export async function makeSyntheticEdiPdf() {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await readFile(new URL("../../node_modules/@expo-google-fonts/noto-sans-kr/400Regular/NotoSansKR_400Regular.ttf", import.meta.url)), { subset: true });
  let index = 0;
  for (const count of [14, 25, 0]) {
    const page = pdf.addPage([841.89, 595.28]);
    const write = (text, x, y) => page.drawText(text, { x, y, size: 8, font });
    write("합성 시연 전용 건강검진 대상자", 72, 550);
    write(`받은 일자: ${demoEdiDates.received.replaceAll("-", ".")}`, 80, 528);
    write(`출력 일자: ${demoEdiDates.printed.replaceAll("-", ".")}`, 658, 528);
    for (const [label, x] of [["연번", 69], ["부서명", 113], ["증번호", 174], ["가입자명", 225], ["주민등록번호", 279], ["근무구분", 352]]) write(label, x, 457);
    for (const [label, x] of [["일반검진", 394], ["구강검진", 435], ["암검진", 538]]) write(label, x, 462);
    write("실시여부", 394, 453); write("실시여부", 435, 453); write("대상여부", 538, 453);
    if (!count) write("합성 안내문: 수검완료 미수검 대상아님", 65, 414);
    for (let i = 0; i < count; i++, index++) {
      const y = 428 - i * 14.4;
      write(String(index + 1), 70, y); write(sampleEdiDepartment(index + 20), 111, y);
      write("00000000000", 164, y); write(sampleEdiName(index), 218, y);
      write("000000-0000000", 276, y); write("합성", 356, y);
      write(index < 22 ? "수검완료" : index < 38 ? "미수검" : "대상아님", 394, y);
      write("미수검", 435, y); write("대상아님", 496, y);
    }
  }
  return pdf.save();
}
