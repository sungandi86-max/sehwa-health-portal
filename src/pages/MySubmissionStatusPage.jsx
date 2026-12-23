import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import FirebaseStaffSubmissionAccessGate from "../components/FirebaseStaffSubmissionAccessGate.jsx";
import HealthScreeningTypePanel from "../components/HealthScreeningTypePanel.jsx";
import { PortalAction } from "../components/PortalSubpageLayout.jsx";
import { NHIS_PATH, nhisCalendarYear, nhisPreviewEnabled } from "../lib/nhisCheckups.js";
import { useNhisSelf } from "../components/useNhisSelf.js";
import { hasNhisEarlySurvey } from "../../common/nhisSurveyPolicy.js";
import { isHealthScreeningTypeEnabledHost } from "../lib/healthScreeningTypes.js";
import { FirebaseContentState, FirebaseV2PageShell } from "../components/FirebaseV2PageShell.jsx";
import {
  getMyStaffSubmissionStatus,
  getStaffSubmissionStatusEligibility,
  isHealthMandatoryTrainingTask,
  CPR_TRAINING_TASK_ID,
  TB_SCREENING_TASK_ID,
} from "../lib/staffSubmissionStatus.js";
import { CPR_METHOD_LABELS } from "../lib/cprTrainingStatusModel.js";
import {
  TB_LATENT_STATUS_LABELS,
  TB_SCREENING_TYPE_LABELS,
  TB_TARGET_STATUS_LABELS,
} from "../lib/tbScreeningStatusModel.js";

const STATUS_TONES = {
  incomplete: "border-[#F3D8A8] bg-[#FFFDF7] text-[#9A5B00]",
  pending: "border-[#C8D8FF] bg-[#EEF4FF] text-[#3154A3]",
  unknown: "border-[#F3D8A8] bg-[#FFF8E8] text-[#9A5B00]",
  completed: "border-[#BFEBDC] bg-[#F0FBF7] text-[#08754B]",
};

