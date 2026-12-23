import { useCallback, useEffect, useState } from "react";
import { Clipboard, Search } from "lucide-react";
import { Navigate } from "react-router-dom";
import FirebaseStaffSubmissionAccessGate from "../components/FirebaseStaffSubmissionAccessGate.jsx";
import { PortalBackToHome, PortalPageHeader, PortalPageLayout } from "../components/PortalSubpageLayout.jsx";
import { filterNhisRoster, nextDeferralState, nhisCalendarYear, nhisPreviewEnabled, requestNhis } from "../lib/nhisCheckups.js";

const ediLabels = { unknown: "공식 확인 없음", not_examined: "미수검", examined: "수검", not_eligible: "비대상" };
const eligibilityLabels = { eligible: "대상", not_eligible: "비대상", unsure: "모름" };
const planLabels = { nhis: "공단 일반건강검진 예정", combined: "개인 종합건강검진과 공단검진 병행",
  already_examined: "이미 수검 완료", undecided: "검진 방법 미정" };
const yearEndLabels = { already_examined: "이미 검진 완료", planned: "연내 검진 예정",
  defer_requested: "검진 유예 신청 희망", contact_requested: "담당자 개별 확인 희망" };
const deferralLabels = { processing: "처리 중", edi_processed: "EDI 처리 완료", closed_unprocessed: "미처리 종결" };
const evidenceLabels = { unlinked: "연결 없음", verified: "승인 이력 확인", invalid: "무효", recheck_required: "재확인 필요" };
const field = "min-h-11 w-full min-w-0 rounded-lg border border-[#CBDDDC] bg-white px-3 py-2 text-sm";
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[#CBDDDC] bg-white px-3 text-sm font-semibold text-[#0D4EA6] disabled:opacity-50";
const primary = "min-h-11 rounded-lg bg-[#0D4EA6] px-4 text-sm font-semibold text-white disabled:opacity-50";
const panel = "min-w-0 space-y-3 rounded-lg border border-[#DDEAE7] bg-white p-4";

function Select({ label, options, placeholder = "선택", ...props }) {
  return <label className="min-w-0 space-y-1 text-sm font-medium"><span>{label}</span><select aria-label={label} className={field} {...props}>
    {placeholder && <option value="">{placeholder}</option>}
    {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
  </select></label>;
}

function Input({ label, ...props }) {
  return <label className="min-w-0 space-y-1 text-sm font-medium"><span>{label}</span><input aria-label={label} className={field} {...props} /></label>;
}

function Status({ item }) {
  const labels = {
    "본인 조사": item?.survey ? planLabels[item.survey.plan] : "미응답",
    "증빙 확인": evidenceLabels[item?.evidenceState || "unlinked"],
    "EDI 공식 확인": ediLabels[item?.ediState || "unknown"],
    "연말 응답": yearEndLabels[item?.yearEnd?.choice] || "미응답",
    "유예 처리": item?.deferral?.processedDate
      ? `${deferralLabels[item.deferral.state]} (${item.deferral.processedDate})`
      : deferralLabels[item?.deferral?.state] || "처리 기록 없음",
  };
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{Object.entries(labels).map(([label, value]) =>
    <div key={label} className="min-w-0 border-l-2 border-[#DDEAE7] pl-2"><dt className="text-xs text-[#627083]">{label}</dt>
      <dd className="break-keep text-sm font-semibold">{value}</dd></div>)}</dl>;
}

function SelfPanel({ data, year, save, busy }) {
  const { item, capabilities, window, today } = data;
  const [plan, setPlan] = useState(item?.survey?.plan || "");
  const [choice, setChoice] = useState(item?.yearEnd?.choice || "");
  const dates = { type: "date", min: today, max: `${year}-12-31` };
  const submit = (event, action, values) => {
    event.preventDefault();
    save(action, values(new FormData(event.currentTarget)), { expectedRevision: item?.revision || 0 });
  };
  return <>
    <section className={panel}><h2 className="font-semibold">나의 공단검진 현황</h2><Status item={item} />
      <p className="text-xs text-[#43556D]">대상 응답: {eligibilityLabels[item?.survey?.eligibility] || "미확인"} · 예정일: {item?.yearEnd?.plannedDate || item?.survey?.plannedDate || "미등록"} · EDI 기준일: {item?.edi?.asOf || "없음"}</p>
    </section>
    <section className={panel}>
      <h2 className="font-semibold">연초 공단검진 계획</h2>
      <p className="text-xs text-[#43556D]">{window?.survey ? `${window.survey.start} ~ ${window.survey.end}` : "조사 기간 미설정"}</p>
      {capabilities.survey ? <form className="space-y-3" onSubmit={(event) => submit(event, "survey", (f) => ({
        eligibility: f.get("eligibility"), plan, month: f.get("month") ? Number(f.get("month")) : null,
        plannedDate: f.get("date") || null,
      }))}>
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          <Select label="올해 공단검진 대상 여부" name="eligibility" options={eligibilityLabels} defaultValue={item?.survey?.eligibility || ""} required />
          <Select label="검진 계획" options={planLabels} value={plan} onChange={(e) => setPlan(e.target.value)} required />
          <Input label="예정 월 (선택)" name="month" type="number" min={1} max={12} defaultValue={item?.survey?.month ?? ""} />
          {["nhis", "combined"].includes(plan) && <Input label="검진 예정일 (선택)" name="date" {...dates} defaultValue={item?.survey?.plannedDate || ""} />}
          <button className={primary}>계획 저장</button>
        </fieldset>
      </form> : <p className="text-sm text-[#43556D]">현재 연초 조사 응답 기간이 아닙니다.</p>}
    </section>
    <section className={panel}>
      <h2 className="font-semibold">연말 검진 및 유예 희망 응답</h2>
      <p className="text-xs text-[#43556D]">{window?.yearEnd ? `${window.yearEnd.start} ~ ${window.yearEnd.end}` : "조사 기간 미설정"}</p>
      {capabilities.yearEnd ? <form onSubmit={(event) => submit(event, "yearEnd", (f) => ({
        choice, plannedDate: f.get("plannedDate") || null,
      }))}>
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          <Select label="연말 응답" options={yearEndLabels} value={choice} onChange={(e) => setChoice(e.target.value)} required />
          {choice === "planned" && <Input label="검진 예정일" name="plannedDate" {...dates} defaultValue={item?.yearEnd?.plannedDate || ""} required />}
          <button className={primary}>연말 응답 저장</button>
        </fieldset>
      </form> : <p className="text-sm text-[#43556D]">현재 응답할 수 있는 연말 조사가 없습니다.</p>}
      <p className="text-xs text-[#43556D]">유예 희망 응답은 공단 신청이 아닙니다. 실제 처리 결과는 이 화면에서 확인합니다.</p>
    </section>
  </>;
}

function PeriodForm({ window, busy, save }) {
  return <details className={panel}><summary className="min-h-10 cursor-pointer font-semibold">조사 기간 설정</summary>
    <form onSubmit={(event) => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      save("settings", { survey: { start: f.get("ss"), end: f.get("se") },
        yearEnd: { start: f.get("ys"), end: f.get("ye") } }, { expectedRevision: window?.revision || 0 });
    }}><fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
      <Input label="연초 조사 시작" name="ss" type="date" defaultValue={window?.survey?.start} required />
      <Input label="연초 조사 마감" name="se" type="date" defaultValue={window?.survey?.end} required />
      <Input label="연말 조사 시작" name="ys" type="date" defaultValue={window?.yearEnd?.start} required />
      <Input label="연말 조사 마감" name="ye" type="date" defaultValue={window?.yearEnd?.end} required />
      <button className={primary}>조사 기간 저장</button>
    </fieldset></form>
  </details>;
}

function GrantForm({ year, request, busy, save }) {
  const [target, setTarget] = useState(null);
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  return <details className={panel}><summary className="min-h-10 cursor-pointer font-semibold">행정실 권한 관리</summary>
    <form onChange={() => { setTarget(null); setNotice(""); }} onSubmit={async (event) => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      const ids = { targetUid: f.get("uid").trim(), staffId: f.get("staff").trim() };
      setChecking(true); setNotice(""); setTarget(null);
      try { const { grant } = await request({ calendarYear: year, scope: "grant", ...ids }); setTarget({ ...ids, ...grant }); }
      catch (error) { setNotice(error.message); }
      finally { setChecking(false); }
    }}><fieldset disabled={busy || checking} className="grid gap-2 sm:grid-cols-2">
      <Input name="uid" label="담당자 Firebase UID" required maxLength={128} />
      <Input name="staff" label="담당자 교직원 ID" required maxLength={128} />
      <button className={button}>연결 확인</button>
    </fieldset></form>
    {notice && <p role="alert">{notice}</p>}
    {target && <form onSubmit={(event) => {
      event.preventDefault();
      save(target.active ? "revoke" : "grant", { confirmed: true },
        { targetUid: target.targetUid, staffId: target.staffId, expectedRevision: target.revision });
    }} className="space-y-2">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" required /> 공단검진 전용 권한 {target.active ? "회수" : "부여"} 확인</label>
      <button className={primary} disabled={busy || (!target.active && !target.canGrant)}>{target.active ? "권한 회수" : "권한 부여"}</button>
    </form>}
  </details>;
}

