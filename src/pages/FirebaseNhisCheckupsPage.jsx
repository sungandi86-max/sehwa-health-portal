import { useCallback, useEffect, useRef, useState } from "react";
import { Clipboard, Download, Search } from "lucide-react";
import { Navigate, useSearchParams } from "react-router-dom";
import { AdminWorkspaceLayout } from "../components/AdminWorkspaceLayout.jsx";
import FirebaseStaffSubmissionAccessGate from "../components/FirebaseStaffSubmissionAccessGate.jsx";
import NhisEdiImport, { NhisEdiComparison } from "../components/NhisEdiImport.jsx";
import { hasNhisEarlySurvey } from "../../common/nhisSurveyPolicy.js";
import { PortalBackToHome, PortalPageHeader, PortalPageLayout } from "../components/PortalSubpageLayout.jsx";
import { filterNhisRoster, nextDeferralState, nhisCalendarYear, nhisEntry, nhisPreviewEnabled, requestNhis, summarizeNhisRoster } from "../lib/nhisCheckups.js";

const ediLabels = { unknown: "미확인", not_examined: "미수검", examined: "수검 완료", not_eligible: "비대상" };
const ediActorLabels = { health_teacher: "보건교사", edi_clerk: "행정실 EDI 담당자" };
const canEditEdi = (capabilities) => capabilities.health || capabilities.clerk;
const eligibilityLabels = { eligible: "대상자", not_eligible: "비대상자", unsure: "잘 모르겠음" };
const planLabels = { nhis: "공단 일반건강검진", combined: "개인 종합건강검진과 공단검진 병행",
  already_examined: "올해 검진 완료", undecided: "미정" };
const yearEndLabels = { already_examined: "이미 검진 완료", planned: "연내 검진 예정",
  defer_requested: "유예 신청 희망", contact_requested: "담당자 개별 확인 희망" };
