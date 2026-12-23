import { CURRENT_SCHOOL_YEAR } from "../config/school.js";
import { mergeTbWorkflowPages } from "./tbScreeningWorkflowClient.js";

export function canEditHealthScreeningYear(schoolYear = CURRENT_SCHOOL_YEAR) {
  return Number(schoolYear) === CURRENT_SCHOOL_YEAR;
}

export const SCREENING_TYPE_OPTIONS = [
  { value: "nhis", label: "공단검진" },
  { value: "employment", label: "채용검진" },
  { value: "individual", label: "개별 병·의원 검진" },
  { value: "group", label: "학교 단체검진" },
  { value: "none", label: "해당 없음/예외" },
  { value: "other", label: "기타" },
];

export const TB_ROUTE_OPTIONS = [
  { value: "group", label: "학교 단체검진 참여", description: "학교에서 실시하는 단체 결핵검진에 참여" },
  { value: "personal_evidence", label: "개인 검진 후 확인자료 제출", description: "공단검진·종합검진·채용검진·개별 병의원 검진 등" },
  { value: "individual_review", label: "해당 없음 또는 개별 확인 필요", description: "검진 대상 여부나 예외 사항을 보건실과 확인" },
];

export function tbRouteGroup(value) {
  if (["nhis", "employment", "individual", "personal_evidence"].includes(value)) return "personal_evidence";
  if (["none", "other", "individual_review"].includes(value)) return "individual_review";
  return value === "group" ? "group" : "unanswered";
}

export function tbRouteLabel(value) {
  return TB_ROUTE_OPTIONS.find((option) => option.value === tbRouteGroup(value))?.label || "조사 미응답";
}

export function retainTbRouteDetail(original, choice) {
  return tbRouteGroup(original) === choice ? original : choice;
}

export function countTbRouteGroups(items) {
  const counts = { group: 0, personal_evidence: 0, individual_review: 0, unanswered: 0 };
  for (const item of items) counts[tbRouteGroup(item.screeningType)] += 1;
  return counts;
}

export function isHealthScreeningTypeQaHost(hostname) {
  return hostname === "sehwa-health-portal-git-qa-sungandi86-maxs-projects.vercel.app";
}

export function isHealthScreeningTypeEnabledHost(hostname) {
  return isHealthScreeningTypeQaHost(hostname) || hostname === "sehwa-health-portal.vercel.app" || isQaScreeningPreview();
}

export function screeningTypeLabel(value) {
  return [...SCREENING_TYPE_OPTIONS, ...TB_ROUTE_OPTIONS].find((option) => option.value === value)?.label || "확인 필요";
}

export function personalTbEvidenceRequired(screeningType) {
  return screeningType !== "group";
}

export function hasSelfScreeningConfirmation(item) {
  return Boolean(item?.selfChoice);
}

export function screeningConfirmationBasis(item) {
  return item?.workflow?.confirmationBasis || (hasSelfScreeningConfirmation(item) ? "self_choice" : "none");
}

export function hasScreeningConfirmation(item) {
  return screeningConfirmationBasis(item) !== "none";
}

export function screeningConfirmationLabel(item) {
  return hasScreeningConfirmation(item) ? "확인 완료" : "미확인";
}

export function screeningConfirmationBasisLabel(item) {
  return {
    self_choice: "본인 선택 확인",
    self_submission: "본인 제출 확인",
    admin_evidence_confirmation: "관리자 증빙 확인 완료",
    none: "확인 근거 없음",
  }[screeningConfirmationBasis(item)];
}

export function screeningSelfChoiceLabel(item) {
  const value = typeof item?.selfChoice === "string" ? item.selfChoice : item?.selfChoice?.screeningType;
  return value ? screeningTypeLabel(value) : "선택 기록 없음";
}

export function screeningSourceLabel(item) {
  if (item?.source === "legacy_firestore_backfill") return "기존 자료 이관";
  if (item?.source === "self") return "본인 선택";
  if (item?.source === "admin") return hasSelfScreeningConfirmation(item) ? "관리자 수정" : "관리자 입력";
  return "기록 없음";
}

export function screeningSelfConfirmationDateLabel(item) {
  const value = item?.selfChoice?.confirmedAt;
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}

export class HealthScreeningTypeError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "HealthScreeningTypeError";
    this.status = status;
  }
}

async function request({ schoolYear, scope = "self", signal, body, evidenceCursor, statusCursor }) {
  const { auth } = await import("./firebase.js");
  if (!auth.currentUser) throw new HealthScreeningTypeError("로그인 후 이용해주세요.", 401);
  let token;
  try { token = await auth.currentUser.getIdToken(); }
  catch { throw new HealthScreeningTypeError("로그인 상태를 확인하지 못했습니다. 다시 로그인해주세요.", 401); }
  const query = new URLSearchParams({ resource: "health-screening-types", schoolYear: String(schoolYear), includeWorkflow: "true" });
  if (scope === "admin") query.set("scope", "admin");
  if (evidenceCursor) query.set("evidenceCursor", evidenceCursor);
  if (statusCursor) query.set("statusCursor", statusCursor);
  let response;
  try { response = await fetch(`/api/firebase/staff-directory?${query}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    signal,
    ...(body ? { body: JSON.stringify(body) } : {}),
  }); } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new HealthScreeningTypeError("서버에 연결하지 못했습니다. 연결 상태를 확인 후 다시 시도해주세요.", 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) {
    const message = response.status === 409 ? "다른 변경이 저장되었습니다. 최신 내용을 다시 확인해주세요."
      : response.status === 403 ? "이 건강검진 유형 정보를 이용할 권한이 없습니다."
      : response.status === 404 ? "건강검진 유형 정보를 이용할 수 없습니다."
      : "건강검진 유형 정보를 처리하지 못했습니다. 다시 시도해주세요.";
    throw new HealthScreeningTypeError(message, response.status);
  }
  return data;
}

export async function loadHealthScreeningTypes({ schoolYear = CURRENT_SCHOOL_YEAR, scope = "self", signal } = {}) {
  let data = await request({ schoolYear, scope, signal });
  const seen = new Set();
  while (data.datasets && Object.values(data.datasets.completeness || {}).some((value) => value === false)) {
    const { evidence: evidenceCursor, statuses: statusCursor } = data.datasets.cursors || {};
    const key = JSON.stringify([evidenceCursor, statusCursor]);
    if ((!evidenceCursor && !statusCursor) || seen.has(key) || seen.size >= 100) {
      throw new HealthScreeningTypeError("전체 확인자료 조회가 완료되지 않았습니다. 다시 시도해주세요.", 0);
    }
    seen.add(key);
    data = mergeTbWorkflowPages(data, await request({ schoolYear, scope, signal, evidenceCursor, statusCursor }));
  }
  return data;
}

export function saveHealthScreeningType({ schoolYear, scope = "self", screeningType, staffId, expectedRevision }) {
  return request({ schoolYear, scope, body: {
    scope, schoolYear, screeningType, expectedRevision,
    ...(scope === "admin" ? { staffId } : {}),
  } });
}

export function isQaScreeningPreview() {
  return typeof __FIREBASE_RUNTIME_POLICY__ !== "undefined" && __FIREBASE_RUNTIME_POLICY__.environment === "qa";
}