function RowDetail({ item, year, today, capabilities, request, busy, save }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [correction, setCorrection] = useState(false);
  const target = { staffId: item.staffId, expectedRevision: item.revision };
  return <div className="space-y-3 border-t border-[#DDEAE7] pt-3">
    <Status item={{ ...item, evidenceState: detail?.evidenceState || item.evidenceState }} />
    <button type="button" className={button} disabled={loading || busy} onClick={async () => {
      setLoading(true); setError(""); setDetail(null);
      try {
        const query = { calendarYear: year, staffId: item.staffId };
        const [evidence, rounds] = await Promise.all([request({ ...query, scope: "evidence" }), request({ ...query, scope: "rounds" })]);
        setDetail({ ...evidence, rounds: rounds.items });
      } catch (cause) { setError(cause.message); }
      finally { setLoading(false); }
    }}>증빙 상태 및 EDI 이력 확인</button>
    {error && <p role="alert">{error}</p>}
    {detail?.rounds?.length > 0 && <ul className="space-y-1 text-sm">{detail.rounds.map((round) =>
      <li key={round.asOf}>{round.asOf} · {ediLabels[round.state]}{round.latestCorrection && ` → ${ediLabels[round.latestCorrection.state]} (정정)`}</li>)}</ul>}
    <form onSubmit={(event) => {
      event.preventDefault(); const f = new FormData(event.currentTarget);
      save(correction ? "ediCorrect" : "edi", { asOf: correction ? item.edi.asOf : f.get("asOf"), state: f.get("state") }, target);
    }}><fieldset disabled={busy} className="grid items-end gap-2 sm:grid-cols-2">
      {item.edi && <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" checked={correction} onChange={(event) => setCorrection(event.target.checked)} /> 현재 기준일 기록 정정
      </label>}
      <Input label="EDI 조회 기준일" name="asOf" type="date" defaultValue={item.edi?.asOf || today}
        key={String(correction)} min={`${year}-01-01`} max={today} readOnly={correction} required />
      <Select label="공식 확인 결과" name="state" options={{ not_examined: "미수검", examined: "수검", not_eligible: "비대상" }} required />
      <button className={primary}>{correction ? "EDI 정정 저장" : "EDI 확인 저장"}</button>
    </fieldset></form>
    {capabilities.health && <form onSubmit={(event) => {
      event.preventDefault(); const f = new FormData(event.currentTarget);
      save("evidence", { submissionId: f.get("submissionId").trim() }, target);
    }}><fieldset disabled={busy} className="grid items-end gap-2 sm:grid-cols-2">
      <Input label="기존 확인서 접수 ID" name="submissionId" required maxLength={128} />
      <button className={button}>기존 승인 증빙 연결</button>
    </fieldset></form>}
    {capabilities.clerk && item.deferral?.state === "processing" && <button type="button" className={button} disabled={busy}
      onClick={() => save("deferral", { state: "closed_unprocessed" }, target)}>유예 미처리 종결</button>}
  </div>;
}