const selfYearEndLabels = {
  already_examined: "이미 건강검진을 받았습니다.",
  planned: "올해 안에 건강검진을 받을 예정입니다.",
  defer_requested: "올해 검진이 어려워 유예 신청을 희망합니다.",
  contact_requested: "담당자와 개별 확인이 필요합니다.",
};
const deferralLabels = { processing: "처리 중", edi_processed: "EDI 처리 완료", closed_unprocessed: "미처리 종결" };
const evidenceLabels = { unlinked: "연결 없음", verified: "승인 이력 확인", invalid: "무효", recheck_required: "재확인 필요" };
const field = "min-h-11 w-full min-w-0 rounded-lg border border-[#CBDDDC] bg-white px-3 py-2 text-sm";
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[#CBDDDC] bg-white px-3 text-sm font-semibold text-[#0D4EA6] disabled:opacity-50";
const primary = "min-h-11 rounded-lg bg-[#0D4EA6] px-4 text-sm font-semibold text-white disabled:opacity-50";
const panel = "min-w-0 space-y-3 rounded-lg border border-[#DDEAE7] bg-white p-4";
const officialStats = { eligible: ["검진 대상자", "eligible"], examined: ["수검 완료", "examined"],
  notExamined: ["미수검", "not_examined"], unknown: ["대상·수검 여부 미확인", "unknown"] };
const responseStats = { planned: ["검진 예정", "planned"], unanswered: ["연초 조사 미응답", "unanswered"], deferred: ["유예 신청 희망", "defer_requested"] };
const exportRanges = { all: "전체 유예 희망자", pending: "처리 대기·진행", completed: "처리 완료", selected: "선택한 교직원" };
const statusClasses = { green: "bg-[#EAF7EF] text-[#166534]", orange: "bg-[#FFF2E3] text-[#92400E]",
  blue: "bg-[#EEF4FF] text-[#174B93]", gray: "bg-[#F2F4F7] text-[#475569]" };

function localTime(value) {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "미확인";
}

function RosterValue({ label, item, value }) {
  const tone = label === "수검" ? ({ examined: "green", not_examined: "orange", unknown: "gray" })[item.ediState]
    : label === "예정" ? (value === "미등록" ? null : "blue")
    : label === "유예" ? (item.deferral?.state === "edi_processed" ? "green" : item.yearEnd?.choice === "defer_requested" && !item.deferral ? "orange" : null)
    : ["미응답", "미확인"].includes(value) ? "gray" : null;
  return <span role="cell" className="min-w-0 break-words"><span className="mr-1 text-xs text-[#43556D] lg:hidden">{label}</span>
    <span className={tone ? `inline-block max-w-full rounded px-1.5 py-0.5 font-semibold ${statusClasses[tone]}` : undefined}>{value || "없음"}</span>
  </span>;
}

function RosterStats({ summary, active, select, earlySurvey }) {
  const group = (stats, title, cards) => <section className="space-y-2">
    <h3 className="text-sm font-semibold">{title}</h3>
    <div className={cards ? "grid grid-cols-2 gap-2 lg:grid-cols-4" : "flex flex-wrap gap-2"}>
      {Object.entries(stats).map(([key, [label, value]]) => <button key={key} type="button"
        onClick={() => select(value)} aria-pressed={active === value}
        className={`min-h-11 min-w-0 rounded-lg border text-left text-sm ${cards ? "px-3 py-2" : "px-3"} ${active === value ? "border-[#0D4EA6] bg-[#EEF4FF]" : "border-[#DDEAE7] bg-white"}`}>
        <span className={cards ? "block text-[#43556D]" : ""}>{label}</span>{" "}
        <span className={cards ? "text-xl font-semibold text-[#102047]" : "font-semibold"}>{summary[key]}명</span>
      </button>)}
    </div>
  </section>;
  return <div className="space-y-3">
    <h2 className="font-semibold">전체 교직원 현황</h2>
    {group(officialStats, "공단검진 공식 확인", true)}
    {earlySurvey && group({ unanswered: responseStats.unanswered }, "연초 검진 계획 조사", false)}
    {group({ deferred: responseStats.deferred }, "유예 희망 접수", false)}
    {!earlySurvey && <p className="text-sm text-[#43556D]">연초 조사 미실시</p>}
    <p className="text-sm text-[#43556D]">최종 EDI 기준일: {summary.asOf || "미확인"} · 갱신: {localTime(summary.updatedAt)}
      {summary.rate !== null && ` · 공식 수검률: ${summary.rate}%`}</p>
  </div>;
}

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

function Status({ item, year }) {
  const labels = {
    "검진 계획": !hasNhisEarlySurvey(year) ? "미실시" : item?.survey?.eligibility === "not_eligible" ? "비대상" : planLabels[item?.survey?.plan] || "미응답",
    "확인서 제출·확인 상태": evidenceLabels[item?.evidenceState || "unlinked"],
    "공단 수검 여부": ediLabels[item?.ediState || "unknown"],
    "유예 접수·기존 응답": item?.yearEnd?.source === "staff_recorded" ? "유예 신청 희망 (담당자 등록)" : yearEndLabels[item?.yearEnd?.choice] || "기록 없음",
    "유예 신청 처리 결과": item?.deferral?.processedDate
      ? `${deferralLabels[item.deferral.state]} (${item.deferral.processedDate})`
      : deferralLabels[item?.deferral?.state] || "처리 기록 없음",
  };
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{Object.entries(labels).map(([label, value]) =>
    <div key={label} className="min-w-0 border-l-2 border-[#DDEAE7] pl-2"><dt className="text-xs text-[#627083]">{label}</dt>
      <dd className="break-keep text-sm font-semibold">{value}</dd></div>)}</dl>;
}

function SelfStatus({ item, year }) {
  const edi = item?.ediState || "unknown";
  const official = ediLabels[edi] || ediLabels.unknown;
  const tone = { examined: "green", not_examined: "orange" }[edi] || "gray";
  const target = edi === "not_eligible" ? "비대상자 (공단 확인)" : ["examined", "not_examined"].includes(edi)
    ? "대상자 (공단 확인)" : eligibilityLabels[item?.survey?.eligibility] || "미확인";
  const response = item?.yearEnd?.source === "staff_recorded" ? "유예 신청 희망 (담당자 등록)"
    : selfYearEndLabels[item?.yearEnd?.choice];
  const metrics = {
    "대상 여부": target,
    "공단 수검 여부": <span className={`inline-block rounded px-2 py-0.5 ${statusClasses[tone]}`}>{official}</span>,
    "공단 확인 기준일": item?.edi?.asOf || "미확인",
  };
  const details = [
    response && `제출 내용: ${response}`,
    hasNhisEarlySurvey(year) && planLabels[item?.survey?.plan] && `검진 계획: ${planLabels[item.survey.plan]}`,
    plannedTime(item) !== "미등록" && `검진 예정: ${plannedTime(item)}`,
    evidenceLabels[item?.evidenceState] && item.evidenceState !== "unlinked" && `확인서: ${evidenceLabels[item.evidenceState]}`,
  ].filter(Boolean);
  return <section className={panel}>
    <h2 className="font-semibold">나의 공단검진 현황</h2>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-3">
      {Object.entries(metrics).map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="text-sm text-[#43556D]">{label}</dt>
        <dd className="mt-1 break-words text-sm font-semibold">{value}</dd>
      </div>)}
    </dl>
    {details.length > 0 && <ul className="space-y-1 border-t border-[#DDEAE7] pt-3 text-sm text-[#43556D]">
      {details.map((detail) => <li key={detail}>{detail}</li>)}
    </ul>}
  </section>;
}

