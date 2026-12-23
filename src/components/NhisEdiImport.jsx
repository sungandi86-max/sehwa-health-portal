import { useState } from "react";
import { Upload } from "lucide-react";
import { nhisEdiDocumentDateError } from "../../common/nhisEdiDateValidation.js";
import { ediNameKey, planNhisEdiImport } from "../lib/nhisEdiPdfLayout.js";

const states = { examined: "수검 완료", not_examined: "미수검", not_eligible: "비대상" };

export function NhisEdiComparison({ year, latest, today, request, button, field, revision }) {
  const [date, setDate] = useState(null);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(false);
  const asOf = date ?? latest ?? "";
  return <details className="border-t border-[#DDEAE7] py-2">
    <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">회차별 현황 비교</summary>
    <form className="flex flex-wrap items-end gap-2" onSubmit={async (event) => {
      event.preventDefault(); setPending(true); setResult(null);
      try { setResult({ revision, ...(await request({ scope: "ediComparison", calendarYear: year, asOf })) }); }
      catch (error) { setResult({ revision, error: error.message }); }
      finally { setPending(false); }
    }}>
      <label className="text-sm">비교 기준일<input aria-label="비교 기준일" className={field} type="date" required
        min={`${year}-01-01`} max={today} value={asOf} onChange={(event) => { setDate(event.target.value); setResult(null); }} /></label>
      <button className={button} disabled={pending}>직전 기록과 비교</button>
    </form>
    {result?.revision === revision && (result.error ? <p role="alert">{result.error}</p> : <p role="status" className="mt-2 text-sm">
      신규 수검 완료 {result.counts.newlyExamined}명 · 미수검 유지 {result.counts.stillNotExamined}명 · 비대상 변경 {result.counts.newlyNotEligible}명 · 이번 회차 미확인 {result.counts.notConfirmed}명
    </p>)}
  </details>;
}

