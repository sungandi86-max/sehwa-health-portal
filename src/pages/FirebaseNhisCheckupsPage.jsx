import { useCallback, useEffect, useState } from "react";
import { Clipboard, Search } from "lucide-react";
import { Navigate } from "react-router-dom";
import FirebaseStaffSubmissionAccessGate from "../components/FirebaseStaffSubmissionAccessGate.jsx";
import { PortalBackToHome, PortalPageHeader, PortalPageLayout } from "../components/PortalSubpageLayout.jsx";
import { filterNhisRoster, nextDeferralState, nhisCalendarYear, nhisPreviewEnabled, requestNhis, summarizeNhisRoster } from "../lib/nhisCheckups.js";

const ediLabels = { unknown: "공식 확인 없음", not_examined: "미수검", examined: "수검", not_eligible: "비대상" };
const eligibilityLabels = { eligible: "대상자", not_eligible: "비대상자", unsure: "잘 모르겠음" };
const planLabels = { nhis: "공단 일반건강검진", combined: "개인 종합건강검진과 공단검진 병행",
  already_examined: "올해 검진 완료", undecided: "미정" };
const yearEndLabels = { already_examined: "이미 검진 완료", planned: "연내 검진 예정",
  defer_requested: "유예 신청 희망", contact_requested: "담당자 개별 확인 희망" };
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

function Choices({ label, name, options, value, change }) {
  return <fieldset className="min-w-0 space-y-1">
    <legend className="text-sm font-semibold">{label}</legend>
    {Object.entries(options).map(([key, text]) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm">
      <input type="radio" name={name} value={key} checked={value === key} onChange={() => change(key)} required />{text}
    </label>)}
  </fieldset>;
}

function periodReason(period, today, fallback) {
  if (!period) return "조사 기간이 아직 설정되지 않았습니다.";
  if (today < period.start) return "아직 응답 기간이 시작되지 않았습니다.";
  if (today > period.end) return "응답 기간이 종료되었습니다.";
  return fallback;
}