function SelfPanel({ data, year, save, busy }) {
  const { item, capabilities, window, today } = data;
  const [plan, setPlan] = useState(item?.survey?.plan || "");
  const [eligibility, setEligibility] = useState(item?.survey?.eligibility || "");
  const requested = item?.yearEnd?.choice === "defer_requested";
  const deferralSection = useRef(null);
  const surveySection = useRef(null);
  useEffect(() => {
    const hash = globalThis.location?.hash;
    if (hash === "#nhis-deferral") deferralSection.current?.focus();
    if (hash === "#nhis-survey") surveySection.current?.focus();
  }, []);
  const processingStatus = deferralLabels[item?.deferral?.state];
  const dates = { type: "date", min: today, max: `${year}-12-31` };
  const submit = (event, action, values) => {
    event.preventDefault();
    save(action, values(new FormData(event.currentTarget)), { expectedRevision: item?.revision || 0 });
  };
  const survey = hasNhisEarlySurvey(year) && <section className={panel} id="nhis-survey" tabIndex={-1} ref={surveySection} aria-labelledby="nhis-survey-title">
      <h2 className="font-semibold" id="nhis-survey-title">연초 공단검진 계획</h2>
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
  const yearEnd = <section className={panel} id="nhis-deferral" tabIndex={-1} ref={deferralSection} aria-labelledby="nhis-deferral-title">
      <h2 className="font-semibold" id="nhis-deferral-title">건강검진 유예 신청</h2>
      <p className="text-xs text-[#43556D]">{window?.yearEnd ? `${window.yearEnd.start} ~ ${window.yearEnd.end}` : "접수 기간 미설정"}</p>
      {requested ? <>
        <p className="text-sm font-semibold">신청 상태: {processingStatus || "유예 희망 접수 완료"}
          {item.deferral?.processedDate && ` (${item.deferral.processedDate})`}</p>
        <p className="text-sm text-[#43556D]">{capabilities.cancelYearEnd ? "접수 기간 안에 취소할 수 있습니다."
          : item.deferral ? "행정실 처리가 시작되어 취소할 수 없습니다." : "접수 기간이 아니어서 취소할 수 없습니다."}</p>
        {capabilities.cancelYearEnd && <form className="flex justify-end" onSubmit={(event) => submit(event, "yearEnd", () => ({ choice: "cancel_deferral" }))}>
          <button type="submit" className={button} disabled={busy}>유예 희망 취소</button>
        </form>}
      </> : capabilities.yearEnd ? <>
          <p className="text-sm">부득이하게 올해 안에 건강검진을 받기 어려운 경우에만 유예 희망을 제출해 주세요.</p>
      </> : <p className="text-sm text-[#43556D]">{!item?.ediState || item.ediState === "unknown"
        ? "공단검진 대상 여부가 확인되지 않았습니다. 담당자에게 확인해 주세요."
        : periodReason(window?.yearEnd, today, "공단 미수검으로 확인된 대상자만 유예 희망을 제출할 수 있습니다.")}</p>}
      <p className="text-sm text-[#43556D]">실제 공단 유예 처리는 행정실에서 진행합니다.</p>
      {!requested && capabilities.yearEnd && <div className="flex justify-end">
        <button type="button" className={`${primary} h-11`} disabled={busy} onClick={() => {
          if (globalThis.confirm("건강검진 유예 신청을 희망하십니까? 실제 공단 유예 처리는 행정실에서 진행합니다.")) {
            save("yearEnd", { choice: "defer_requested" }, { expectedRevision: item?.revision || 0 });
          }
        }}>유예 신청하기</button>
      </div>}
    </section>;
  return <>
    <SelfStatus item={item} year={year} />
    {capabilities.yearEnd ? <>{yearEnd}{survey}</> : <>{survey}{yearEnd}</>}
  </>;
}

function plannedTime(item) {
  return item?.yearEnd?.plannedDate || item?.survey?.plannedDate || (item?.survey?.month ? `${item.survey.month}월` : "미등록");
}

