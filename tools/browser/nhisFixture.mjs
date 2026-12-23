import { makeNhisDeferralXlsx, nhisDeferralInScope, nhisExportFilename, NHIS_XLSX_TYPE } from "../../server/lib/nhisDeferralXlsx.js";
import { makeSyntheticEdiPdf, sampleEdiDepartment, sampleEdiName } from "./nhisEdiFixture.mjs";
import { demoDates } from "./nhisDemoDates.js";
import { canDirectlyRegisterNhisDeferral, hasNhisEarlySurvey } from "../../common/nhisSurveyPolicy.js";

const sessions = new Map();
let samplePdf;
const phases = demoDates;
const periods = {
  revision: 1,
  survey: { start: "2026-01-01", end: "2026-03-31" },
  yearEnd: { start: "2026-11-01", end: "2026-12-31" },
};

function createFixture(year) {
  const roster = Array.from({ length: 80 }, (_, index) => {
    const staffId = `DEMO-${String(index + 1).padStart(3, "0")}`;
    const kind = index % 8;
    const ediState = ["examined", "not_examined", "not_eligible", "unknown", "not_examined", "not_examined", "not_examined", "examined"][kind];
    const eligibilityState = kind === 2 ? "not_eligible" : kind === 3 ? "unknown" : "eligible";
    const plan = kind === 4 ? "combined" : kind === 0 ? "already_examined" : kind === 5 ? "nhis" : "undecided";
    const yearEnd = [5, 6].includes(kind) ? { choice: "defer_requested" } : null;
    return { staffId, name: index >= 20 && index < 59 ? sampleEdiName(index - 20) : `합성 교직원 ${index + 1}`, department: sampleEdiDepartment(index),
      position: index % 3 === 2 ? "행정 담당" : "교사", revision: 1, eligibilityState, ediState, yearEnd,
      edi: ediState === "unknown" ? null : { state: ediState, asOf: "2026-11-10" },
      ediUpdatedAt: ediState === "unknown" ? null : "2026-11-10T03:00:00Z",
      surveyResponseState: kind === 3 ? "unanswered" : "answered", planState: kind === 3 ? "unanswered" : plan,
      survey: kind === 3 ? null : { eligibility: eligibilityState, plan, month: kind === 4 ? 12 : null },
      evidenceState: kind === 0 ? "verified" : "unlinked",
      deferral: kind === 6 ? { state: "edi_processed", processedDate: "2026-11-20", handledAt: "2026-11-20T03:00:00Z", handledByStaffId: "DEMO-003" } : null };
  });
  const rows = year === 2026 ? roster : roster.map((row) => ({ ...row, survey: null, surveyResponseState: "unanswered",
    planState: "unanswered", eligibilityState: "unknown", edi: null, ediState: "unknown", ediUpdatedAt: null, yearEnd: null, deferral: null }));
  return { roster: rows, window: year === 2026 ? { ...structuredClone(periods), survey: null } : { revision: 0 },
    grants: new Map([["DEMO-003", { active: true, revision: 1 }]]), receipts: new Set(), rounds: new Map() };
}

