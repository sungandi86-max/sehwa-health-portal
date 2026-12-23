export const NHIS_PATH = "/firebase-checkups/nhis";
export const NHIS_ADMIN_PATH = `${NHIS_PATH}?view=admin`;
export const NHIS_EDI_PATH = `${NHIS_PATH}?view=edi`;
export const NHIS_DEFERRAL_PATH = `${NHIS_PATH}#nhis-deferral`;

export function openNhisDeferralWindow(data) {
  const period = data?.window?.yearEnd;
  return period?.start && period.end && data.today >= period.start && data.today <= period.end ? period : null;
}

export function nhisEntry(caps, entry) {
  if (entry === "admin" && caps?.health === true) return { mode: "management", role: "health", tab: "all", adminLayout: true };
  if (entry === "edi" && caps?.clerk === true) return { mode: "management", role: "clerk", tab: "edi", adminLayout: false };
  return { mode: "self", role: null, tab: "all", adminLayout: false };
}

export function nhisPreviewEnabled() {
  if (typeof __FIREBASE_RUNTIME_POLICY__ === "undefined") return false;
  if (__FIREBASE_RUNTIME_POLICY__.environment === "production") {
    return typeof __NHIS_PRODUCTION_ENABLED__ !== "undefined" && __NHIS_PRODUCTION_ENABLED__ === true;
  }
  return __FIREBASE_RUNTIME_POLICY__.environment === "qa" && import.meta.env.VITE_NHIS_CHECKUP_QA_ENABLED === "true";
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
  if (query.scope === "deferralExport" && response.ok &&
    response.headers.get("Content-Type")?.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")) return response.blob();
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) {
    throw Object.assign(new Error(data?.message || "공단검진 요청을 처리하지 못했습니다."), { status: response.status });
  }
  return data;
}

export function filterNhisRoster(items, filter, search) {
  const term = search.trim().toLocaleLowerCase("ko");
  return items.filter((item) => {
    const matches = !term || [item.name, item.staffId, item.department, item.position].some((value) => String(value || "").toLocaleLowerCase("ko").includes(term));
    return matches && (filter === "all"
      || filter === "eligible" && ["examined", "not_examined"].includes(item.ediState)
      || filter === "examined" && item.ediState === "examined"
      || filter === "unknown" && !["examined", "not_examined", "not_eligible"].includes(item.ediState)
      || filter === "planned" && hasPlan(item)
      || filter === "not_examined" && item.ediState === "not_examined"
      || filter === "unanswered" && item.surveyResponseState === "unanswered"
      || filter === "defer_requested" && item.yearEnd?.choice === "defer_requested");
  });
}

const hasPlan = (row) => ["nhis", "combined"].includes(row.planState) || row.yearEnd?.choice === "planned";

export function summarizeNhisRoster(items) {
  const count = (predicate) => items.filter(predicate).length;
  const eligible = count((row) => ["examined", "not_examined"].includes(row.ediState));
  const examined = count((row) => row.ediState === "examined");
  const asOf = items.reduce((latest, row) => row.edi?.asOf > latest ? row.edi.asOf : latest, "");
  return { eligible, examined, notExamined: eligible - examined,
    unknown: count((row) => !["examined", "not_examined", "not_eligible"].includes(row.ediState)),
    planned: count(hasPlan),
    unanswered: count((row) => row.surveyResponseState === "unanswered"),
    deferred: count((row) => row.yearEnd?.choice === "defer_requested"),
    asOf,
    updatedAt: items.reduce((latest, row) => row.edi?.asOf === asOf && row.ediUpdatedAt > latest ? row.ediUpdatedAt : latest, ""),
    rate: null,
    // No complete EDI denominator is known while any in-scope row is unclassified.
    ...(eligible && count((row) => ["examined", "not_examined", "not_eligible"].includes(row.ediState)) === items.length
      && items.every((row) => row.edi?.asOf && row.edi.asOf === items[0].edi?.asOf)
      ? { rate: Math.round(examined * 1000 / eligible) / 10 } : {}),
  };
}

export function nextDeferralState(item) {
  if (item.yearEnd?.choice !== "defer_requested") return "";
  if (!item.deferral) return "processing";
  return item.deferral.state === "processing" ? "edi_processed" : "";
}
