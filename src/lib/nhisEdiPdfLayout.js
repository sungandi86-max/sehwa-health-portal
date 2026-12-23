const states = { 수검완료: "examined", 미수검: "not_examined", 대상아님: "not_eligible" };
const compact = (value) => value.normalize("NFKC").replace(/\s+/gu, "");
export class NhisEdiFormatError extends Error {}
const error = (message) => { throw new NhisEdiFormatError(message); };
const formatError = "지원되는 EDI 건강검진 현황 양식이 아닙니다.";

function textRows(items) {
  const rows = [];
  for (const item of items.filter((item) => item.str?.trim()).sort((a, b) => b.transform[5] - a.transform[5])) {
    const [x, y] = item.transform.slice(4);
    const previous = rows.at(-1);
    if (previous && Math.abs(previous.y - y) < 1.25) previous.cells.push({ x, text: item.str });
    else rows.push({ y, cells: [{ x, text: item.str }] });
  }
  for (const row of rows) row.cells.sort((a, b) => a.x - b.x);
  return rows;
}

const slice = (row, from, to) => compact(row.cells.filter(({ x }) => x >= from && x < to).map(({ text }) => text).join(""));
const normalizedDate = (value) => {
  const parts = value.split(/[.\/-]/);
  const iso = `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
  return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso ? iso : null;
};

export async function extractNhisEdiLayout(pdf) {
  if (!pdf.numPages || pdf.numPages > 25) error("25페이지 이하의 EDI PDF를 선택해 주세요.");
  let dates;
  const entries = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    if (!content.items.some((item) => item.str?.trim())) error("텍스트를 추출할 수 없습니다. 스캔본 대신 EDI에서 출력한 PDF를 선택해 주세요.");
    const rows = textRows(content.items);
    const scale = (page.view[2] - page.view[0]) / 841.89;
    if (scale < 0.95 || scale > 1.05 || page.rotate) error(formatError);
    const cell = (row, from, to) => slice(row, from * scale + page.view[0], to * scale + page.view[0]);
    const headings = rows.find((row) => cell(row, 56, 95) === "연번" && cell(row, 96, 156) === "부서명"
      && cell(row, 214, 265) === "가입자명" && cell(row, 270, 345) === "주민등록번호");
    if (!headings || !rows.some((row) => Math.abs(row.y - headings.y) < 14 && cell(row, 385, 432) === "일반검진")
      || !rows.some((row) => Math.abs(row.y - headings.y) < 14 && cell(row, 385, 432) === "실시여부")) error(formatError);
    const datePattern = "(20\\d{2}[.\\/-]\\d{1,2}[.\\/-]\\d{1,2})";
    const stamp = rows.filter((row) => row.y > headings.y).map((row) => slice(row, -Infinity, Infinity))
      .map((row) => [row.match(new RegExp(`받은일자:?${datePattern}`))?.[1], row.match(new RegExp(`출력일자:?${datePattern}`))?.[1]])
      .find(([received, printed]) => received && printed);
    if (!stamp) error("받은 일자와 출력 일자를 확인할 수 없습니다.");
    const [received, printed] = stamp.map(normalizedDate);
    if (!received || !printed || received > printed || (dates && (dates.received !== received || dates.printed !== printed))) {
      error("PDF 페이지의 날짜가 서로 다르거나 올바르지 않습니다.");
    }
    dates = { received, printed };
    for (const row of rows.filter((row) => row.y < headings.y - 10)) {
      const serial = cell(row, 58, 94);
      if (!/^\d{1,4}$/.test(serial)) continue;
      const name = cell(row, 214, 265);
      const department = cell(row, 96, 155);
      const value = cell(row, 385, 432);
      const state = Object.hasOwn(states, value) ? states[value] : null;
      // Sequential serials prevent silently importing only part of a malformed table.
      if (Number(serial) !== entries.length + 1 || !state || !/^[\p{L}.'·-]{2,28}$/u.test(name)
        || !/^[\p{L}\d().·_-]{0,24}$/u.test(department) || /\d{3,}/.test(department)) error(formatError);
      entries.push({ number: Number(serial), name, department, state });
      if (entries.length > 300) error("한 번에 최대 300명까지 검토할 수 있습니다.");
    }
  }
  if (!entries.length) error("일반검진 현황의 명단을 찾지 못했습니다.");
  return { ...dates, entries };
}

export function ediNameKey(value) {
  return compact(String(value ?? "")).toLocaleLowerCase("ko");
}

export function planNhisEdiImport(entries, roster, choices, asOf, received = asOf) {
  const duplicates = new Map();
  for (const entry of entries) {
    const key = ediNameKey(entry.name);
    const found = duplicates.get(key) || [];
    found.push(entry);
    duplicates.set(key, found);
  }
  const rows = entries.map((entry) => {
    const peers = duplicates.get(ediNameKey(entry.name));
    const candidates = roster.filter((staff) => ediNameKey(staff.name) === ediNameKey(entry.name))
      .sort((a, b) => Number(ediNameKey(b.department) === ediNameKey(entry.department)) - Number(ediNameKey(a.department) === ediNameKey(entry.department)));
    const person = candidates.find((candidate) => candidate.staffId === choices[entry.number]);
    const conflict = peers.length > 1 && peers.some((row) => row.number !== entry.number &&
      ediNameKey(row.department) === ediNameKey(entry.department));
    const reason = conflict ? (new Set(peers.map((p) => p.state)).size > 1 ? "상충하는 상태" : "중복 행")
      : !candidates.length ? "명단에 없음"
      : !person ? (candidates.length > 1 ? "동명이인 확인 필요" : entry.department && ediNameKey(candidates[0].department) !== ediNameKey(entry.department) ? "부서 불일치" : "대상 확인 필요")
      : person.edi?.asOf > asOf || person.edi?.asOf > received ? "더 최신인 기록 있음" : "";
    return { ...entry, candidates, person, reason };
  });
  const picked = new Map();
  for (const row of rows) if (row.person && !row.reason) picked.set(row.person.staffId, (picked.get(row.person.staffId) || 0) + 1);
  return rows.map((row) => {
    const reason = row.reason || (picked.get(row.person?.staffId) > 1 ? "같은 교직원이 여러 행에 선택됨" : "");
    const unchanged = !reason && row.person.edi?.asOf === asOf && row.person.edi.state === row.state;
    return { ...row, reason, unchanged, ready: !reason && !unchanged };
  });
}
