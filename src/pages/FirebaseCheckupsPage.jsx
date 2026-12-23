import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import FirebaseStaffSubmissionAccessGate from "../components/FirebaseStaffSubmissionAccessGate.jsx";
import { FirebaseContentState } from "../components/FirebaseV2PageShell.jsx";
import {
  PortalAction,
  PortalBackToHome,
  PortalBadge,
  PortalInfoBox,
  PortalNoticeBox,
  PortalPageHeader,
  PortalPageLayout,
  PortalTaskCard,
} from "../components/PortalSubpageLayout.jsx";
import { getActiveCheckups, hasOpenCheckupWindow, isStudentCheckup } from "../lib/checkups.js";
import { formatContentEndDate } from "../lib/contentVisibility.js";
import { NHIS_EDI_PATH, nhisCalendarYear, nhisPreviewEnabled, openNhisDeferralWindow, requestNhis } from "../lib/nhisCheckups.js";
import { useNhisSelf } from "../components/useNhisSelf.js";
import { NhisDeferralApplyButton } from "../components/NhisDeferralApplyButton.jsx";

function isExternalUrl(value) {
  return /^https?:\/\//i.test(String(value || "").trim());
}

export function NhisCheckupsEntry({ uid, request = requestNhis, year = nhisCalendarYear() }) {
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);
  const result = useNhisSelf(uid, year, request, version);
  const data = result?.data;
  const period = openNhisDeferralWindow(data);
  const item = data?.item;
  const requested = item?.yearEnd?.choice === "defer_requested";
  const busy = saving || result?.version !== version;
  const status = { processing: "행정실 처리 중", edi_processed: "EDI 처리 완료", closed_unprocessed: "미처리 종결" };
  async function change(choice) {
    if (busy || !uid || !period || (choice === "cancel_deferral"
      ? !requested || !data.capabilities?.cancelYearEnd : requested || !data.capabilities?.yearEnd)) return;
    setSaving(true); setNotice(null);
    try {
      await request({}, { calendarYear: year, action: "yearEnd", values: { choice },
        expectedRevision: item?.revision || 0, requestId: crypto.randomUUID() });
      setNotice({ text: choice === "cancel_deferral" ? "유예 희망을 취소했습니다." : "유예 희망을 접수했습니다." });
    } catch (error) {
      setNotice({ error: true, text: error.status === 401 ? "다시 로그인한 후 신청 상태를 확인해 주세요."
        : error.status ? error.message : "저장 결과를 확인하지 못했습니다. 현재 신청 상태를 확인해 주세요." });
    } finally {
      setVersion((value) => value + 1);
      setSaving(false);
    }
  }
  return <>
    {period && <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DDEAE7] bg-white p-3">
      <div>
        <h2 className="text-sm font-semibold">건강검진 유예 신청</h2>
        <p className="mt-1 text-sm text-[#627083]">{period.start} ~ {period.end}</p>
      </div>
      {requested ? <div className="flex flex-wrap items-center gap-2 text-sm">
        <p className="font-semibold">{status[item.deferral?.state] || "유예 희망 접수 완료"}</p>
        <p className="text-[#43556D]">{data.capabilities?.cancelYearEnd ? "접수 기간 내 취소 가능" : "현재 취소할 수 없습니다."}</p>
        {data.capabilities?.cancelYearEnd && <button type="button" disabled={busy}
          className="min-h-11 rounded-lg border border-[#CBDDDC] px-3 disabled:opacity-50"
          onClick={() => { if (globalThis.confirm("유예 희망을 취소하시겠습니까?")) change("cancel_deferral"); }}>유예 희망 취소</button>}
      </div> : data.capabilities?.yearEnd ? <NhisDeferralApplyButton year={year} disabled={busy}
        onApply={() => change("defer_requested")} /> : <p className="text-sm text-[#43556D]">
        {!item?.ediState || item.ediState === "unknown" ? "공단검진 대상 여부를 담당자에게 확인해 주세요."
          : "공단 미수검으로 확인된 대상자만 신청할 수 있습니다."}
      </p>}
    </section>}
    {notice && <p className="text-sm" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {result?.failed && <button type="button" className="min-h-11 text-sm font-semibold text-[#0D4EA6]"
      onClick={() => setVersion((value) => value + 1)}>유예 신청 상태 다시 확인</button>}
    {data?.capabilities?.clerk === true && <div className="flex justify-start">
      <PortalAction href={NHIS_EDI_PATH} variant="secondary">행정실 EDI 업무</PortalAction>
    </div>}
  </>;
}

