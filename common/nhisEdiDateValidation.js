export function nhisEdiDocumentDateError({ received, printed }, year, seoulToday) {
  if (![received, printed].every((value) => typeof value === "string" && value.startsWith(`${year}-`))) {
    return "선택한 검진 연도와 PDF의 받은 일자 또는 출력일 연도가 다릅니다.";
  }
  if (printed > seoulToday) {
    return `PDF 출력일(${printed})이 한국 시간 기준 오늘(${seoulToday})보다 늦습니다.`;
  }
  return "";
}
