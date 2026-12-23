import { useState } from "react";
import { nhisCalendarYear, openNhisDeferralWindow, requestNhis } from "../lib/nhisCheckups.js";
import { useNhisSelf } from "./useNhisSelf.js";
import { NhisDeferralApplyButton } from "./NhisDeferralApplyButton.jsx";
import { PortalSubmissionCard } from "./PortalSubpageLayout.jsx";

export function useDeferralCard({ uid, request = requestNhis, year = nhisCalendarYear() }) {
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
  const card = period && <PortalSubmissionCard key="nhis"
    title="공단 건강검진 유예 신청" status="접수 중" deadline={`${period.start} ~ ${period.end}`}
    description="올해 안에 검진을 받기 어려운 경우 유예 희망을 신청합니다."
    target="공단 미수검으로 확인된 교직원"
    guideText="실제 공단 유예 처리는 행정실에서 진행합니다."
    action={requested ? <div className="flex flex-wrap items-center gap-2 text-sm">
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
  />;
  const feedback = <>
    {notice && <p className="text-sm" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {result?.failed && <button type="button" className="min-h-11 text-sm font-semibold text-[#0D4EA6]"
      onClick={() => setVersion((value) => value + 1)}>유예 신청 상태 다시 확인</button>}
  </>;
  return { card, feedback };
}