function CheckupDisclosure({ title, active, children }) {
  const details = useRef(null);
  useEffect(() => { details.current.open = active; }, [active]);
  return <details ref={details} className="group rounded-lg border border-[#DDEAE7] bg-white">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-semibold">
      {title}<ChevronDown size={16} aria-hidden className="shrink-0 group-open:rotate-180" />
    </summary>
    <div className="border-t border-[#DDEAE7] p-3">{children}</div>
  </details>;
}

function subscribeLiveCheckups(observer) {
  let stopped = false;
  let unsubscribe;
  import("../lib/healthCheckPublicScheduleClient.js").then(({ subscribeHealthCheckSessions }) => {
    if (!stopped) unsubscribe = subscribeHealthCheckSessions(observer);
  }).catch(() => { if (!stopped) observer.onError(); });
  return () => { stopped = true; unsubscribe?.(); };
}

export function StudentCheckupGroup({ publicWindowOpen = false, today, subscribe = subscribeLiveCheckups }) {
  const [liveActive, setLiveActive] = useState(false);
  useEffect(() => subscribe({
    onData: (sessions, meta) => setLiveActive(!meta.fromCache && sessions.some((session) =>
      session.status === "inProgress" || (session.status === "scheduled" && session.examDate === today))),
    onError: () => setLiveActive(false),
  }), [subscribe, today]);
  if (!liveActive && !publicWindowOpen) return null;
  return <section className="grid gap-2" aria-label="학생 검진·별도검사">
    <h2 className="text-base font-semibold">학생 검진·별도검사</h2>
    <CheckupDisclosure title="별도검사 일정·진행 현황" active>
      <p className="mb-2 text-sm text-[#627083]">소변검사·결핵검진의 학급별 예정 시간과 현재 진행 순서를 확인합니다. 학생 개인별 검사 정보는 표시하지 않습니다.</p>
      <PortalAction href="/firebase-checkups/live">일정·진행 현황 보기</PortalAction>
    </CheckupDisclosure>
  </section>;
}

export function CheckupGuidance({ checkups, onNotice }) {
  const visible = checkups.filter((checkup) => !isStudentCheckup(checkup) && !isLiveCheckupNotice(checkup));
  if (!visible.length) return null;
  return <section className="grid gap-3">
    {visible.map((checkup) => /교직원/.test(`${checkup.title} ${checkup.target || ""}`) && /결핵검진/.test(checkup.title)
      ? <CheckupDisclosure key={checkup.id} title={checkup.title} active={false}>
          {renderCheckup(checkup, onNotice, true)}
        </CheckupDisclosure>
      : renderCheckup(checkup, onNotice))}
  </section>;
}

function isLiveCheckupNotice(checkup) {
  return /^별도검사\s*일정\s*·\s*진행\s*현황$/.test(checkup.title);
}

export default function FirebaseCheckupsPage() {
  const [checkups, setCheckups] = useState([]);
  const [loadState, setLoadState] = useState({ status: "loading", message: "" });
  const [notice, setNotice] = useState(null);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format();
  const publicWindowOpen = checkups.some((checkup) => isLiveCheckupNotice(checkup) && hasOpenCheckupWindow(checkup, today));

  useEffect(() => {
    let shouldIgnore = false;

    async function loadCheckups() {
      setLoadState({ status: "loading", message: "" });

      try {
        const activeCheckups = await getActiveCheckups();
        if (shouldIgnore) return;

        setCheckups(activeCheckups);
        setLoadState({ status: activeCheckups.length ? "success" : "empty", message: "" });
      } catch (error) {
        if (shouldIgnore) return;

        console.error("[firebase-checkups] load failed", error);
        setLoadState({
          status: error?.code === "permission-denied" ? "permission-denied" : "error",
          message:
            error?.code === "permission-denied"
              ? "검진·검사 정보를 읽을 수 없습니다. Firestore 보안 규칙을 확인해 주세요."
              : "검진·검사 정보를 불러오지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.",
        });
      }
    }

    loadCheckups();

    return () => {
      shouldIgnore = true;
    };
  }, []);

  return (
    <FirebaseStaffSubmissionAccessGate readOnly accessTitle="검진·검사">
      {({ displayName, user }) => (
        <PortalPageLayout>
          <PortalBackToHome />
          <PortalPageHeader
            label="검진·검사 안내"
            title="검진·검사 안내"
            description="현재 노출 가능한 검진·검사 안내를 확인합니다."
            identity={(
              <>
                <p className="text-sm font-semibold text-[#102047]">{displayName} 선생님</p>
                <p className="mt-1 text-xs font-normal text-[#627083]">현재 학기 검진·검사 안내</p>
              </>
            )}
          />
          {nhisPreviewEnabled() && <NhisCheckupsEntry key={user.uid} uid={user.uid} />}
          <StudentCheckupGroup publicWindowOpen={publicWindowOpen} today={today} />
          {loadState.status !== "success" && (
            <FirebaseContentState
              status={loadState.status}
              message={loadState.message}
              emptyMessage="현재 안내 중인 검진·검사 일정이 없습니다."
            />
          )}

          {loadState.status === "success" && <CheckupGuidance checkups={checkups} onNotice={setNotice} />}

          {notice && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#102047]/40 p-4">
              <div className="w-full max-w-md rounded-[28px] border border-[#DDEAE7] bg-white p-6 shadow-[0_24px_80px_rgba(16,32,71,0.18)]">
                <h2 className="text-xl font-semibold text-[#102047]">{notice.title}</h2>
                <p className="mt-4 whitespace-pre-line text-sm font-medium leading-7 text-[#627083]">
                  {notice.message || "추가 안내가 준비 중입니다."}
                </p>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="mt-5 inline-flex min-h-10 items-center rounded-[10px] bg-[#0D4EA6] px-5 py-2 text-sm font-semibold text-white focus:outline-none focus:ring-4 focus:ring-[#0D4EA6]/15"
                >
                  확인
                </button>
              </div>
            </div>
          )}
        </PortalPageLayout>
      )}
    </FirebaseStaffSubmissionAccessGate>
  );
}