function PeriodForm({ window, year, busy, save }) {
  const periods = hasNhisEarlySurvey(year) ? [["survey", "연초 조사"], ["yearEnd", "유예 희망 접수"]] : [["yearEnd", "유예 희망 접수"]];
  return <details className={panel}><summary className="min-h-10 cursor-pointer font-semibold">조사 기간 설정</summary>
    {!hasNhisEarlySurvey(year) && <p className="text-sm">{year}년 연초 조사 미실시</p>}
    {periods.map(([key, label]) => <form key={key} onSubmit={(event) => {
      event.preventDefault(); const f = new FormData(event.currentTarget);
      save("settings", { [key]: { start: f.get("start"), end: f.get("end") } }, { expectedRevision: window?.revision || 0 });
    }}><fieldset disabled={busy} className="grid items-end gap-2 sm:grid-cols-2">
      <legend className="font-semibold">{label} · {window?.[key] ? "설정됨" : "미설정"}</legend>
      <Input label={`${label} 시작`} name="start" type="date" min={`${year}-01-01`} max={`${year}-12-31`} defaultValue={window?.[key]?.start} required />
      <Input label={`${label} 마감`} name="end" type="date" min={`${year}-01-01`} max={`${year}-12-31`} defaultValue={window?.[key]?.end} required />
      <button className={primary}>{label} 기간 저장</button>
      {window?.[key] && <button type="button" className={button} onClick={() => {
        if (globalThis.confirm(`${label} 기간을 미설정으로 변경하시겠습니까? 기존 응답은 보존됩니다.`)) {
          save("settings", { [key]: null }, { expectedRevision: window.revision });
        }
      }}>{label} 기간 해제</button>}
    </fieldset></form>)}
  </details>;
}