function Status({ item }) {
  const labels = {
    "검진 계획": item?.survey?.eligibility === "not_eligible" ? "비대상" : planLabels[item?.survey?.plan] || "미응답",
    "확인서 제출·확인 상태": evidenceLabels[item?.evidenceState || "unlinked"],
    "공단 수검 여부": ediLabels[item?.ediState || "unknown"],
    "검진 예정일·유예 신청": yearEndLabels[item?.yearEnd?.choice] || "미응답",
    "유예 신청 처리 결과": item?.deferral?.processedDate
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
  const [eligibility, setEligibility] = useState(item?.survey?.eligibility || "");
  const [choice, setChoice] = useState(item?.yearEnd?.choice || "");
  const dates = { type: "date", min: today, max: `${year}-12-31` };
  const submit = (event, action, values) => {
    event.preventDefault();
    save(action, values(new FormData(event.currentTarget)), { expectedRevision: item?.revision || 0 });
  };
  const survey = <section className={panel}>
      <h2 className="font-semibold">연초 공단검진 계획</h2>
      <p className="text-xs text-[#43556D]">{window?.survey ? `${window.survey.start} ~ ${window.survey.end}` : "조사 기간 미설정"}</p>
      {capabilities.survey ? <form className="space-y-3" onSubmit={(event) => submit(event, "survey", (f) => ({
        eligibility, plan: eligibility === "not_eligible" ? "undecided" : plan, month: f.get("month") ? Number(f.get("month")) : null,
        plannedDate: f.get("date") || null,
      }))}>
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          <Choices label="올해 공단검진 대상 여부" name="eligibility" options={eligibilityLabels} value={eligibility} change={setEligibility} />
          {eligibility === "unsure" && <p className="text-sm">대상 여부는 담당자에게 확인해 주세요.</p>}
          {eligibility && eligibility !== "not_eligible" && <>
            <Choices label="검진 계획" name="plan" options={planLabels} value={plan} change={setPlan} />
            <Select label="검진 예정 월 (선택)" name="month" placeholder="미정" options={Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, `${i + 1}월`]))} defaultValue={item?.survey?.month ?? ""} />
            {["nhis", "combined"].includes(plan) && <Input label="검진 예정일 (선택)" name="date" {...dates} defaultValue={item?.survey?.plannedDate || ""} />}
          </>}
          <button className={primary}>계획 저장</button>
        </fieldset>
      </form> : <p className="text-sm text-[#43556D]">{periodReason(window?.survey, today)}</p>}
    </section>;
  const yearEnd = <section className={panel}>
      <h2 className="font-semibold">연말 검진 및 유예 희망 응답</h2>
      <p className="text-xs text-[#43556D]">{window?.yearEnd ? `${window.yearEnd.start} ~ ${window.yearEnd.end}` : "조사 기간 미설정"}</p>
      {capabilities.yearEnd ? <form onSubmit={(event) => submit(event, "yearEnd", (f) => ({
        choice, plannedDate: f.get("plannedDate") || null,
      }))}>
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          <Choices label="연말 응답" name="choice" options={yearEndLabels} value={choice} change={setChoice} />
          {choice === "planned" && <Input label="검진 예정일" name="plannedDate" {...dates} defaultValue={item?.yearEnd?.plannedDate || ""} required />}
          <button className={primary}>연말 응답 저장</button>
        </fieldset>
      </form> : <p className="text-sm text-[#43556D]">{periodReason(window?.yearEnd, today, item?.deferral ? "유예 신청 처리가 시작되어 응답을 변경할 수 없습니다." : "공단 미수검으로 확인된 교직원만 응답할 수 있습니다.")}</p>}
      <p className="text-xs text-[#43556D]">유예 희망 응답은 공단 신청이 아닙니다. 실제 처리 결과는 이 화면에서 확인합니다.</p>
    </section>;
  return <>
    <section className={panel}><h2 className="font-semibold">나의 공단검진 현황</h2>
      <p className="text-sm font-semibold">대상 여부: {item?.ediState === "not_eligible" ? "비대상자 (공단 확인)" : ["examined", "not_examined"].includes(item?.ediState) ? "대상자 (공단 확인)" : eligibilityLabels[item?.survey?.eligibility] || "미확인"} · {capabilities.survey ? "연초 검진 계획 응답 가능" : capabilities.yearEnd ? "연말 조사 응답 가능" : "현재 응답할 조사 없음"}</p>
      <Status item={item} />
      <p className="text-xs text-[#43556D]">예정: {plannedTime(item)} · 공단 확인 기준일: {item?.edi?.asOf || "없음"}</p>
    </section>
    {capabilities.yearEnd ? <>{yearEnd}{survey}</> : <>{survey}{yearEnd}</>}
  </>;
}

