import { useId, useRef } from "react";

export function NhisDeferralApplyButton({ year, disabled, onApply }) {
  const dialog = useRef(null);
  const id = useId();
  const primary = "min-h-11 rounded-lg bg-[#0D4EA6] px-4 text-sm font-semibold text-white disabled:opacity-50";
  return <>
    <button type="button" className={primary} disabled={disabled}
      onClick={() => dialog.current.showModal()}>유예 신청하기</button>
    <dialog ref={dialog} aria-labelledby={id}
      className="m-auto w-[calc(100%_-_24px)] max-w-md rounded-lg border border-[#DDEAE7] bg-white p-4 text-[#102047] backdrop:bg-[#102047]/40">
      <form method="dialog" onSubmit={(event) => {
        event.preventDefault();
        dialog.current.close();
        if (event.nativeEvent.submitter?.value !== "apply" || disabled) return;
        onApply();
      }}>
        <h2 id={id} className="font-semibold">건강검진 유예 신청</h2>
        <p className="mt-2 text-sm">{year}년 공단 건강검진 유예를 희망하시나요?</p>
        <p className="mt-1 text-sm text-[#43556D]">신청 내용은 행정실에 전달되며 실제 공단 유예 처리는 행정실에서 진행합니다.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button value="cancel" autoFocus className="min-h-11 rounded-lg border border-[#CBDDDC] px-4 text-sm font-semibold">취소</button>
          <button value="apply" className={primary} disabled={disabled}>신청</button>
        </div>
      </form>
    </dialog>
  </>;
}
