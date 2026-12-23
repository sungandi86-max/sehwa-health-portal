import React, { useEffect, useId, useState } from "react";
import { CURRENT_SCHOOL_YEAR } from "../config/school.js";
import { TB_ROUTE_OPTIONS, canEditHealthScreeningYear, hasScreeningConfirmation, personalTbEvidenceRequired, screeningConfirmationBasisLabel, screeningConfirmationLabel, screeningSourceLabel, screeningSelfConfirmationDateLabel, loadHealthScreeningTypes, saveHealthScreeningType, retainTbRouteDetail, tbRouteGroup, tbRouteLabel } from "../lib/healthScreeningTypes.js";
import { tbEvidenceLabel } from "../lib/tbScreeningWorkflowClient.js";

export default function HealthScreeningTypePanel({ schoolYear = CURRENT_SCHOOL_YEAR, completionLabel, onChange, load = loadHealthScreeningTypes, save = saveHealthScreeningType }) {
  const id = useId();
  const canEdit = canEditHealthScreeningYear(schoolYear);
  const [item, setItem] = useState(null);
  const [choice, setChoice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(""); setItem(null); setNotice(""); setConflict(false);
    load({ schoolYear, signal: controller.signal }).then((data) => {
      setItem(data.item); setChoice(data.item?.screeningType ? tbRouteGroup(data.item.screeningType) : "");
    }).catch((cause) => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [schoolYear, refresh, load]);
  async function confirm(event) {
    event.preventDefault();
    if (!canEdit) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const data = await save({ schoolYear, screeningType: retainTbRouteDetail(item?.screeningType, choice), expectedRevision: item?.revision || 0 });
      setItem(data.item); setNotice("올해 결핵검진 유형의 본인확인을 저장했습니다."); onChange?.(data.item);
    } catch (cause) { setError(cause.message); setConflict(cause.status === 409); }
    finally { setSaving(false); }
  }
  return <section className="bogunon-panel p-4 text-sm text-[#102047]" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`} className="text-base font-semibold">교직원 결핵검진 방법 선택</h3>
    <p className="mt-1 text-sm text-[#627083]">올해 결핵검진을 어떤 방법으로 진행하실 예정인가요?</p>
    {loading ? <p className="mt-3" role="status">결핵검진 유형을 불러오는 중입니다.</p> : <>
      {item && <p className="mt-3">검진 방법: <strong>{tbRouteLabel(item.screeningType)}</strong><span className="ml-3">확인 상태: {screeningConfirmationLabel(item)}</span>{["admin", "legacy_firestore_backfill"].includes(item.source) && <span className="ml-3 text-xs text-[#627083]">{screeningSourceLabel(item)}</span>}</p>}
      {item && <p className="mt-1 text-xs text-[#627083]">확인 근거: {screeningConfirmationBasisLabel(item)}</p>}
      {item && <p className="mt-1 text-xs text-[#627083]">본인확인일: {screeningSelfConfirmationDateLabel(item)}</p>}
      {item?.workflow && <div className="mt-3 rounded-lg border border-[#DDEAE7] bg-[#F7FBF9] p-3">
        <p>확인자료: <strong>{personalTbEvidenceRequired(item.screeningType) ? tbEvidenceLabel(item.workflow) : "개인 확인자료 제출 불필요"}</strong></p>
        <p className="mt-1">결핵검진 상태: <strong>{item.workflow.completed ? "완료" : "확인 필요"}</strong></p>
        {item.workflow.routeMismatch && <p className="mt-1 text-[#B42318]">검진 경로와 확인자료 유형이 다릅니다. 보건실에서 확인할 예정입니다.</p>}
        {item.workflow.status?.discrepancy && <p className="mt-1 text-[#B42318]">확인자료 보완이 필요합니다. 기존 완료 확인 이력은 유지됩니다.</p>}
      </div>}
      {!item?.workflow && completionLabel && <p className="mt-1">검진 완료: {completionLabel}</p>}
      {error && <p role="alert" className="mt-3 text-[#B42318]">{error}</p>}
      {notice && <p role="status" className="mt-3 text-[#08754B]">{notice}</p>}
      {!canEdit && <p className="mt-3 text-xs text-[#627083]">올해 기록만 확인·수정할 수 있습니다. 선택한 연도는 조회 전용입니다.</p>}
      {item && canEdit && <form onSubmit={confirm} className="mt-3">
        <fieldset disabled={saving || conflict}><legend className="text-sm font-medium">결핵검진 경로</legend>
          <div className="mt-2 grid gap-1">{TB_ROUTE_OPTIONS.map((option) => <label key={option.value} className="flex min-h-11 items-start gap-2 py-1 cursor-pointer">
            <input type="radio" name={`${id}-type`} value={option.value} checked={choice === option.value} onChange={() => setChoice(option.value)} required className="mt-1 accent-[#0D4EA6]" />
            <span><span className="block font-medium">{option.label}</span><span className="block text-xs text-[#627083]">{option.description}</span></span>
          </label>)}</div>
        </fieldset>
        <button disabled={!choice || saving || conflict} className="mt-2 min-h-11 rounded-lg bg-[#0D4EA6] px-4 text-white hover:bg-[#183B8F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50">{saving ? "저장 중…" : hasScreeningConfirmation(item) ? "검진 유형 수정" : "확인 완료"}</button>
      </form>}
      {error && <button type="button" disabled={saving} onClick={() => setRefresh((value) => value + 1)} className="mt-3 min-h-11 rounded-lg border border-[#DDEAE7] px-3">최신 내용 다시 확인</button>}
    </>}
  </section>;
}