function Management({ data, year, request, busy, save, saveBatch, notify }) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState([]);
  const [opened, setOpened] = useState("");
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async (after, signal) => {
    setLoading(true); setError("");
    try {
      const page = await request({ calendarYear: year, scope: "management", ...(after ? { after } : {}) }, undefined, signal);
      if (signal?.aborted) return;
      setItems((current) => after ? [...current, ...page.items] : page.items);
      setCursor(page.next);
    } catch (cause) { if (!signal?.aborted) setError(cause.message); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [year, request]);
  useEffect(() => {
    const controller = new AbortController();
    void load(null, controller.signal);
    return () => controller.abort();
  }, [load]);
  const visible = filterNhisRoster(items, filter, search);
  const chosen = visible.filter((row) => selected.includes(row.staffId) && nextDeferralState(row));
  const cap = data.capabilities;
  return <>
    {cap.health && <div className="grid gap-3 lg:grid-cols-2">
      <PeriodForm window={data.window} busy={busy} save={save} />
      <GrantForm year={year} request={request} busy={busy} save={save} />
    </div>}
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">교직원 수검 현황</h2>
        <button type="button" className={button} onClick={async () => {
          try {
            await navigator.clipboard.writeText(`${year}년 공단 건강검진 안내\n온라인 보건실의 공단 건강검진 메뉴에서 본인 응답과 EDI 확인 상태를 확인해 주세요. 유예 희망 응답은 공단 신청이 아닙니다.`);
            notify("개인정보가 없는 공통 안내문을 복사했습니다.");
          } catch { notify("안내문을 복사하지 못했습니다.", true); }
        }}><Clipboard size={16} aria-hidden /> 안내문 복사</button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm font-medium"><span>교직원 검색</span><span className="flex items-center gap-2"><Search size={16} aria-hidden />
          <input className={field} value={search} onChange={(event) => setSearch(event.target.value)} /></span></label>
        <Select label="현황 필터" options={{ all: "전체", not_examined: "공식 미수검", unanswered: "연초 미응답", defer_requested: "유예 희망" }}
          placeholder={null} value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      <p className="text-xs text-[#43556D]">불러온 {items.length}명 중 {visible.length}명 표시{cursor && " · 다음 페이지에 추가 대상자가 있습니다."}</p>
      {cap.clerk && chosen.length > 0 && <form onSubmit={(event) => {
        event.preventDefault(); const f = new FormData(event.currentTarget);
        const eligible = chosen.filter((item) => nextDeferralState(item) === f.get("state"));
        if (!eligible.length) { notify("선택한 처리 상태에 해당하는 대상자가 없습니다.", true); return; }
        saveBatch(eligible, f.get("state"), f.get("date"), chosen.length - eligible.length);
      }}><fieldset disabled={busy} className="grid items-end gap-2 rounded-lg bg-[#F0FBF7] p-3 sm:grid-cols-2">
        <Select label={`선택 ${chosen.length}명 · 유예 일괄 처리`} name="state" placeholder={null} options={{ processing: "처리 시작", edi_processed: "실제 EDI 처리 완료" }} />
        <Input label="실제 처리일 (완료 시 필수)" name="date" type="date" min={`${year}-01-01`} max={data.today} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" required /> 선택한 대상과 처리 결과 확인</label>
        <button className={primary}>처리 결과 기록</button>
      </fieldset></form>}
      {cap.clerk && visible.some(nextDeferralState) && <button type="button" className={button} disabled={busy}
        onClick={() => setSelected(visible.filter(nextDeferralState).map((item) => item.staffId))}>현재 표시된 유예 대상 선택</button>}
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">대상자를 불러오는 중입니다.</p>}
      {!loading && !visible.length && <p className="text-sm">조건에 해당하는 대상자가 없습니다.</p>}
      <ul className="divide-y divide-[#DDEAE7]">{visible.map((item) => <li key={item.staffId} className="space-y-2 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {cap.clerk && nextDeferralState(item) && <input type="checkbox" aria-label={`${item.name || item.staffId} 유예 처리 선택`}
              checked={selected.includes(item.staffId)} onChange={(event) => setSelected((current) => event.target.checked
                ? [...current, item.staffId] : current.filter((id) => id !== item.staffId))} />}
            <span className="min-w-0 break-words text-sm font-semibold">{item.name || item.staffId}
              <span className="ml-2 text-xs font-normal text-[#43556D]">{item.department || ""}</span></span>
          </div>
          <button type="button" className={button} aria-expanded={opened === item.staffId}
            onClick={() => setOpened(opened === item.staffId ? "" : item.staffId)}>{opened === item.staffId ? "닫기" : "상세"}</button>
        </div>
        <p className="break-keep text-xs text-[#43556D]">대상 응답: {eligibilityLabels[item.eligibilityState] || "미확인"} · 계획: {planLabels[item.planState] || "미응답"} · EDI: {ediLabels[item.ediState]}{item.edi && ` (${item.edi.asOf})`}{item.yearEnd?.choice && ` · ${yearEndLabels[item.yearEnd.choice]}`}</p>
        {opened === item.staffId && <RowDetail item={item} year={year} today={data.today} request={request} capabilities={cap} busy={busy} save={save} />}
      </li>)}</ul>
      {cursor && <button type="button" className={button} disabled={loading || busy} onClick={() => load(cursor)}>대상자 더 보기</button>}
    </section>
  </>;
}