function renderCheckup(checkup, setNotice, compact = false) {
  const badges = (
                    <>
                      <PortalBadge tone="audience">{checkup.target || "전체"}</PortalBadge>
                      <PortalBadge tone="period">{formatContentEndDate(checkup)}</PortalBadge>
                      <PortalBadge tone="status">{checkup.scheduleStatus || checkup.status}</PortalBadge>
                    </>
  );
  const actions = (
                    <div className="grid gap-2">
                      {isExternalUrl(checkup.linkUrl) && (
                        <PortalAction href={checkup.linkUrl} external>
                          {checkup.linkLabel || `${checkup.title || "검진·검사"} 안내 보기`}
                        </PortalAction>
                      )}
                      {checkup.displayMode === "image" && isExternalUrl(checkup.imageUrl) && (
                        <PortalAction href={checkup.imageUrl} external variant={isExternalUrl(checkup.linkUrl) ? "secondary" : "primary"}>
                          운영표 보기
                        </PortalAction>
                      )}
                      {isExternalUrl(checkup.downloadUrl) && (
                        <PortalAction href={checkup.downloadUrl} external variant={isExternalUrl(checkup.linkUrl) || isExternalUrl(checkup.imageUrl) ? "secondary" : "primary"}>
                          원본 보기
                        </PortalAction>
                      )}
                      {checkup.displayMode === "link" && checkup.linkLabel && !isExternalUrl(checkup.linkUrl) && (
                        <PortalAction disabled>
                          링크 준비 중
                        </PortalAction>
                      )}
                      {checkup.secondaryButtonLabel && checkup.secondaryAction === "notice" && (
                        <PortalAction
                          onClick={() => setNotice({ title: checkup.secondaryButtonLabel, message: checkup.copyText || checkup.updateNotice })}
                          variant={isExternalUrl(checkup.linkUrl) || isExternalUrl(checkup.imageUrl) || isExternalUrl(checkup.downloadUrl) ? "secondary" : "primary"}
                        >
                          {checkup.secondaryButtonLabel}
                        </PortalAction>
                      )}
                      {!isExternalUrl(checkup.linkUrl) &&
                        !(checkup.displayMode === "image" && isExternalUrl(checkup.imageUrl)) &&
                        !isExternalUrl(checkup.downloadUrl) &&
                        !(checkup.secondaryButtonLabel && checkup.secondaryAction === "notice") &&
                        !(checkup.displayMode === "link" && checkup.linkLabel && !isExternalUrl(checkup.linkUrl)) && (
                          <PortalAction disabled>링크 준비 중</PortalAction>
                        )}
                    </div>
  );
  const details = <>
                  {checkup.details.length > 0 && (
                    <PortalInfoBox>
                      <ul className="space-y-1.5">
                        {checkup.details.slice(0, 4).map((detail) => (
                          <li key={detail}>• {detail}</li>
                        ))}
                      </ul>
                    </PortalInfoBox>
                  )}
                  {checkup.updateNotice && (
                    <PortalNoticeBox>{checkup.updateNotice}</PortalNoticeBox>
                  )}
  </>;
  if (compact) return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">{badges}</div>
    {checkup.description && <p className="text-sm text-[#627083]">{checkup.description}</p>}
    {details}
    {actions}
  </div>;
  return <PortalTaskCard key={checkup.id} title={checkup.title || "제목 없는 검진 안내"}
    description={checkup.description} badges={badges} action={actions}>{details}</PortalTaskCard>;
}
