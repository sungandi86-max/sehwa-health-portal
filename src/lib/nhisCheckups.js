export const NHIS_PATH = "/firebase-checkups/nhis";

export function nhisPreviewEnabled() {
  return import.meta.env.VITE_NHIS_CHECKUP_QA_ENABLED === "true" &&
    typeof __FIREBASE_RUNTIME_POLICY__ !== "undefined" && __FIREBASE_RUNTIME_POLICY__.environment === "qa";
}

export function nhisCalendarYear() {
  return Number(new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Asia/Seoul" }).format());
}

export async function requestNhis(query = {}, body, signal) {
  const { auth } = await import("./firebase.js");
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("교직원 로그인이 필요합니다.");
  const params = new URLSearchParams({ resource: "nhis-checkups", ...query });
  const response = await fetch(`/api/firebase/staff-directory?${params}`, {
    method: body ? "POST" : "GET", signal,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) {
    throw Object.assign(new Error(data?.message || "공단검진 요청을 처리하지 못했습니다."), { status: response.status });
  }
  return data;
}

export function filterNhisRoster(items, filter, search) {
  const term = search.trim().toLocaleLowerCase("ko");
  return items.filter((item) => {
    const matches = !term || [item.name, item.staffId, item.department].some((value) => String(value || "").toLocaleLowerCase("ko").includes(term));
    return matches && (filter === "all"
      || filter === "not_examined" && item.ediState === "not_examined"
      || filter === "unanswered" && item.surveyResponseState === "unanswered"
      || filter === "defer_requested" && item.yearEnd?.choice === "defer_requested");
  });
}

export function nextDeferralState(item) {
  if (item.yearEnd?.choice !== "defer_requested") return "";
  if (!item.deferral) return "processing";
  return item.deferral.state === "processing" ? "edi_processed" : "";
}