function SummaryStat({ label, value, tone = "text-[#102047]" }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-r border-[#DDEAE7] px-3 last:border-r-0">
      <p className="text-[12px] font-semibold text-[#627083]">{label}</p>
      <p className={`text-xl font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}

function SummaryRow({ overview }) {
  return (
    <section className="grid overflow-hidden rounded-[12px] border border-[#DDEAE7] bg-white shadow-[var(--shh-soft-shadow)] sm:grid-cols-3">
      <SummaryStat label="미완료" value={overview?.summary.incomplete || 0} tone="text-[#9A5B00]" />
      <SummaryStat label="확인 필요" value={(overview?.summary.pending || 0) + (overview?.summary.unknown || 0)} tone="text-[#3154A3]" />
      <SummaryStat label="완료" value={overview?.summary.completed || 0} tone="text-[#08754B]" />
    </section>
  );
}

function StatusBadge({ status, label }) {
  const tone = STATUS_TONES[status] || STATUS_TONES.unknown;
  return <span className={`rounded-[8px] border px-2.5 py-1 text-[12px] font-semibold ${tone}`}>{label}</span>;
}

function StatusRow({ item }) {
  const isResearchTask = isHealthMandatoryTrainingTask(item.taskId);
  const isTbTask = item.taskId === TB_SCREENING_TASK_ID;
  const isCprTask = item.taskId === CPR_TRAINING_TASK_ID;

  return (
    <article className="rounded-[12px] border border-[#DDEAE7] bg-white p-3 shadow-[var(--shh-soft-shadow)]">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={item.status} label={item.statusLabel} />
            {item.category && (
              <span className="text-[12px] font-semibold text-[#627083]">
                {item.category === "screening" ? "검진" : "연수"}
              </span>
            )}
          </div>
          <h2 className="mt-2 text-[15px] font-semibold leading-5 text-[#102047]">{item.title}</h2>
          {item.description && <p className="mt-1 text-[13px] font-medium leading-5 text-[#627083]">{item.description}</p>}
          {item.status === "unknown" && isResearchTask && (
            <p className="mt-1.5 text-[12px] font-medium leading-5 text-[#9A5B00]">
              연구부 시트에서 이수완료로 표시되지 않아 미이수로 표시됩니다.
            </p>
          )}
          {item.status === "unknown" && !isResearchTask && (
            <p className="mt-1.5 text-[12px] font-medium leading-5 text-[#9A5B00]">
              아직 이 항목의 확인 결과가 준비되지 않았습니다.
            </p>
          )}
          {isTbTask && item.screening && (
            <dl className="mt-3 grid gap-2 rounded-[8px] border border-[#DDEAE7] bg-[#F7FBF9] p-3 text-[12px] sm:grid-cols-2 lg:grid-cols-3">
              <div><dt className="font-semibold text-[#627083]">올해 검진 대상</dt><dd className="mt-0.5 font-semibold text-[#102047]">{TB_TARGET_STATUS_LABELS[item.screening.targetStatus]}</dd></div>
              <div><dt className="font-semibold text-[#627083]">잠복결핵검진</dt><dd className="mt-0.5 font-semibold text-[#102047]">{TB_LATENT_STATUS_LABELS[item.screening.latentStatus]}</dd></div>
              <div><dt className="font-semibold text-[#627083]">기존 결핵검진 신청 경로</dt><dd className="mt-0.5 font-semibold text-[#102047]">{TB_SCREENING_TYPE_LABELS[item.screening.screeningType]}</dd></div>
              <div><dt className="font-semibold text-[#627083]">검진 완료</dt><dd className="mt-0.5 font-semibold text-[#102047]">{item.status === "completed" ? "완료" : "미완료"}</dd></div>
              <div><dt className="font-semibold text-[#627083]">검진일</dt><dd className="mt-0.5 font-semibold text-[#102047]">{item.screening.screeningDate || "확인 필요"}</dd></div>
              <div><dt className="font-semibold text-[#627083]">안내·비고</dt><dd className="mt-0.5 font-semibold text-[#102047]">{item.screening.note || "별도 안내 없음"}</dd></div>
            </dl>
          )}
          {isCprTask && item.training && (
            <dl className="mt-3 grid gap-2 rounded-[8px] border border-[#DDEAE7] bg-[#F7FBF9] p-3 text-[12px] sm:grid-cols-3">
              <div><dt className="font-semibold text-[#627083]">이수 여부</dt><dd className="mt-0.5 font-semibold text-[#102047]">{item.status === "completed" ? "이수완료" : item.status === "pending" ? "확인 중" : "미이수"}</dd></div>
              <div><dt className="font-semibold text-[#627083]">이수방법</dt><dd className="mt-0.5 font-semibold text-[#102047]">{CPR_METHOD_LABELS[item.training.completionMethod]}</dd></div>
              <div><dt className="font-semibold text-[#627083]">이수일·교육일</dt><dd className="mt-0.5 font-semibold text-[#102047]">{item.training.completionDate || "확인 필요"}</dd></div>
              <div className="sm:col-span-3"><dt className="font-semibold text-[#627083]">안내</dt><dd className="mt-0.5 font-semibold text-[#102047]">{item.training.note || "학교 단체교육 출석 또는 외부 이수증 확인 후 반영됩니다."}</dd></div>
            </dl>
          )}
        </div>
        {item.action && item.status !== "completed" && (
          <Link
            to={item.action.href}
            className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-[9px] border border-[#DDEAE7] bg-[#F3F8F6] px-3 py-2 text-[13px] font-semibold text-[#102047] transition hover:border-[#20A982] focus:outline-none focus:ring-4 focus:ring-[#20A982]/15"
          >
            {item.action.label}
          </Link>
        )}
      </div>
    </article>
  );
}

function NoticePanel({ title, description }) {
  return (
    <section className="rounded-[12px] border border-[#DDEAE7] bg-white p-4">
      <h2 className="text-[15px] font-semibold text-[#102047]">{title}</h2>
      <p className="mt-2 text-[13px] font-medium leading-5 text-[#627083]">{description}</p>
    </section>
  );
}

const nhisPlan = { nhis: "공단 일반건강검진", combined: "개인 종합건강검진과 공단검진 병행",
  already_examined: "올해 검진 완료", undecided: "미정" };
const nhisDeferral = { processing: "행정실 처리 중", edi_processed: "공단 유예 처리 완료", closed_unprocessed: "미처리 종결" };
const nhisOfficial = {
  examined: ["completed", "수검 완료", "대상자 (공단 확인)"],
  not_examined: ["incomplete", "미수검", "대상자 (공단 확인)"],
  not_eligible: ["pending", "비대상", "비대상자 (공단 확인)"],
  unknown: ["unknown", "미확인", "미확인"],
};

export function NhisStatusCard({ uid, year = nhisCalendarYear(), request }) {
  const result = useNhisSelf(uid, year, request);
  const data = result?.data;
  const item = data?.item;
  const [tone, official, target] = nhisOfficial[item?.ediState] || nhisOfficial.unknown;
  const surveyPeriod = hasNhisEarlySurvey(year) ? data?.window?.survey : null;
  const canEditPlan = Boolean(surveyPeriod && data.capabilities?.survey);
  const survey = surveyPeriod && (canEditPlan || data.today > surveyPeriod.end) ? item?.survey : null;
  const deferral = nhisDeferral[item?.deferral?.state] || (item?.yearEnd?.choice === "defer_requested" ? "유예 희망 접수 완료" : null);
  return <article className="rounded-[12px] border border-[#DDEAE7] bg-white p-3 shadow-[var(--shh-soft-shadow)]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[15px] font-semibold text-[#102047]">{year}년 교직원 공단 건강검진</h2>
      <div><PortalAction href={NHIS_PATH} variant="secondary">상세 현황 보기</PortalAction></div>
    </div>
    {data ? <dl className="mt-2 grid grid-cols-2 gap-3 rounded-lg border border-[#DDEAE7] bg-[#F7FBF9] p-3 text-sm sm:grid-cols-3">
      <div><dt className="text-[#627083]">대상 여부</dt><dd className="mt-1 font-semibold">{target}</dd></div>
      <div><dt className="text-[#627083]">공단 수검 여부</dt><dd className="mt-1"><StatusBadge status={tone} label={official} /></dd></div>
      <div><dt className="text-[#627083]">공단 확인 기준일</dt><dd className="mt-1 font-semibold">{item?.edi?.asOf || "미확인"}</dd></div>
      {(survey || canEditPlan) && <div className="col-span-full">
        <dt className="text-[#627083]">검진 계획 {survey ? "제출 완료" : "미제출"}</dt>
        {survey && <dd className="mt-1 font-semibold">{survey.eligibility === "not_eligible" ? "비대상" : nhisPlan[survey.plan] || "미정"}
          {survey.month ? ` · 예정 ${survey.month}월` : ""}</dd>}
        {canEditPlan && <dd className="mt-2 inline-flex"><PortalAction href={`${NHIS_PATH}#nhis-survey`} variant="secondary">
          {survey ? "검진 계획 수정" : "검진 계획 입력"}
        </PortalAction></dd>}
      </div>}
      {deferral && <div className="col-span-full"><dt className="text-[#627083]">유예 신청 현황</dt><dd className="mt-1 font-semibold">
        {deferral}{item.deferral?.processedDate ? ` · ${item.deferral.processedDate}` : ""}
      </dd></div>}
    </dl> : <p className="mt-2 text-sm text-[#627083]" role="status">{result?.failed
      ? "공단검진 현황을 불러오지 못했습니다." : "공단검진 현황을 불러오는 중입니다."}</p>}
  </article>;
}