export function NhisGrantForm({ year, request, busy, save, onDirectory, version }) {
  const [target, setTarget] = useState(null);
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const [people, setPeople] = useState(null);
  const [search, setSearch] = useState("");
  useEffect(() => { setPeople(null); setTarget(null); }, [version]);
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
      try {
        const result = await request({ calendarYear: year, scope: "grantCandidates" });
        setPeople(result); onDirectory?.(result);
      }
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

function followupLabel(record) {
  if (!record) return "";
  return record.kind === "planned" ? `검진 예정 전달 · ${record.plannedDate || "예정일 미등록"}`
    : `검진 완료 전달 · ${record.examinedDate || "검진일 미등록"}`;
}

function ManualFollowup({ item, directAllowed, today, busy, save }) {
  const record = item.manualFollowup;
  const [kind, setKind] = useState(record?.kind || "planned");
  const target = { staffId: item.staffId, expectedRevision: item.revision };
  return <section className="space-y-2">
    {record && <p className="text-sm"><strong>본인 전달 내용:</strong> {followupLabel(record)}</p>}
    {directAllowed && <form onSubmit={(event) => {
      event.preventDefault();
      const date = new FormData(event.currentTarget).get("followupDate") || null;
      if (kind === "defer_requested") save("registerDeferral", { confirmed: true, replaceExisting: false }, target);
      else save("manualFollowup", { kind, date, confirmed: true }, target);
    }}>
      <fieldset className="grid min-w-0 items-end gap-2 sm:grid-cols-2" disabled={busy}>
        <legend className="font-semibold">2026년 개별 확인 내용 등록</legend>
        <Select label="본인 전달 내용" placeholder={null} value={kind} onChange={(event) => setKind(event.target.value)}
          options={{ planned: "검진 예정", completed_reported: "검진 완료 전달",
            ...(!item.yearEnd && !item.deferral ? { defer_requested: "유예 신청 희망" } : {}) }} />
        {kind !== "defer_requested" && <Input key={kind} label={kind === "planned" ? "검진 예정일 (선택)" : "실제 검진일 (선택)"}
          name="followupDate" type="date" min="2026-01-01" max={kind === "planned" ? "2026-12-31" : today}
          defaultValue={kind === "planned" ? record?.plannedDate || "" : record?.examinedDate || ""} />}
        <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" required /> 교직원 본인이 전달한 내용임을 확인했습니다.
        </label>
        <button className={primary}>개별 확인 저장</button>
        {record && <button type="button" className={button} onClick={() => {
          if (globalThis.confirm("이 개별 확인 내용을 취소합니까?")) {
            save("manualFollowup", { kind: "cancel", confirmed: true }, target);
          }
        }}>개별 확인 취소</button>}
      </fieldset>
    </form>}
  </section>;
}

function RowDetail({ item, year, today, capabilities, directDeferral, request, busy, save, queueEdi, tab }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [correction, setCorrection] = useState(false);
  const target = { staffId: item.staffId, expectedRevision: item.revision };
  return <div className="space-y-3 border-t border-[#DDEAE7] pt-3">
    <Status item={{ ...item, evidenceState: detail?.evidenceState || item.evidenceState }} year={year} />
    {capabilities.health && tab === "all" && (directDeferral || item.manualFollowup) &&
      <ManualFollowup item={item} directAllowed={directDeferral} today={today} busy={busy} save={save} />}
    {directDeferral && (tab === "all" || tab === "deferral") && item.yearEnd?.source === "staff_recorded" && !item.deferral &&
      <button type="button" className={button} disabled={busy} onClick={() => {
        if (globalThis.confirm(`${item.name}님의 직접 등록을 취소합니까? 기존 본인 응답이 있으면 복원됩니다.`)) {
          save("cancelDirectDeferral", { confirmed: true }, target);
        }
      }}>직접 등록 취소</button>}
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
      <li key={round.asOf}>{round.asOf} · {ediLabels[round.state]}{ediActorLabels[round.actorRole] && ` (${ediActorLabels[round.actorRole]})`}
        {round.latestCorrection && ` → ${ediLabels[round.latestCorrection.state]} (정정${ediActorLabels[round.latestCorrection.actorRole] ? ` · ${ediActorLabels[round.latestCorrection.actorRole]}` : ""})`}</li>)}</ul>}
    {tab === "edi" && canEditEdi(capabilities) && <form onSubmit={(event) => {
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
    {tab === "deferral" && capabilities.clerk && item.deferral?.state === "processing" && <button type="button" className={button} disabled={busy}
      onClick={() => { if (globalThis.confirm(`${item.name}의 유예 신청을 미처리 종결하시겠습니까?`)) save("deferral", { state: "closed_unprocessed" }, target); }}>유예 미처리 종결</button>}
    {item.deferral?.handledAt && <p className="text-sm">처리 담당: {item.handlerName || item.deferral.handledByStaffId} · 처리 시각: {localTime(item.deferral.handledAt)}</p>}
  </div>;
}

function Management({ data, capabilities: cap, staffPreview, year, request, busy, setBusy, save, saveBatch, notify, tab, setTab }) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState([]);
  const [directSelected, setDirectSelected] = useState([]);
  const [opened, setOpened] = useState("");
  const [items, setItems] = useState([]);
  const [limit, setLimit] = useState(20);
  const [queued, setQueued] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [downloadRange, setDownloadRange] = useState("all");
  const [deferralFilter, setDeferralFilter] = useState("all");
  const [downloading, setDownloading] = useState(false);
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
  const visible = filterNhisRoster(scope, filter, search).filter((row) => tab !== "deferral" || deferralFilter === "all"
    || deferralFilter === "pending" && Boolean(nextDeferralState(row))
    || deferralFilter === "completed" && row.deferral?.state === "edi_processed");
  const shown = visible.slice(0, limit);
  const selectedRows = visible.filter((row) => selected.includes(row.staffId));
  const chosen = selectedRows.filter(nextDeferralState);
  const directAllowed = data.capabilities.directDeferral && (cap.health || cap.clerk);
  const directRows = tab === "all" && directAllowed ? visible.filter((row) => directSelected.includes(row.staffId)
    && !row.deferral && row.yearEnd?.choice !== "defer_requested") : [];
  const replaces = directRows.filter((row) => row.yearEnd);
  const summary = !loading && !error ? summarizeNhisRoster(items) : null;
  function switchTab(value, status = "all") {
    setTab(value); setOpened(""); setSelected([]); setDirectSelected([]); setFilter(status); setLimit(20); setDeferralFilter("all"); setSearch("");
  }
  async function download() {
    setDownloading(true);
    try {
      const blob = await request({ scope: "deferralExport" }, { calendarYear: year, range: downloadRange,
        ...(downloadRange === "selected" ? { staffIds: selectedRows.map((row) => row.staffId) } : {}) });
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href; link.download = `${year}년_공단건강검진_유예신청현황.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (error) { notify(error.message, true); }
    finally { setDownloading(false); }
  }
  return <>
    <h2 className="text-lg font-semibold">{cap.health ? "보건교사 검진 관리" : "행정실 EDI 업무"}</h2>
    {staffPreview && <p className="text-sm text-[#43556D]">읽기 전용 미리보기</p>}
    {summary && <RosterStats summary={summary} earlySurvey={hasNhisEarlySurvey(year)} active={filter} select={(status) => switchTab("all", status)} />}
    <section className={panel}>
      <nav aria-label="공동 관리 업무" className="flex flex-wrap gap-2">
        {Object.entries({ all: "전체 현황", edi: "EDI 현황 관리", deferral: cap.health ? "유예 처리 현황" : "유예 신청 관리" }).map(([value, label]) =>
          <button key={value} type="button" aria-pressed={tab === value} className={tab === value ? primary : button} disabled={busy}
            onClick={() => switchTab(value)}>{label}</button>)}
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">교직원 수검 현황</h2>
        {cap.health && <button type="button" className={button} onClick={async () => {
          try {
            await navigator.clipboard.writeText(`${year}년 공단 건강검진 유예 희망 접수 안내\n공단 미수검으로 확인된 대상자 중 부득이하게 올해 안에 검진을 받기 어려운 경우에만 온라인 보건실에서 유예 희망을 제출해 주세요. 희망 제출은 실제 공단 유예 신청이 아닙니다.`);
            notify("개인정보가 없는 공통 안내문을 복사했습니다.");
          } catch { notify("안내문을 복사하지 못했습니다.", true); }
        }}><Clipboard size={16} aria-hidden /> 안내문 복사</button>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm font-medium"><span>교직원 검색</span><span className="flex items-center gap-2"><Search size={16} aria-hidden />
          <input className={field} value={search} onChange={(event) => { setSearch(event.target.value); setLimit(20); }} /></span></label>
        <Select label="현황 필터" options={{ all: "전체", ...Object.fromEntries([...Object.values(officialStats), ...Object.values(responseStats)]
          .filter(([, value]) => hasNhisEarlySurvey(year) || value !== "unanswered").map(([label, value]) => [value, label])) }}
          placeholder={null} value={filter} onChange={(event) => { setFilter(event.target.value); setLimit(20); }} />
      </div>
      {summary && <p className="text-xs text-[#43556D]">전체 {items.length}명 · 검색 결과 {visible.length}명 · 현재 표시 {shown.length}명</p>}
      {directAllowed && tab === "all" && <p className="text-sm">유예 희망 직접 등록 대상자를 선택하세요. 등록은 실제 공단 신청이나 EDI 처리 완료가 아닙니다.</p>}
      {directRows.length > 0 && <form onSubmit={(event) => {
        event.preventDefault();
        saveBatch(directRows.map((row) => ({ ...row, expectedRevision: row.revision, action: "registerDeferral",
          values: { confirmed: true, replaceExisting: Boolean(row.yearEnd) } })));
      }}><fieldset disabled={busy} key={directRows.map((row) => row.staffId).join(",")} className="space-y-2 rounded-lg border border-[#DDEAE7] p-3">
        <legend className="font-semibold">유예 희망 직접 등록 · {directRows.length}명</legend>
        <p className="text-sm">{directRows.map((row) => row.name).join(", ")}</p>
        <label className="flex gap-2 text-sm"><input type="checkbox" required /> 선택한 교직원의 유예 희망 의사를 모두 확인했습니다.</label>
        {replaces.length > 0 && <label className="flex gap-2 text-sm"><input type="checkbox" required />
          기존 본인 응답 정정 확인: {replaces.map((row) => `${row.name} (${yearEndLabels[row.yearEnd.choice]})`).join(", ")}
        </label>}
        <button className={primary}>선택 대상 직접 등록</button>
      </fieldset></form>}
      {tab === "edi" && canEditEdi(cap) && <NhisEdiImport items={items} year={year} today={data.today} request={request}
        busy={busy || loading || Boolean(error)} setBusy={setBusy} refresh={() => load(new AbortController().signal)}
        button={button} field={field} primary={primary} />}
      {(tab === "edi" || tab === "all" && cap.health) && <NhisEdiComparison year={year} latest={summary?.asOf} today={data.today}
        revision={items} request={request} button={button} field={field} />}
      {tab === "deferral" && <p className="text-sm">처리 대기·진행 {scope.filter(nextDeferralState).length}명 · 처리 완료 {scope.filter((row) => row.deferral?.state === "edi_processed").length}명 · 미처리 종결 {scope.filter((row) => row.deferral?.state === "closed_unprocessed").length}명</p>}
      {tab === "deferral" && <div className="grid items-end gap-2 sm:grid-cols-3">
        <Select label="유예 처리 필터" options={{ all: "전체", pending: "처리 대기·진행", completed: "처리 완료" }} placeholder={null}
          value={deferralFilter} onChange={(event) => { setDeferralFilter(event.target.value); setSelected([]); setLimit(20); }} />
        {cap.clerk && <>
          <Select label="엑셀 다운로드 범위" options={exportRanges} placeholder={null} value={downloadRange} onChange={(event) => setDownloadRange(event.target.value)} />
          <button type="button" className={button} disabled={!summary || busy || downloading || (downloadRange === "selected" && !selectedRows.length)}
            onClick={download}><Download size={16} aria-hidden /> 엑셀 다운로드</button>
          <p className="text-sm text-[#43556D] sm:col-span-3">
            {downloadRange === "selected" ? `현재 검색·필터에서 선택한 ${selectedRows.length}명` : `${exportRanges[downloadRange]} 전원 (화면 검색·필터와 별개)`} · 내부 업무용, 실제 EDI 신청과 별도
          </p>
        </>}
      </div>}
      {tab === "edi" && canEditEdi(cap) && queued.length > 0 && <form className="space-y-2" onSubmit={(event) => {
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
      {tab === "deferral" && cap.clerk && visible.length > 0 && <button type="button" className={button} disabled={busy}
        onClick={() => setSelected(selectedRows.length === visible.length ? [] : visible.map((item) => item.staffId))}>
        {selectedRows.length === visible.length ? "전체 선택 해제" : "검색 결과 전체 선택"}</button>}
      {error && <div className="space-y-2"><p role="alert">{error}</p>
        <button type="button" className={button} disabled={busy || loading}
          onClick={() => load(new AbortController().signal)}>명단 다시 불러오기</button></div>}
      {loading && <p role="status">대상자를 불러오는 중입니다.</p>}
      {!loading && !visible.length && <p className="text-sm">조건에 해당하는 대상자가 없습니다.</p>}
      <div role="table" aria-label="교직원 검진 현황" className="divide-y divide-[#DDEAE7]">
        <div role="row" className="hidden grid-cols-[1fr_1fr_1fr_1.25fr_1fr_1fr_1fr_auto] gap-2 bg-[#F2F7F7] p-2 text-xs font-semibold lg:grid">
          {["성명", "부서", "대상 여부", "검진 계획", "공단 수검", "예정", "유예", "관리"].map((label) => <span key={label} role="columnheader">{label}</span>)}
        </div>
        {shown.map((item) => <div key={item.staffId} role="rowgroup" className="my-2 rounded-lg border border-[#DDEAE7] p-2 lg:my-0 lg:rounded-none lg:border-0">
        <div role="row" className="grid grid-cols-2 items-center gap-2 text-sm lg:grid-cols-[1fr_1fr_1fr_1.25fr_1fr_1fr_1fr_auto]">
          <div role="cell" className="flex min-w-0 items-center gap-2 font-semibold">
            {tab === "all" && directAllowed && !item.deferral && item.yearEnd?.choice !== "defer_requested" &&
              <input type="checkbox" aria-label={`${item.name || item.staffId} 직접 등록 선택`} disabled={busy}
                checked={directSelected.includes(item.staffId)} onChange={(event) => setDirectSelected((current) =>
                  event.target.checked ? [...current, item.staffId] : current.filter((id) => id !== item.staffId))} />}
            {tab === "deferral" && cap.clerk && <input type="checkbox" aria-label={`${item.name || item.staffId} 유예 처리 선택`}
              checked={selected.includes(item.staffId)} onChange={(event) => setSelected((current) => event.target.checked
                ? [...current, item.staffId] : current.filter((id) => id !== item.staffId))} />}
            <span className="min-w-0 break-words">{item.name || item.staffId}</span>
          </div>
          {Object.entries({ 부서: item.department, 대상: item.ediState === "not_eligible" ? "비대상자" : ["examined", "not_examined"].includes(item.ediState) ? "대상자" : eligibilityLabels[item.eligibilityState] || "미확인",
            계획: !hasNhisEarlySurvey(year) ? "미실시" : item.eligibilityState === "not_eligible" ? "비대상" : planLabels[item.planState] || "미응답", 수검: ediLabels[item.ediState],
            예정: (cap.health && followupLabel(item.manualFollowup)) || plannedTime(item), 유예: deferralLabels[item.deferral?.state] || (item.yearEnd?.source === "staff_recorded" ? "신청 희망 (담당자 등록)" : item.yearEnd?.choice === "defer_requested" ? "신청 희망" : "") }).map(([label, value]) =>
            <RosterValue key={label} label={label} item={item} value={value} />)}
          <div role="cell"><button type="button" className={button} aria-expanded={opened === item.staffId}
            onClick={() => setOpened(opened === item.staffId ? "" : item.staffId)}>{opened === item.staffId ? "닫기" : "상세 보기"}</button></div>
        </div>
        {opened === item.staffId && <div role="row"><div role="cell" aria-colspan={8}><RowDetail item={item} year={year} today={data.today} request={request} capabilities={cap} directDeferral={directAllowed} busy={busy} save={save} tab={tab}
          queueEdi={(entry) => setQueued((current) => [...current.filter((row) => row.staffId !== entry.staffId), entry])} /></div></div>}
      </div>)}</div>
      {shown.length < visible.length && <button type="button" className={button} onClick={() => setLimit(limit + 20)}>대상자 더 보기</button>}
    </section>
    {cap.health && <section className="space-y-2" aria-label="공단검진 설정">
      <PeriodForm window={data.window} year={year} busy={busy} save={save} />
      <NhisGrantForm year={year} request={request} busy={busy} save={save} />
    </section>}
  </>;
}

export function NhisWorkspace({ initialYear = nhisCalendarYear(), entry, displayName, request = requestNhis }) {
  const [year, setYear] = useState(initialYear);
  const [mode, setMode] = useState("self");
  const initialized = useRef(false);
  const [workRole, setWorkRole] = useState(null);
  const [tab, setTab] = useState("all");
  const [data, setData] = useState(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const notify = (message, error = false) => setNotice({ message, error });
  const caps = data?.capabilities;
  const role = workRole === "health" && caps?.health ? "health" : workRole === "clerk" && caps?.clerk ? "clerk"
    : workRole === "preview" && caps?.health && !caps.clerk ? "preview" : caps?.health ? "health" : "clerk";
  useEffect(() => {
    const controller = new AbortController();
    request({ calendarYear: year }, undefined, controller.signal).then((result) => {
      if (!controller.signal.aborted) {
        setData(result);
        if (!initialized.current) {
          const initial = nhisEntry(result.capabilities, entry);
          setMode(initial.mode);
          setWorkRole(initial.role);
          setTab(initial.tab);
          initialized.current = true;
        }
      }
    }).catch((error) => { if (!controller.signal.aborted) notify(error.message, true); });
    return () => controller.abort();
  }, [request, year, version, entry]);
  useEffect(() => {
    if (!caps) return;
    if (!caps.management || (workRole === "clerk" && !caps.clerk) ||
        (["health", "preview"].includes(workRole) && !caps.health)) {
      setMode("self"); setWorkRole(null); setTab("all");
    }
  }, [caps, workRole]);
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
  const content = <div className={mode === "self" ? "mx-auto w-full max-w-3xl space-y-3" : "contents"}>
    <div className="flex flex-wrap items-end gap-2">
      <Select label="검진 연도" options={Object.fromEntries([initialYear + 1, initialYear, initialYear - 1, initialYear - 2].map((n) => [n, `${n}년`]))}
        placeholder={null} value={year} disabled={busy} onChange={(e) => { setYear(Number(e.target.value)); setData(null); setNotice(null); }} />
      <button type="button" className={button} disabled={busy} onClick={reload}>새로고침</button>
      {caps?.management && <nav aria-label="공단검진 보기" className="flex flex-wrap gap-2">
        {Object.entries({ self: "나의 검진", ...(caps.health ? { health: "보건교사 관리" } : {}),
          ...(caps.clerk ? { clerk: "행정실 EDI" } : mode === "management" ? { preview: "행정실 화면 미리보기" } : {}) }).map(([value, label]) => {
          const active = value === "self" ? mode === value : mode === "management" && role === value;
          return <button key={value} type="button" aria-pressed={active} disabled={busy} className={active ? primary : button}
            onClick={() => {
              setMode(value === "self" ? "self" : "management");
              setWorkRole(value); setTab("all");
            }}>{label}</button>;
        })}
      </nav>}
    </div>
    {notice && <p role={notice.error ? "alert" : "status"} className="break-words rounded-lg border border-[#CBDDDC] bg-white p-3 text-sm">{notice.message}</p>}
    {!data && !notice && <p role="status">공단검진 정보 조회 중</p>}
    {data && mode === "self" && <SelfPanel key={`${year}-${version}`} data={data} year={year} busy={busy} save={save} />}
    {caps?.management && mode === "management" &&
      <Management key={`${year}-${version}-${role}`} data={data} capabilities={{ health: role === "health", clerk: role === "clerk" && caps.clerk }}
        staffPreview={role === "preview"} year={year} request={request} busy={busy} setBusy={setBusy} save={save} saveBatch={saveBatch} notify={notify} tab={tab} setTab={setTab} />}
  </div>;
  if (nhisEntry(caps, entry).adminLayout) {
    return <AdminWorkspaceLayout label="관리자" title="공단 건강검진 관리" displayName={displayName}>{content}</AdminWorkspaceLayout>;
  }
  return <PortalPageLayout>
    <div className={mode === "self" ? "mx-auto w-full max-w-3xl space-y-3" : "contents"}>
      <PortalBackToHome />
      <PortalPageHeader label="검진·검사 안내" title="교직원 공단 건강검진" />
      {content}
    </div>
  </PortalPageLayout>;
}

export default function FirebaseNhisCheckupsPage() {
  const [params] = useSearchParams();
  const entry = params.get("view");
  if (!nhisPreviewEnabled()) return <Navigate to="/firebase-checkups" replace />;
  return <FirebaseStaffSubmissionAccessGate readOnly accessTitle="교직원 공단 건강검진">
    {({ user, displayName }) => <NhisWorkspace key={`${user.uid}:${entry}`} entry={entry} displayName={displayName} />}
  </FirebaseStaffSubmissionAccessGate>;
}