function plannedTime(item) {
  return item?.yearEnd?.plannedDate || item?.survey?.plannedDate || (item?.survey?.month ? `${item.survey.month}월` : "미등록");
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
  const [people, setPeople] = useState(null);
  const [search, setSearch] = useState("");
  async function select(person) {
    setChecking(true); setNotice(""); setTarget(null);
    try {
      const { staffId, targetUid } = person;
      const { grant } = await request({ calendarYear: year, scope: "grant", staffId, targetUid });
      setTarget({ ...person, ...grant });
    } catch (error) { setNotice(error.message); }
    finally { setChecking(false); }
  }
  return <details className={panel}><summary className="min-h-10 cursor-pointer font-semibold">행정실 권한 관리</summary>
    <button type="button" className={button} disabled={busy || checking} onClick={async () => {
      setChecking(true); setNotice("");
      try { setPeople(await request({ calendarYear: year, scope: "grantCandidates" })); }
      catch (error) { setNotice(error.message); }
      finally { setChecking(false); }
    }}>담당자 명단 불러오기</button>
    {people && <>
      <h3 className="text-sm font-semibold">현재 지정 담당자</h3>
      {people.assigned.length === 0 && <p className="text-sm">지정된 담당자가 없습니다.</p>}
      {people.assigned.map((person) => <button key={person.targetUid} type="button" className={button} disabled={checking || busy}
        onClick={() => select(person)}>{person.name} · 권한 관리</button>)}
      <Input label="이름·부서·직위 검색" value={search} onChange={(event) => setSearch(event.target.value)} />
      {search.trim() && <ul className="space-y-2">{filterNhisRoster(people.items, "all", search).map((person) => <li key={person.staffId}>
        <button type="button" className={button} disabled={!person.canGrant || checking || busy} onClick={() => select(person)}>
          {[person.name, person.department, person.position, person.reason].filter(Boolean).join(" · ")}
        </button>
      </li>)}</ul>}
    </>}
    {notice && <p role="alert">{notice}</p>}
    {target && <form onSubmit={(event) => {
      event.preventDefault();
      save(target.active ? "revoke" : "grant", { confirmed: true },
        { targetUid: target.targetUid, staffId: target.staffId, expectedRevision: target.revision });
    }} className="space-y-2">
      <p className="text-sm">{target.name}: 공단검진 현황 및 유예 업무 전용 권한입니다.</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" required /> 공단검진 전용 권한 {target.active ? "회수" : "부여"} 확인</label>
      <button className={primary} disabled={busy || (!target.active && !target.canGrant)}>{target.active ? "권한 회수" : "권한 부여"}</button>
    </form>}
  </details>;
}

function RowDetail({ item, year, today, capabilities, request, busy, save, queueEdi, tab }) {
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
        const [evidence, rounds] = await Promise.all([capabilities.health ? request({ ...query, scope: "evidence" }) : {}, request({ ...query, scope: "rounds" })]);
        setDetail({ ...evidence, rounds: rounds.items });
      } catch (cause) { setError(cause.message); }
      finally { setLoading(false); }
    }}>{capabilities.health ? "증빙 상태 및 EDI 이력 확인" : "EDI 이력 확인"}</button>
    {error && <p role="alert">{error}</p>}
    {detail?.rounds?.length > 0 && <ul className="space-y-1 text-sm">{detail.rounds.map((round) =>
      <li key={round.asOf}>{round.asOf} · {ediLabels[round.state]}{round.latestCorrection && ` → ${ediLabels[round.latestCorrection.state]} (정정)`}</li>)}</ul>}
    {tab === "edi" && <form onSubmit={(event) => {
      event.preventDefault(); const f = new FormData(event.currentTarget);
      queueEdi({ ...target, name: item.name, previous: item.edi, action: correction ? "ediCorrect" : "edi",
        values: { asOf: correction ? item.edi.asOf : f.get("asOf"), state: f.get("state") } });
    }}><fieldset disabled={busy} className="grid items-end gap-2 sm:grid-cols-2">
      {item.edi && <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" checked={correction} onChange={(event) => setCorrection(event.target.checked)} /> 현재 기준일 기록 정정
      </label>}
      <Input label="EDI 조회 기준일" name="asOf" type="date" defaultValue={item.edi?.asOf || today}
        key={String(correction)} min={`${year}-01-01`} max={today} readOnly={correction} required />
      <Select label="공식 확인 결과" name="state" options={{ not_examined: "미수검", examined: "수검", not_eligible: "비대상" }} required />
      <button className={primary}>{correction ? "정정 검토에 추가" : "변경 검토에 추가"}</button>
    </fieldset></form>}
    {capabilities.health && <form onSubmit={(event) => {
      event.preventDefault(); const f = new FormData(event.currentTarget);
      save("evidence", { submissionId: f.get("submissionId").trim() }, target);
    }}><fieldset disabled={busy} className="grid items-end gap-2 sm:grid-cols-2">
      <Input label="기존 확인서 접수 ID" name="submissionId" required maxLength={128} />
      <button className={button}>기존 승인 증빙 연결</button>
    </fieldset></form>}
    {capabilities.clerk && item.deferral?.state === "processing" && <button type="button" className={button} disabled={busy}
      onClick={() => save("deferral", { state: "closed_unprocessed" }, target)}>유예 미처리 종결</button>}
    {item.deferral?.handledAt && <p className="text-sm">처리 담당: {item.deferral.handledByStaffId} · 처리 시각: {new Date(item.deferral.handledAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}</p>}
  </div>;
}