export function NhisWorkspace({ initialYear = nhisCalendarYear(), request = requestNhis }) {
  const [year, setYear] = useState(initialYear);
  const [mode, setMode] = useState("self");
  const [data, setData] = useState(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const notify = (message, error = false) => setNotice({ message, error });
  useEffect(() => {
    const controller = new AbortController();
    request({ calendarYear: year }, undefined, controller.signal).then((result) => {
      if (!controller.signal.aborted) {
        setData(result);
        if (!result.capabilities.management) setMode("self");
      }
    }).catch((error) => { if (!controller.signal.aborted) notify(error.message, true); });
    return () => controller.abort();
  }, [request, year, version]);
  const command = (action, values, target) => request({}, { calendarYear: year, action, values, ...target, requestId: crypto.randomUUID() });
  const reload = () => { setData(null); setVersion((current) => current + 1); };
  async function save(action, values, target) {
    setBusy(true); setNotice(null);
    try { await command(action, values, target); notify("저장했습니다."); reload(); }
    catch (error) { notify(error.message, true); if (error.status === 409 || error.status === 403) reload(); }
    finally { setBusy(false); }
  }
  async function saveBatch(rows, state, date, excluded) {
    if (state === "edi_processed" && !date) { notify("실제 EDI 처리일을 입력해 주세요.", true); return; }
    setBusy(true); setNotice(null);
    let count = 0;
    const failed = [];
    for (const row of rows) {
      try {
        await command("deferral", { state, processedDate: state === "edi_processed" ? date : null },
          { staffId: row.staffId, expectedRevision: row.revision });
        count += 1;
      } catch (error) {
        failed.push(`${row.staffId}: ${error.message}`);
        if (error.status === 401 || error.status === 403) break;
      }
    }
    const notRun = rows.length - count - failed.length;
    notify(`저장 ${count}건 · 실패 ${failed.length}건 · 미실행 ${notRun}건 · 선택한 처리 단계와 불일치 ${excluded}건${failed.length ? ` — ${failed.join(" / ")}` : ""}`, failed.length > 0);
    reload(); setBusy(false);
  }
  return <PortalPageLayout>
    <PortalBackToHome />
    <PortalPageHeader label="검진·검사 안내" title="교직원 공단 건강검진" />
    <div className="flex flex-wrap items-end gap-2">
      <Select label="검진 연도" options={Object.fromEntries([initialYear + 1, initialYear, initialYear - 1, initialYear - 2].map((n) => [n, `${n}년`]))}
        placeholder={null} value={year} disabled={busy} onChange={(e) => { setYear(Number(e.target.value)); setData(null); setNotice(null); }} />
      <button type="button" className={button} disabled={busy} onClick={reload}>새로고침</button>
      {data?.capabilities.management && <nav aria-label="공단검진 보기" className="flex flex-wrap gap-2">
        {Object.entries({ self: "나의 검진", management: "공동 관리" }).map(([value, label]) =>
          <button key={value} type="button" aria-pressed={mode === value} disabled={busy} className={mode === value ? primary : button}
            onClick={() => setMode(value)}>{label}</button>)}
      </nav>}
    </div>
    {notice && <p role={notice.error ? "alert" : "status"} className="break-words rounded-lg border border-[#CBDDDC] bg-white p-3 text-sm">{notice.message}</p>}
    {!data && !notice && <p role="status">공단검진 정보 조회 중</p>}
    {data && mode === "self" && <SelfPanel key={`${year}-${version}`} data={data} year={year} busy={busy} save={save} />}
    {data?.capabilities.management && mode === "management" &&
      <Management key={`${year}-${version}`} data={data} year={year} request={request} busy={busy} save={save} saveBatch={saveBatch} notify={notify} />}
  </PortalPageLayout>;
}

export default function FirebaseNhisCheckupsPage() {
  if (!nhisPreviewEnabled()) return <Navigate to="/firebase-checkups" replace />;
  return <FirebaseStaffSubmissionAccessGate readOnly accessTitle="교직원 공단 건강검진">
    {() => <NhisWorkspace />}
  </FirebaseStaffSubmissionAccessGate>;
}