export default function NhisEdiImport({ items, year, today, request, busy, setBusy, refresh, button, field, primary }) {
  const [document, setDocument] = useState(null);
  const [asOf, setAsOf] = useState("");
  const [choices, setChoices] = useState({});
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const rows = document ? planNhisEdiImport(document.entries, items, choices, asOf, document.received) : [];
  const ready = rows.filter((row) => row.ready);
  const validDate = asOf.startsWith(`${year}-`) && asOf <= today && asOf <= document?.printed;
  const counts = {
    changed: ready.filter((row) => row.person.ediState !== row.state).length,
    same: rows.filter((row) => !row.reason && row.person.ediState === row.state).length,
    review: rows.filter((row) => row.reason).length,
  };
  const exact = rows.filter((row) => row.department && !choices[row.number] && row.candidates.length === 1
    && rows.filter((other) => ediNameKey(other.name) === ediNameKey(row.name)).length === 1
    && ediNameKey(row.department) === ediNameKey(row.candidates[0].department));
  async function readFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setDocument(null); setError(""); setChoices({}); setResult(null); setReading(true);
    try {
      const { readNhisEdiPdf } = await import("../lib/nhisEdiPdf.js");
      const data = await readNhisEdiPdf(file);
      const dateError = nhisEdiDocumentDateError(data, year, today);
      if (dateError) throw new Error(dateError);
      setAsOf(data.received); setDocument(data);
    } catch (cause) { setError(cause.message || "EDI PDF를 읽지 못했습니다."); }
    finally { setReading(false); }
  }
  async function apply(event) {
    event.preventDefault();
    if (busy || !validDate || !ready.length) return;
    setBusy(true); setResult(null);
    let saved = 0, skipped = 0;
    const failed = [];
    try {
      for (const row of ready) {
        try {
          const response = await request({}, { action: "ediImport", calendarYear: year, staffId: row.person.staffId,
            expectedRevision: row.person.revision, requestId: crypto.randomUUID(),
            values: { asOf, state: row.state, received: document.received, printed: document.printed,
              confirmedCorrection: row.person.edi?.asOf === asOf } });
          if (response.duplicate) skipped++; else saved++;
        } catch (cause) {
          failed.push({ number: row.number, message: cause.message });
          if ([401, 403].includes(cause.status)) break;
        }
      }
      setResult({ saved, skipped, failed, notAttempted: ready.length - saved - skipped - failed.length });
      await refresh();
    } finally { setBusy(false); }
  }
  return <section className="space-y-3 border-t border-[#DDEAE7] py-3" aria-label="EDI PDF 반영">
    <label className={`${button} relative ${busy || reading ? "opacity-50" : "cursor-pointer"} focus-within:ring-2 focus-within:ring-[#0D4EA6]`}>
      <Upload size={16} aria-hidden /> EDI PDF 불러오기
      <input aria-label="EDI PDF 불러오기" type="file" accept=".pdf,application/pdf" className="absolute inset-0 w-full cursor-pointer opacity-0"
        onChange={readFile} disabled={busy || reading} />
    </label>
    {reading && <p role="status">PDF 명단을 확인하는 중입니다.</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {result && <div role="status" className="space-y-1 text-sm">
      <p>반영 {result.saved}건 · 중복 건너뜀 {result.skipped}건 · 실패 {result.failed.length}건 · 미실행 {result.notAttempted}건</p>
      {result.failed.length > 0 && <ul>{result.failed.map((row) => <li key={row.number}>PDF {row.number}번: {row.message}</li>)}</ul>}
    </div>}
    {document && <form onSubmit={apply} className="space-y-3">
      <h3 className="font-semibold">PDF 반영 전 확인</h3>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label>자료 기준일<input type="date" aria-label="자료 기준일" required className={field} value={asOf}
          min={`${year}-01-01`} max={document.printed < today ? document.printed : today} disabled={busy}
          onChange={(event) => setAsOf(event.target.value)} /></label>
        <p>받은 일자 {document.received} · 출력 일자 {document.printed}</p>
      </div>
      <p className="text-sm">추출 {rows.length}명 · {Object.entries(states).map(([state, label]) => `${label} ${rows.filter((row) => row.state === state).length}명`).join(" · ")}</p>
      <p className="text-sm">상태 변경 {counts.changed}건 · 기존과 같은 상태 {counts.same}건 · 확인 필요 {counts.review}건 · 이번 반영 {ready.length}건</p>
      {exact.length > 0 && <button type="button" className={button} disabled={busy} onClick={() => {
        setChoices((current) => ({ ...current, ...Object.fromEntries(exact.map((row) => [row.number, row.candidates[0].staffId])) }));
      }}>이름·부서 일치 후보 {exact.length}명 선택</button>}
      <ol className="max-h-[28rem] divide-y divide-[#DDEAE7] overflow-y-auto rounded-lg border border-[#DDEAE7]">
        {rows.map((row) => <li key={row.number} className="grid min-w-0 gap-1 p-3 text-sm md:grid-cols-[1fr_1.3fr_1fr] md:items-center">
          <span className="break-words">{row.number}. {row.name}{row.department && ` · ${row.department}`}</span>
          {row.candidates.length > 0 && !["중복 행", "상충하는 상태"].includes(row.reason) ? <select className={field}
            aria-label={`PDF ${row.number}번 대상 확인`} value={choices[row.number] || ""} disabled={busy}
            onChange={(event) => setChoices({ ...choices, [row.number]: event.target.value })}>
            <option value="">반영 대상 선택</option>
            {row.candidates.map((person) => <option key={person.staffId} value={person.staffId}>
              {person.name} · {person.department || "부서 없음"} · {person.staffId}{row.department && ediNameKey(person.department) !== ediNameKey(row.department) ? " (부서 다름)" : ""}
            </option>)}
          </select> : <span>{row.reason}</span>}
          <span>{states[row.person?.ediState] || "미확인"} → {states[row.state]} {row.unchanged ? "· 이미 반영" : row.person && row.reason ? `· ${row.reason}` : row.ready && row.person.edi?.asOf === asOf ? "· 같은 기준일 정정" : ""}</span>
        </li>)}
      </ol>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" key={JSON.stringify([choices, asOf, items])} required disabled={busy} />
        선택한 교직원과 기준일, 변경할 상태를 확인했습니다.</label>
      <button className={primary} disabled={busy || !validDate || !ready.length}>{ready.length}건 일괄 반영</button>
    </form>}
  </section>;
}