function Management({ data, year, request, busy, save, saveBatch, notify, tab, setTab }) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState([]);
  const [opened, setOpened] = useState("");
  const [items, setItems] = useState([]);
  const [limit, setLimit] = useState(20);
  const [queued, setQueued] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async (signal) => {
    setLoading(true); setError("");
    try {
      const rows = [];
      const seen = new Set();
      let after;
      do {
        const page = await request({ calendarYear: year, scope: "management", ...(after ? { after } : {}) }, undefined, signal);
        if (signal.aborted) return;
        for (const row of page.items) {
          if (seen.has(row.staffId)) throw new Error("명단이 변경되었습니다. 새로고침해 주세요.");
          seen.add(row.staffId);
          rows.push(row);
        }
        if (page.next && (!page.items.length || (after && page.next <= after))) throw new Error("다음 명단을 조회하지 못했습니다.");
        after = page.next;
      } while (after);
      setItems(rows);
    } catch (cause) { if (!signal?.aborted) setError(cause.message); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [year, request]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const scope = tab === "deferral" ? items.filter((row) => row.yearEnd?.choice === "defer_requested") : items;
  const visible = filterNhisRoster(scope, filter, search);
  const shown = visible.slice(0, limit);
  const chosen = visible.filter((row) => selected.includes(row.staffId) && nextDeferralState(row));
  const cap = data.capabilities;
  const summary = !loading && !error ? summarizeNhisRoster(items) : null;
  function switchTab(value) {
    setTab(value); setOpened(""); setSelected([]); setFilter("all"); setLimit(20);
  }
  return <>
    {cap.health && <div className="grid gap-3 lg:grid-cols-2">
      <PeriodForm window={data.window} busy={busy} save={save} />
      <GrantForm year={year} request={request} busy={busy} save={save} />
    </div>}
    {summary && <section className={panel}>
      <h2 className="font-semibold">전체 교직원 현황</h2>
      <p className="text-sm">공단 확인: 대상자 {summary.eligible}명 · 수검 완료 {summary.examined}명 · 미수검 {summary.notExamined}명 · 대상·수검 여부 미확인 {summary.unknown}명</p>
      <p className="text-sm">본인 응답: 검진 예정 {summary.planned}명 · 미응답 {summary.unanswered}명 · 유예 신청 희망 {summary.deferred}명</p>
      <p className="text-xs">최근 EDI 기준일: {summary.asOf || "미확인"} · 공식 수검률: {summary.rate === null ? "동일 기준일의 전체 대상 확인 후 표시" : `${summary.rate}%`}</p>
    </section>}
    <section className={panel}>
      <nav aria-label="공동 관리 업무" className="flex flex-wrap gap-2">
        {Object.entries({ all: "전체 현황", edi: "EDI 현황 관리", deferral: "유예 신청 관리" }).map(([value, label]) =>
          <button key={value} type="button" aria-pressed={tab === value} className={tab === value ? primary : button} disabled={busy}
            onClick={() => switchTab(value)}>{label}</button>)}
      </nav>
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
          <input className={field} value={search} onChange={(event) => { setSearch(event.target.value); setLimit(20); }} /></span></label>
        <Select label="현황 필터" options={{ all: "전체", not_examined: "공식 미수검", unanswered: "연초 미응답", defer_requested: "유예 희망" }}
          placeholder={null} value={filter} onChange={(event) => { setFilter(event.target.value); setLimit(20); }} />
      </div>
      {summary && <p className="text-xs text-[#43556D]">전체 {items.length}명 · 검색 결과 {visible.length}명 · 현재 표시 {shown.length}명</p>}
      {tab === "deferral" && <p className="text-sm">처리 대기·진행 {scope.filter(nextDeferralState).length}명 · 처리 완료 {scope.filter((row) => row.deferral?.state === "edi_processed").length}명 · 미처리 종결 {scope.filter((row) => row.deferral?.state === "closed_unprocessed").length}명</p>}
      {tab === "edi" && queued.length > 0 && <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        saveBatch(queued);
      }}><h3 className="text-sm font-semibold">EDI 반영 전 확인 · {queued.length}명</h3>
        <ul className="space-y-1 text-sm">{queued.map((row) => <li key={row.staffId}>
          {row.name} · {row.previous?.asOf || "이전 기록 없음"} {ediLabels[row.previous?.state]} → {row.values.asOf} {ediLabels[row.values.state]}
          <button type="button" className={button} disabled={busy} onClick={() => setQueued((current) => current.filter((item) => item.staffId !== row.staffId))}>제외</button>
        </li>)}</ul>
        <label className="flex gap-2 text-sm"><input type="checkbox" key={JSON.stringify(queued)} required /> 변경 대상과 결과를 확인했습니다.</label>
        <button className={primary} disabled={busy}>EDI 변경 반영</button>
      </form>}
      {tab === "deferral" && cap.clerk && chosen.length > 0 && <form onSubmit={(event) => {
        event.preventDefault(); const f = new FormData(event.currentTarget);
        const eligible = chosen.filter((item) => nextDeferralState(item) === f.get("state"));
        if (!eligible.length) { notify("선택한 처리 상태에 해당하는 대상자가 없습니다.", true); return; }
        const state = f.get("state");
        saveBatch(eligible.map((row) => ({ ...row, expectedRevision: row.revision, action: "deferral",
          values: { state, processedDate: state === "edi_processed" ? f.get("date") : null } })), chosen.length - eligible.length);
      }}><fieldset disabled={busy} className="grid items-end gap-2 rounded-lg bg-[#F0FBF7] p-3 sm:grid-cols-2">
        <Select label={`선택 ${chosen.length}명 · 유예 일괄 처리`} name="state" placeholder={null} options={{ processing: "처리 시작", edi_processed: "실제 EDI 처리 완료" }} />
        <Input label="실제 처리일 (완료 시 필수)" name="date" type="date" min={`${year}-01-01`} max={data.today} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" required /> 선택한 대상과 처리 결과 확인</label>
        <button className={primary}>처리 결과 기록</button>
      </fieldset></form>}
      {tab === "deferral" && cap.clerk && visible.some(nextDeferralState) && <button type="button" className={button} disabled={busy}
        onClick={() => setSelected(chosen.length === visible.filter(nextDeferralState).length ? [] : visible.filter(nextDeferralState).map((item) => item.staffId))}>
        {chosen.length === visible.filter(nextDeferralState).length ? "전체 선택 해제" : "검색 결과 전체 선택"}</button>}
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">대상자를 불러오는 중입니다.</p>}
      {!loading && !visible.length && <p className="text-sm">조건에 해당하는 대상자가 없습니다.</p>}
      <div role="table" aria-label="교직원 검진 현황" className="divide-y divide-[#DDEAE7]">
        <div role="row" className="hidden grid-cols-[1fr_1fr_1fr_1.25fr_1fr_1fr_1fr_auto] gap-2 bg-[#F2F7F7] p-2 text-xs font-semibold lg:grid">
          {["성명", "부서", "대상 여부", "검진 계획", "공단 수검", "예정", "유예", "관리"].map((label) => <span key={label} role="columnheader">{label}</span>)}
        </div>
        {shown.map((item) => <div key={item.staffId} role="rowgroup" className="my-2 rounded-lg border border-[#DDEAE7] p-2 lg:my-0 lg:rounded-none lg:border-0">
        <div role="row" className="grid grid-cols-2 items-center gap-2 text-sm lg:grid-cols-[1fr_1fr_1fr_1.25fr_1fr_1fr_1fr_auto]">
          <div role="cell" className="flex min-w-0 items-center gap-2 font-semibold">
            {tab === "deferral" && cap.clerk && nextDeferralState(item) && <input type="checkbox" aria-label={`${item.name || item.staffId} 유예 처리 선택`}
              checked={selected.includes(item.staffId)} onChange={(event) => setSelected((current) => event.target.checked
                ? [...current, item.staffId] : current.filter((id) => id !== item.staffId))} />}
            <span className="min-w-0 break-words">{item.name || item.staffId}</span>
          </div>
          {Object.entries({ 부서: item.department, 대상: item.ediState === "not_eligible" ? "비대상자" : ["examined", "not_examined"].includes(item.ediState) ? "대상자" : eligibilityLabels[item.eligibilityState] || "미확인",
            계획: item.eligibilityState === "not_eligible" ? "비대상" : planLabels[item.planState] || "미응답", 수검: ediLabels[item.ediState],
            예정: plannedTime(item), 유예: deferralLabels[item.deferral?.state] || (item.yearEnd?.choice === "defer_requested" ? "신청 희망" : "") }).map(([label, value]) =>
            <span key={label} role="cell" className="min-w-0 break-words"><span className="mr-1 text-xs text-[#43556D] lg:hidden">{label}</span>{value || "없음"}</span>)}
          <div role="cell"><button type="button" className={button} aria-expanded={opened === item.staffId}
            onClick={() => setOpened(opened === item.staffId ? "" : item.staffId)}>{opened === item.staffId ? "닫기" : "상세 보기"}</button></div>
        </div>
        {opened === item.staffId && <div role="row"><div role="cell" aria-colspan={8}><RowDetail item={item} year={year} today={data.today} request={request} capabilities={cap} busy={busy} save={save} tab={tab}
          queueEdi={(entry) => setQueued((current) => [...current.filter((row) => row.staffId !== entry.staffId), entry])} /></div></div>}
      </div>)}</div>
      {shown.length < visible.length && <button type="button" className={button} onClick={() => setLimit(limit + 20)}>대상자 더 보기</button>}
    </section>
  </>;
}