function MySubmissionStatusContent({ assignment, displayName, uid }) {
  const [overview, setOverview] = useState(null);
  const [state, setState] = useState({ status: "idle", message: "" });
  const eligibility = useMemo(() => getStaffSubmissionStatusEligibility(assignment), [assignment]);

  useEffect(() => {
    if (eligibility.status !== "eligible") {
      setOverview(null);
      setState({ status: "idle", message: "" });
      return;
    }

    let shouldIgnore = false;

    async function loadStatus() {
      setState({ status: "loading", message: "" });
      try {
        const nextOverview = await getMyStaffSubmissionStatus(assignment.staffId);
        if (shouldIgnore) return;
        setOverview(nextOverview);
        setState({ status: nextOverview.items.length ? "success" : "empty", message: "" });
      } catch (error) {
        if (shouldIgnore) return;
        setOverview(null);
        setState({
          status: error?.code === "permission-denied" ? "permission-denied" : "error",
          message:
            error?.code === "permission-denied"
              ? "제출·이수 현황을 읽을 수 없습니다. 교직원 정보 연결 상태를 확인해 주세요."
              : "제출·이수 현황을 불러오지 못했습니다.",
        });
      }
    }

    loadStatus();

    return () => {
      shouldIgnore = true;
    };
  }, [assignment, eligibility.status]);

  if (eligibility.status === "needs-staff-id") {
    return (
      <FirebaseV2PageShell showDashboardLink={false}
        guide="staffStatus"
        label="내 현황"
        title="나의 제출·이수 현황"
        description="로그인 계정과 교직원 정보를 연결한 뒤 확인할 수 있습니다."
        displayName={displayName}
      >
        <NoticePanel
          title="교직원 정보 연결이 필요합니다."
          description="제출·이수 현황을 확인하려면 보건실에서 현재 계정의 교직원ID를 연결해야 합니다. 미완료로 임의 표시하지 않습니다."
        />
      </FirebaseV2PageShell>
    );
  }

  if (eligibility.status === "not-target") {
    return (
      <FirebaseV2PageShell showDashboardLink={false}
        guide="staffStatus"
        label="내 현황"
        title="나의 제출·이수 현황"
        description="현재 계정에 표시할 제출·이수 관리 항목을 확인합니다."
        displayName={displayName}
      >
        <NoticePanel title="현재 표시할 항목이 없습니다." description="현재 직책 기준으로 표시할 제출·이수 관리 항목이 없습니다." />
        {nhisPreviewEnabled() && <NhisStatusCard uid={uid} />}
        {isHealthScreeningTypeEnabledHost(globalThis.location?.hostname) && <HealthScreeningTypePanel completionLabel="확인 필요" />}
      </FirebaseV2PageShell>
    );
  }

  return (
    <FirebaseV2PageShell showDashboardLink={false}
      guide="staffStatus"
      label="내 현황"
      title="나의 제출·이수 현황"
      description="현재 연결된 교직원 정보를 기준으로 제출·이수·검진 상태를 확인합니다."
      displayName={displayName}
    >
      <SummaryRow overview={overview} />
      {nhisPreviewEnabled() && <NhisStatusCard uid={uid} />}
      {isHealthScreeningTypeEnabledHost(globalThis.location?.hostname) && <HealthScreeningTypePanel completionLabel={overview?.items.find((item) => item.taskId === TB_SCREENING_TASK_ID)?.status === "completed" ? "완료" : ["incomplete", "pending"].includes(overview?.items.find((item) => item.taskId === TB_SCREENING_TASK_ID)?.status) ? "미완료" : "확인 필요"} />}

      {state.status === "success" && (
        <section className="space-y-3">
          {overview.items.map((item) => (
            <StatusRow key={item.taskId} item={item} />
          ))}
        </section>
      )}

      {state.status !== "success" && (
        <FirebaseContentState
          status={state.status}
          message={state.message}
          emptyMessage="현재 확인 가능한 항목이 없습니다."
        />
      )}
    </FirebaseV2PageShell>
  );
}

export default function MySubmissionStatusPage() {
  return (
    <FirebaseStaffSubmissionAccessGate>
      {({ assignment, displayName, user }) => (
        <MySubmissionStatusContent assignment={assignment} displayName={displayName} uid={user.uid} />
      )}
    </FirebaseStaffSubmissionAccessGate>
  );
}