export async function nhisFixtureMiddleware(req, res, next) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/fixture-api/nhis-sample.pdf") {
    try {
      samplePdf ??= makeSyntheticEdiPdf();
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="nhis-edi-synthetic.pdf"');
      return res.end(Buffer.from(await samplePdf));
    } catch { res.statusCode = 500; return res.end(); }
  }
  if (url.pathname !== "/fixture-api/nhis") return next();
  const send = (status, body) => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({ ok: status === 200, ...body }));
  };
  const query = url.searchParams;
  const role = query.get("role");
  const phase = query.get("phase");
  const today = phases[phase];
  const demo = query.get("demo");
  const year = Number(query.get("calendarYear") || 2026);
  const key = `${demo}:${year}`;
  if (!["staff", "health", "clerk"].includes(role) || !Object.hasOwn(phases, phase) || !/^[a-f0-9-]{36}$/.test(demo || "")) {
    return send(400, { message: "시연 주소를 확인해 주세요." });
  }
  if (!sessions.has(key)) {
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
    sessions.set(key, createFixture(year));
  }
  const fixture = sessions.get(key);
  const { roster, grants, rounds, receipts } = fixture;
  const health = role === "health";
  const clerk = role === "clerk" && grants.get("DEMO-003")?.active === true;
  const management = health || clerk;
  const selfId = { staff: "DEMO-002", health: "DEMO-001", clerk: "DEMO-003" }[role];
  const scope = query.get("scope");
  const rowOf = (id) => roster.find((row) => row.staffId === id);
  const self = rowOf(selfId);
  const directDeferral = management && canDirectlyRegisterNhisDeferral(year, today);
  const projected = (row) => {
    const projectedRow = { ...row };
    if (!hasNhisEarlySurvey(year)) Object.assign(projectedRow, { survey: null, surveyResponseState: "not_conducted", planState: "not_conducted" });
    if (phase === "spring") Object.assign(projectedRow, { edi: null, ediState: "unknown", ediUpdatedAt: null, yearEnd: null, deferral: null, evidenceState: "unlinked" });
    return projectedRow;
  };
  const open = (period) => period && period.start <= today && today <= period.end;
  const denied = () => send(403, { message: "이 시연 역할에는 처리 권한이 없습니다." });
  const conflict = () => send(409, { message: "현재 기록과 일치하지 않습니다. 새로고침해 주세요." });
  const candidates = roster.map(({ staffId, name, department, position }, index) => ({
    staffId, name, department, position, canGrant: index > 0 && index < 76, targetUid: `uid-${staffId}`,
    reason: index >= 78 ? "중복 연결" : index >= 76 || index === 0 ? "유효한 계정 연결 없음" : "",
  }));
  if (req.method === "GET") {
    if (!scope || scope === "self") return send(200, {
      item: projected(self), today, window: fixture.window,
      capabilities: { health, clerk, management, directDeferral, survey: hasNhisEarlySurvey(year) && !!open(fixture.window.survey),
        yearEnd: !!open(fixture.window.yearEnd) && self.ediState === "not_examined" && !self.deferral,
        cancelYearEnd: !!open(fixture.window.yearEnd) && self.yearEnd?.choice === "defer_requested" && !self.deferral },
    });
    if (scope === "grantCandidates" || scope === "grant") {
      if (!health) return denied();
      if (scope === "grantCandidates") return send(200, { items: candidates,
        assigned: candidates.filter((row) => grants.get(row.staffId)?.active).map((row) => ({ ...row, ...grants.get(row.staffId), effective: true })) });
      const row = candidates.find((item) => item.staffId === query.get("staffId") && item.targetUid === query.get("targetUid"));
      if (!row) return denied();
      return send(200, { grant: { active: false, revision: 0, ...grants.get(row.staffId), canGrant: row.canGrant } });
    }
    if (!management) return denied();
    if (scope === "ediComparison") {
      const counts = { newlyExamined: 0, stillNotExamined: 0, newlyNotEligible: 0, notConfirmed: 0 };
      for (const person of roster) {
        const entry = (rounds.get(person.staffId) ?? (person.edi ? [person.edi] : [])).find((round) => round.asOf === query.get("asOf"));
        if (!entry) { counts.notConfirmed++; continue; }
        const state = entry.latestCorrection?.state ?? entry.state;
        if (state === "examined" && entry.previous?.state !== "examined") counts.newlyExamined++;
        if (state === "not_examined" && entry.previous?.state === "not_examined") counts.stillNotExamined++;
        if (state === "not_eligible" && entry.previous?.state !== "not_eligible") counts.newlyNotEligible++;
      }
      return send(200, { counts });
    }
    if (scope === "management") {
      const after = query.get("after") || "";
      const remaining = roster.filter((row) => row.staffId > after);
      const items = remaining.slice(0, 25).map((row) => {
        const { manualFollowup, ...item } = projected(row);
        return health && year === 2026 ? { ...item, manualFollowup } : item;
      });
      return send(200, { items, next: remaining.length > items.length ? items.at(-1).staffId : null });
    }
    const row = rowOf(query.get("staffId"));
    if (!row) return denied();
    if (scope === "evidence") return health ? send(200, { evidenceState: projected(row).evidenceState }) : denied();
    if (scope === "rounds") return send(200, { items: rounds.get(row.staffId) ?? (projected(row).edi ? [row.edi] : []) });
    return send(400, {});
  }
  if (req.method !== "POST") return send(405, {});
  try {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > (scope === "deferralExport" ? 65536 : 4096)) return send(413, {});
    }
    if (scope === "deferralExport") {
      if (!clerk) return denied();
      const { calendarYear, range, staffIds } = JSON.parse(body);
      if (calendarYear !== 2026 || !["all", "pending", "completed", "selected"].includes(range) ||
        (range === "selected" && (!Array.isArray(staffIds) || !staffIds.length || new Set(staffIds).size !== staffIds.length))) return send(400, {});
      const entries = roster.map(projected).filter((row) => nhisDeferralInScope(row, range)
        && (range !== "selected" || staffIds.includes(row.staffId)));
      if (range === "selected" && entries.length !== staffIds.length) return conflict();
      const bytes = await makeNhisDeferralXlsx(calendarYear, entries.map((row) => ({ ...row, requestedDate: row.yearEnd?.requestedDate || "2026-11-15" })));
      res.setHeader("Content-Type", NHIS_XLSX_TYPE);
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(nhisExportFilename(calendarYear))}`);
      return res.end(bytes);
    }
    const { action, values, expectedRevision, staffId, targetUid, requestId } = JSON.parse(body);
    const direct = ["registerDeferral", "cancelDirectDeferral"].includes(action);
    if (action === "manualFollowup" && (!health || !directDeferral || values.confirmed !== true)) return denied();
    if ((["settings", "grant", "revoke", "evidence"].includes(action) && !health)
      || (["edi", "ediCorrect", "ediImport"].includes(action) && !management) || (action === "deferral" && !clerk)
      || (direct && (!directDeferral || values.confirmed !== true))) return denied();
    if (!hasNhisEarlySurvey(year) && (action === "survey" || action === "settings" && Object.hasOwn(values, "survey"))) return conflict();
    if (receipts.has(`${role}:${requestId}`)) return send(200, { duplicate: true });
    if (action === "settings") {
      if (fixture.window.revision !== expectedRevision) return conflict();
      const updated = { ...fixture.window, ...values, revision: expectedRevision + 1 };
      if (hasNhisEarlySurvey(year) && updated.survey && updated.yearEnd && updated.survey.end >= updated.yearEnd.start) return conflict();
      fixture.window = updated;
    } else if (action === "grant" || action === "revoke") {
      const candidate = candidates.find((row) => row.staffId === staffId && row.targetUid === targetUid);
      if (!values.confirmed || !candidate || (action === "grant" && !candidate.canGrant)) return denied();
      if ((grants.get(staffId)?.revision ?? 0) !== expectedRevision) return conflict();
      grants.set(staffId, { active: action === "grant", revision: expectedRevision + 1 });
    } else {
      const personal = ["survey", "yearEnd"].includes(action);
      const row = personal ? self : rowOf(staffId);
      if (!row || (personal && (staffId || !open(fixture.window[action])))) return denied();
      if (action === "ediImport" && row.edi?.asOf === values.asOf && row.edi.state === values.state) return send(200, { duplicate: true });
      if (row.revision !== expectedRevision) return conflict();
      if (action === "survey") {
        Object.assign(row, { survey: values, eligibilityState: values.eligibility, planState: values.plan, surveyResponseState: "answered" });
      } else if (action === "yearEnd") {
        if (row.deferral) return conflict();
        if (values.choice === "cancel_deferral" && row.yearEnd?.choice === "defer_requested") {
          row.yearEnd = row.yearEnd.previousResponse ?? null;
        } else if (values.choice === "defer_requested" && row.ediState === "not_examined" && row.yearEnd?.choice !== "defer_requested") {
          row.yearEnd = { ...values, requestedDate: today, previousResponse: row.yearEnd };
        } else return conflict();
      } else if (action === "manualFollowup") {
        row.manualFollowup = values.kind === "cancel" ? null : { kind: values.kind,
          plannedDate: values.kind === "planned" ? values.date : null,
          examinedDate: values.kind === "completed_reported" ? values.date : null };
      } else if (direct) {
        if (row.deferral) return conflict();
        if (action === "cancelDirectDeferral") {
          if (row.yearEnd?.source !== "staff_recorded") return conflict();
          row.yearEnd = row.yearEnd.previousResponse ?? null;
        } else {
          if (row.yearEnd?.choice === "defer_requested" || row.yearEnd && !values.replaceExisting) return conflict();
          row.yearEnd = { choice: "defer_requested", source: "staff_recorded", requestedDate: today, previousResponse: row.yearEnd };
        }
      } else if (["edi", "ediCorrect", "ediImport"].includes(action)) {
        const old = row.edi;
        const correction = action === "ediCorrect" || action === "ediImport" && values.confirmedCorrection;
        if ((old?.asOf && values.asOf < old.asOf) || (!correction && old?.asOf === values.asOf)
          || (correction && (old?.asOf !== values.asOf || old.state === values.state))) return conflict();
        const history = rounds.get(staffId) ?? (old ? [old] : []);
        const edi = { asOf: values.asOf, state: values.state };
        const event = { ...edi, actorRole: health ? "health_teacher" : "edi_clerk" };
        rounds.set(staffId, !correction ? [{ ...event, previous: old }, ...history] : [{ ...history[0], latestCorrection: event }, ...history.slice(1)]);
        Object.assign(row, { edi, ediState: values.state, ediUpdatedAt: `${today}T03:00:00Z` });
      } else if (action === "evidence") row.evidenceState = "verified";
      else if (action === "deferral") {
        if (row.yearEnd?.choice !== "defer_requested" || (row.deferral ? row.deferral.state !== "processing" || values.state === "processing" : values.state !== "processing")) return conflict();
        row.deferral = { ...values, handledByStaffId: selfId, handledAt: `${today}T03:00:00Z` };
      } else return send(400, {});
      row.revision++;
    }
    receipts.add(`${role}:${requestId}`);
    return send(200, {});
  } catch {
    return send(400, { message: "시연 입력을 확인해 주세요." });
  }
}