export function NhisWorkspace({ initialYear = nhisCalendarYear(), initialMode = "self", request = requestNhis }) {
  const [year, setYear] = useState(initialYear);
  const [mode, setMode] = useState(initialMode);
  const [tab, setTab] = useState("all");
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
  async function saveBatch(rows, excluded = 0) {
    if (rows.some((row) => row.values.state === "edi_processed" && !row.values.processedDate)) { notify("실제 EDI 처리일을 입력해 주세요.", true); return; }
    setBusy(true); setNotice(null);
    let count = 0;
    const failed = [];
    for (const row of rows) {
      try {
        await command(row.action, row.values, { staffId: row.staffId, expectedRevision: row.expectedRevision });
        count += 1;
      } catch (error) {
        failed.push(`${row.name || row.staffId}: ${error.message}`);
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
      <Management key={`${year}-${version}`} data={data} year={year} request={request} busy={busy} save={save} saveBatch={saveBatch} notify={notify} tab={tab} setTab={setTab} />}
  </PortalPageLayout>;
}

export default function FirebaseNhisCheckupsPage() {
  if (!nhisPreviewEnabled()) return <Navigate to="/firebase-checkups" replace />;
  return <FirebaseStaffSubmissionAccessGate readOnly accessTitle="교직원 공단 건강검진">
    {() => <NhisWorkspace />}
  </FirebaseStaffSubmissionAccessGate>;
}
