import { firebaseRuntimePolicy } from "../../common/firebaseEnvironment.js";
import { nhisReleaseEnvironment } from "../../common/nhisReleasePolicy.js";
import { nhisEdiDocumentDateError } from "../../common/nhisEdiDateValidation.js";
import { canDirectlyRegisterNhisDeferral, hasNhisEarlySurvey } from "../../common/nhisSurveyPolicy.js";
import { validateFirestoreDb } from "../../common/firestoreResources.js";
import { getAssignmentId, CURRENT_SCHOOL_YEAR, CURRENT_SEMESTER } from "./staffDirectory.js";

const id = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const today = (time) => new Date(Date.parse(time) + 9 * 3600000).toISOString().slice(0, 10);
const date = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const oneOf = (value, choices) => choices.includes(value);
const fail = (status, message) => { throw new NhisError(status, message); };
const check = (condition) => { if (!condition) fail(400, "공단검진 요청 값을 확인해 주세요."); };

export class NhisError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createNhisStore(db, context) {
  const policy = firebaseRuntimePolicy(context);
  const environment = nhisReleaseEnvironment(context);
  if (!environment) {
    fail(503, "공단검진 기능이 활성화되지 않았습니다.");
  }
  validateFirestoreDb(policy, db);
  const collection = (name) => db.collection(`nhis_${name}_${environment}`);
  const grantRef = (uid) => collection("grants").doc(uid);
  const read = (snap) => snap.exists ? snap.data() : null;
  const health = (actor) => actor.roles.includes("health_teacher");
  const enabledGrant = (grant, actor) => grant?.active === true && grant.staffId === actor.staffId && grant.uid === actor.uid
    && grant.assignmentId === getAssignmentId(actor.uid) && actor.roles.includes("staff");
  const manager = (actor, grant) => health(actor) || enabledGrant(grant, actor);
  const safe = (item, year = item?.calendarYear) => item && ({
    calendarYear: year, staffId: item.staffId, revision: item.revision,
    survey: hasNhisEarlySurvey(year) ? item.survey ?? null : null, edi: item.edi ?? null,
    yearEnd: item.yearEnd ? { choice: item.yearEnd.choice, plannedDate: item.yearEnd.plannedDate ?? null,
      submittedAt: item.yearEnd.submittedAt ?? null, source: item.yearEnd.source || "self" } : null,
    deferral: item.deferral ?? null, evidenceState: item.evidence ? "recheck_required" : "unlinked",
    eligibilityState: hasNhisEarlySurvey(year) ? item.survey?.eligibility ?? "unknown" : "unknown",
    surveyResponseState: !hasNhisEarlySurvey(year) ? "not_conducted" : item.survey ? "answered" : "unanswered",
    planState: hasNhisEarlySurvey(year) ? item.survey?.plan ?? "unanswered" : "not_conducted",
    ediState: item.edi?.state ?? "unknown",
  });
  const yearOf = (value) => {
    check((typeof value === "number" || typeof value === "string") && /^20\d\d$/.test(String(value)));
    return Number(value);
  };
  const yearDate = (value, year) => date(value) && value.startsWith(`${year}-`);
  const windowOpen = (period, time) => period && period.start <= today(time) && today(time) <= period.end;
  const recordRef = (year, staffId) => collection("records").doc(`${year}_${staffId}`);
  const assignmentsFor = (staffId) => db.collection("user_assignments").where("staffId", "==", staffId);
  const activeAssignments = (snapshot) => snapshot.docs.map((doc) => ({ ...doc.data(), key: doc.id }))
    .filter((row) => row.active === true && row.schoolYear === CURRENT_SCHOOL_YEAR && row.semester === CURRENT_SEMESTER);
  async function evidenceState(reader, year, staffId, link) {
    // Production evidence admission is deliberately unavailable until its document contract is approved.
    if (environment === "production") return link ? "recheck_required" : "unlinked";
    if (!link) return "unlinked";
    try {
      return await verifiedEvidence(db, reader, year, staffId, link.submissionId) === link.approvalRevision
        ? "verified" : "recheck_required";
    } catch (error) {
      return error instanceof NhisError && error.status === 422 ? "invalid" : "recheck_required";
    }
  }

  return {
    async deferralExport(actor, input, readActiveStaff) {
      const assertClerk = async () => {
        if (!enabledGrant(read(await grantRef(actor.uid).get()), actor)) fail(403, "행정실 EDI 담당자만 다운로드할 수 있습니다.");
      };
      await assertClerk();
      check(input && !Array.isArray(input) && Object.keys(input).every((key) => ["calendarYear", "range", "staffIds"].includes(key)));
      const year = yearOf(input.calendarYear);
      const { range, staffIds } = input;
      check(oneOf(range, ["all", "pending", "completed", "selected"]));
      check(range === "selected"
        ? Array.isArray(staffIds) && staffIds.length > 0 && staffIds.length <= 1000
          && staffIds.every(id) && new Set(staffIds).size === staffIds.length
        : staffIds === undefined);
      const { nhisDeferralInScope } = await import("./nhisDeferralXlsx.js");
      const directory = await readActiveStaff();
      const people = new Map();
      for (const person of directory) {
        if (!id(person.staffId) || people.has(person.staffId)) fail(503, "교직원 명단의 ID를 확인해 주세요.");
        people.set(person.staffId, person);
      }
      const active = [...people.values()].filter((person) => person.employmentStatus === "재직" &&
        (range !== "selected" || staffIds.includes(person.staffId)));
      if (range === "selected" && active.length !== staffIds.length) fail(400, "선택한 재직 교직원을 다시 확인해 주세요.");
      active.sort((a, b) => a.name.localeCompare(b.name, "ko") || a.staffId.localeCompare(b.staffId));
      const entries = [];
      for (let index = 0; index < active.length; index += 100) {
        const peoplePage = active.slice(index, index + 100);
        const refs = peoplePage.map((person) => recordRef(year, person.staffId));
        const snapshots = await db.getAll(...refs);
        const page = await Promise.all(snapshots.map(async (snapshot, offset) => {
          const record = read(snapshot);
          const { staffId, name, department } = peoplePage[offset];
          if (!nhisDeferralInScope(record, range) || record.staffId !== staffId || record.calendarYear !== year) return null;
          let submittedAt = record.yearEnd.submittedAt;
          if (!submittedAt) {
            const history = await refs[offset].collection("history").where("action", "==", "yearEnd").get();
            const [last] = history.docs.map((doc) => doc.data()).sort((a, b) => b.revision - a.revision);
            if (last?.after?.yearEnd?.choice === "defer_requested") submittedAt = last.timestamp;
          }
          return { name, department, deferral: record.deferral, requestedDate: Number.isFinite(Date.parse(submittedAt)) ? today(submittedAt) : "" };
        }));
        entries.push(...page.filter(Boolean));
      }
      if (range === "selected" && entries.length !== staffIds.length) fail(409, "유예 희망 대상이 변경되었습니다. 명단을 갱신해 주세요.");
      await assertClerk();
      return { year, entries };
    },

    async get(actor, input, readActiveStaff, timestamp = new Date().toISOString()) {
      const year = yearOf(input.calendarYear);
      const settings = read(await collection("settings").doc(String(year)).get());
      const window = settings && { ...settings, survey: hasNhisEarlySurvey(year) ? settings.survey ?? null : null };
      if (input.scope === undefined || input.scope === "self") {
        if (input.staffId !== undefined && input.staffId !== actor.staffId) fail(403, "본인 기록만 조회할 수 있습니다.");
        const record = read(await recordRef(year, actor.staffId).get());
        const item = safe(record, year);
        if (item) item.evidenceState = await evidenceState((ref) => ref.get(), year, actor.staffId, record.evidence);
        const clerk = enabledGrant(read(await grantRef(actor.uid).get()), actor);
        return { item, window, today: today(timestamp), capabilities: {
          survey: windowOpen(window?.survey, timestamp) === true,
          yearEnd: windowOpen(window?.yearEnd, timestamp) === true && item?.ediState === "not_examined" && !item.deferral,
          cancelYearEnd: windowOpen(window?.yearEnd, timestamp) === true && item?.yearEnd?.choice === "defer_requested" && !item.deferral,
          management: health(actor) || clerk, health: health(actor), clerk,
          directDeferral: (health(actor) || clerk) && canDirectlyRegisterNhisDeferral(year, today(timestamp)),
        } };
      }
      if (input.scope === "grant") {
        if (!health(actor)) fail(403, "보건교사 권한이 필요합니다.");
        check(id(input.targetUid) && id(input.staffId));
        const grant = read(await grantRef(input.targetUid).get());
        const target = read(await db.collection("user_assignments").doc(getAssignmentId(input.targetUid)).get());
        if (grant?.staffId !== input.staffId && (target?.staffId !== input.staffId || target.uid !== input.targetUid)) {
          fail(404, "UID와 교직원 ID가 일치하는 연결을 찾지 못했습니다.");
        }
        return { grant: { revision: grant?.revision ?? 0, active: grant?.active === true && grant.staffId === input.staffId,
          canGrant: target?.active === true && target.uid === input.targetUid && target.staffId === input.staffId
            && target.schoolYear === CURRENT_SCHOOL_YEAR && target.semester === CURRENT_SEMESTER
            && target.roles?.includes("staff") === true } };
      }
      if (input.scope === "grantCandidates") {
        if (!health(actor)) fail(403, "보건교사 권한이 필요합니다.");
        const [directory, assignments, grants] = await Promise.all([
          readActiveStaff(),
          db.collection("user_assignments").where("schoolYear", "==", CURRENT_SCHOOL_YEAR).get(),
          collection("grants").where("active", "==", true).get(),
        ]);
        const active = activeAssignments(assignments);
        const people = new Map();
        for (const person of directory) {
          if (!id(person.staffId) || people.has(person.staffId)) fail(503, "교직원 명단의 ID를 확인해 주세요.");
          people.set(person.staffId, person);
        }
        const rows = [...people.values()].filter((person) => person.employmentStatus === "재직").map((person) => {
          const linked = active.filter((row) => row.staffId === person.staffId);
          const [entry] = linked;
          const canGrant = linked.length === 1 && entry.uid !== actor.uid && id(entry.uid)
            && entry.key === getAssignmentId(entry.uid) && entry.roles?.includes("staff") === true;
          return { staffId: person.staffId, name: person.name, department: person.department, position: person.position,
            targetUid: canGrant ? entry.uid : null, canGrant,
            reason: linked.length > 1 ? "중복 연결" : canGrant ? "" : "유효한 교직원 계정 연결 없음" };
        });
        const assigned = grants.docs.map((doc) => doc.data()).filter((grant) => id(grant.uid) && id(grant.staffId))
          .map((grant) => {
            const person = active.find((entry) => entry.key === getAssignmentId(grant.uid) && entry.uid === grant.uid);
            return { staffId: grant.staffId, targetUid: grant.uid, revision: grant.revision,
              name: people.get(grant.staffId)?.name ?? grant.staffId, active: true,
              effective: Boolean(person && enabledGrant(grant, { ...person, roles: person.roles ?? [] })) };
          });
        return { items: rows, assigned };
      }
      check(["management", "rounds", "evidence", "ediComparison"].includes(input.scope) && (input.after === undefined || id(input.after)));
      if (!manager(actor, read(await grantRef(actor.uid).get()))) fail(403, "공단검진 관리 권한이 필요합니다.");
      if (input.scope === "ediComparison") {
        check(yearDate(input.asOf, year) && input.asOf <= today(timestamp));
        const active = (await readActiveStaff()).filter((person) => person.employmentStatus === "재직");
        check(active.every((person) => id(person.staffId)) && new Set(active.map((person) => person.staffId)).size === active.length);
        const counts = { newlyExamined: 0, stillNotExamined: 0, newlyNotEligible: 0, notConfirmed: 0 };
        for (let i = 0; i < active.length; i += 100) {
          const docs = await db.getAll(...active.slice(i, i + 100)
            .map(({ staffId }) => recordRef(year, staffId).collection("ediRounds").doc(input.asOf)));
          for (const doc of docs) {
            const record = read(doc);
            if (!record) { counts.notConfirmed++; continue; }
            const state = record.latestCorrection?.state ?? record.state;
            if (state === "examined" && record.previous?.state !== "examined") counts.newlyExamined++;
            if (state === "not_examined" && record.previous?.state === "not_examined") counts.stillNotExamined++;
            if (state === "not_eligible" && record.previous?.state !== "not_eligible") counts.newlyNotEligible++;
          }
        }
        return { counts };
      }
      if (input.scope === "evidence") {
        if (!health(actor)) fail(403, "보건교사 권한이 필요합니다.");
        check(id(input.staffId));
        const item = read(await recordRef(year, input.staffId).get());
        return { evidenceState: await evidenceState((ref) => ref.get(), year, input.staffId, item?.evidence) };
      }
      if (input.scope === "rounds") {
        check(id(input.staffId) && (input.after === undefined || date(input.after)));
        const query = collection("records").doc(`${year}_${input.staffId}`).collection("ediRounds").orderBy("asOf", "desc");
        const items = (await (input.after ? query.startAfter(input.after) : query).limit(101).get()).docs;
        return { items: items.slice(0, 100).map((doc) => doc.data()), next: items.length > 100 ? items[99].id : null };
      }
      const directory = await readActiveStaff();
      const ids = new Set();
      for (const person of directory) {
        if (!id(person.staffId) || ids.has(person.staffId)) fail(503, "교직원 명단의 ID를 확인해 주세요.");
        ids.add(person.staffId);
      }
      const page = directory.filter((item) => item.employmentStatus === "재직"
        && (input.after === undefined || item.staffId > input.after))
        .sort((a, b) => a.staffId < b.staffId ? -1 : 1).slice(0, 101);
      const selected = page.slice(0, 100);
      const snapshots = selected.length ? await db.getAll(...selected.map(({ staffId }) => recordRef(year, staffId))) : [];
      const records = snapshots.map(read);
      const legacy = records.flatMap((row, index) => row?.edi?.asOf && !row.edi.updatedAt
        ? [{ index, ref: recordRef(year, selected[index].staffId).collection("ediRounds").doc(row.edi.asOf) }] : []);
      const rounds = legacy.length ? await db.getAll(...legacy.map(({ ref }) => ref)) : [];
      const ediTimes = new Map(legacy.map(({ index }, offset) => {
        const round = read(rounds[offset]);
        return [index, round?.latestCorrection?.timestamp || round?.timestamp || null];
      }));
      return { items: selected.map(({ staffId, name, department, position }, index) => ({
        ...safe(records[index] ?? { staffId, calendarYear: year, revision: 0 }, year), name, department, position,
        ...(health(actor) && year === 2026 ? { manualFollowup: records[index]?.manualFollowup ?? null } : {}),
        ediUpdatedAt: records[index]?.edi?.updatedAt || ediTimes.get(index) || null,
        handlerName: directory.find((person) => person.staffId === records[index]?.deferral?.handledByStaffId)?.name || null,
      })), window, next: page.length > 100 ? selected.at(-1).staffId : null };
    },

    async change(actor, input, timestamp, validateStaff) {
      const { action, requestId, expectedRevision, values } = input;
      check(id(requestId) && Number.isSafeInteger(expectedRevision) && expectedRevision >= 0
        && values && typeof values === "object" && !Array.isArray(values));
      const grantAction = ["grant", "revoke"].includes(action);
      const settings = action === "settings";
      const direct = ["registerDeferral", "cancelDirectDeferral"].includes(action);
      const followup = action === "manualFollowup";
      const self = ["survey", "yearEnd"].includes(action);
      check(grantAction || settings || self || direct || followup || ["edi", "ediCorrect", "ediImport", "deferral", "evidence"].includes(action));
      const fields = { grant: ["confirmed"], revoke: ["confirmed"], settings: ["survey", "yearEnd"],
        survey: ["eligibility", "plan", "month", "plannedDate"], yearEnd: ["choice", "plannedDate"], edi: ["asOf", "state"],
        ediCorrect: ["asOf", "state"], ediImport: ["asOf", "state", "received", "printed", "confirmedCorrection"],
        deferral: ["state", "processedDate"], evidence: ["submissionId"],
        registerDeferral: ["confirmed", "replaceExisting"], cancelDirectDeferral: ["confirmed"],
        manualFollowup: ["confirmed", "kind", "date"] };
      check(Object.keys(values).every((key) => fields[action].includes(key)));
      const year = grantAction ? null : yearOf(input.calendarYear);
      const staffId = self ? actor.staffId : input.staffId;
      if (self && input.staffId !== undefined && input.staffId !== actor.staffId) fail(403, "본인 기록만 응답할 수 있습니다.");
      if ((grantAction || settings || action === "evidence") && !health(actor)) fail(403, "보건교사 권한이 필요합니다.");
      if (!hasNhisEarlySurvey(year) && (action === "survey" || settings && Object.hasOwn(values, "survey"))) {
        fail(409, "2026년 연초 조사는 실시하지 않습니다.");
      }
      if (direct) {
        if (!canDirectlyRegisterNhisDeferral(year, today(timestamp))) fail(403, "유예 희망 직접 등록·정정은 2026년 운영 기간에만 가능합니다.");
        check(values.confirmed === true && (action !== "registerDeferral" || typeof values.replaceExisting === "boolean"));
      }
      if (followup) {
        if (!health(actor) || !canDirectlyRegisterNhisDeferral(year, today(timestamp))) fail(403, "보건교사만 2026년 운영 기간에 개별 확인 내용을 변경할 수 있습니다.");
        check(values.confirmed === true && oneOf(values.kind, ["planned", "completed_reported", "cancel"])
          && (values.date == null || (values.kind !== "cancel" && yearDate(values.date, year)
            && (values.kind !== "completed_reported" || values.date <= today(timestamp)))));
      }
      if (action === "evidence" && environment === "production") fail(409, "확인서 유형 검증 전에는 기존 확인서를 연결할 수 없습니다.");
      const importing = action === "ediImport";
      const edi = importing || ["edi", "ediCorrect"].includes(action);
      const canWrite = (grant) => edi || direct ? manager(actor, grant) : enabledGrant(grant, actor);
      const ediActorRole = health(actor) ? "health_teacher" : "edi_clerk";
      if (importing) {
        check(date(values.received) && date(values.printed));
        const dateError = nhisEdiDocumentDateError(values, year, today(timestamp));
        if (dateError) fail(400, dateError);
        check(yearDate(values.asOf, year) && values.asOf <= values.printed && values.received <= values.printed
          && typeof values.confirmedCorrection === "boolean" && oneOf(values.state, ["examined", "not_examined", "not_eligible"]));
      }
      if (edi || direct || action === "deferral") {
        const grant = read(await grantRef(actor.uid).get());
        if (!canWrite(grant)) fail(403, "EDI 처리 권한이 필요합니다.");
      }
      if (grantAction) check(values.confirmed === true && id(input.targetUid) && input.targetUid !== actor.uid && id(staffId));
      if (!grantAction && !settings) check(id(staffId));
      if (edi || direct || followup || ["grant", "deferral", "evidence"].includes(action)) await validateStaff(staffId);
      const ref = grantAction ? grantRef(input.targetUid) : settings ? collection("settings").doc(String(year))
        : collection("records").doc(`${year}_${staffId}`);
      const fingerprint = JSON.stringify([action, staffId ?? null, expectedRevision, Object.keys(values).sort().map((key) => [key, values[key]])]);
      return db.runTransaction(async (tx) => {
        if (edi || direct || action === "deferral") {
          const grant = read(await tx.get(grantRef(actor.uid)));
          if (!canWrite(grant)) fail(403, "EDI 처리 권한이 필요합니다.");
        }
        const receiptId = importing
          ? `edi-pdf.${values.asOf}.${values.received}.${values.printed}.${values.state}`
          : `${actor.uid}.${requestId}`;
        const receipt = ref.collection("requests").doc(receiptId);
        const prior = read(await tx.get(receipt));
        if (prior) {
          if (!importing && prior.fingerprint !== fingerprint) fail(409, "이미 사용한 요청 번호입니다.");
          return { revision: prior.revision, duplicate: true };
        }
        const current = read(await tx.get(ref)) || {};
        if (importing && current.edi?.asOf > values.received) fail(409, "PDF가 최근 확인 기록보다 이전 자료입니다.");
        if (importing && current.edi?.asOf === values.asOf && current.edi.state === values.state) {
          return { revision: current.revision, duplicate: true };
        }
        if ((current.revision || 0) !== expectedRevision) fail(409, "다른 변경이 저장되었습니다. 새로고침해 주세요.");
        let change;
        if (grantAction) {
          const assignmentId = getAssignmentId(input.targetUid);
          if (action === "grant") {
            const matches = activeAssignments(await tx.get(assignmentsFor(staffId)));
            const [assignment] = matches;
            if (matches.length !== 1 || assignment.key !== assignmentId || assignment.uid !== input.targetUid
              || !assignment.roles?.includes("staff")) fail(403, "위임 대상의 현재 교직원 연결을 확인해 주세요.");
          } else if (current.staffId !== staffId || current.uid !== input.targetUid) fail(404, "위임 기록을 찾을 수 없습니다.");
          change = { uid: input.targetUid, staffId, assignmentId, active: action === "grant" };
        } else if (settings) {
          check(Object.keys(values).length > 0);
          for (const period of Object.values(values)) {
            check(period === null || (typeof period === "object" && !Array.isArray(period)
              && Object.keys(period).every((key) => ["start", "end"].includes(key))
              && yearDate(period.start, year) && yearDate(period.end, year) && period.start <= period.end));
          }
          const updated = { ...current, ...values };
          if (hasNhisEarlySurvey(year) && updated.survey && updated.yearEnd) check(updated.survey.end < updated.yearEnd.start);
          change = values;
        } else if (self) {
          const periods = read(await tx.get(collection("settings").doc(String(year))));
          if (!windowOpen(periods?.[action], timestamp)) fail(409, "현재 응답 기간이 아닙니다.");
          if (action === "survey") {
            check(oneOf(values.eligibility, ["eligible", "not_eligible", "unsure"])
              && oneOf(values.plan, ["nhis", "combined", "already_examined", "undecided"])
              && (values.month == null || Number.isInteger(values.month) && values.month >= 1 && values.month <= 12)
              && (values.plannedDate == null || (["nhis", "combined"].includes(values.plan)
                && yearDate(values.plannedDate, year) && values.plannedDate >= today(timestamp)
                && (values.month == null || Number(values.plannedDate.slice(5, 7)) === values.month))));
            change = { survey: { eligibility: values.eligibility, plan: values.plan, month: values.month ?? null,
              plannedDate: values.plannedDate ?? null } };
          } else {
            check(oneOf(values.choice, ["defer_requested", "cancel_deferral"]) && values.plannedDate == null);
            if (current.deferral) fail(409, "EDI 처리가 시작된 신청은 변경할 수 없습니다.");
            if (values.choice === "cancel_deferral") {
              if (current.yearEnd?.choice !== "defer_requested") fail(409, "취소할 유예 희망 신청이 없습니다.");
              change = { yearEnd: current.yearEnd.previousResponse ?? null };
            } else {
              if (current.edi?.state !== "not_examined") fail(409, "공단 미수검으로 확인된 교직원만 제출할 수 있습니다.");
              if (current.yearEnd?.choice === "defer_requested") fail(409, "이미 유예 희망을 제출했습니다.");
              change = { yearEnd: { choice: "defer_requested", plannedDate: null, submittedAt: timestamp,
                source: "self", previousResponse: current.yearEnd ?? null } };
            }
          }
        } else if (followup) {
          if (values.kind === "cancel" && !current.manualFollowup) fail(409, "취소할 개별 확인 기록이 없습니다.");
          change = { manualFollowup: values.kind === "cancel" ? null : {
            kind: values.kind, plannedDate: values.kind === "planned" ? values.date ?? null : null,
            examinedDate: values.kind === "completed_reported" ? values.date ?? null : null,
            source: "staff_reported", recordedByStaffId: actor.staffId, recordedAt: timestamp,
          } };
        } else if (direct) {
          if (current.deferral) fail(409, "EDI 처리가 시작된 신청은 직접 등록으로 변경하거나 취소할 수 없습니다.");
          if (action === "cancelDirectDeferral") {
            if (current.yearEnd?.source !== "staff_recorded") fail(409, "담당자가 직접 등록한 신청만 취소할 수 있습니다.");
            change = { yearEnd: current.yearEnd.previousResponse ?? null };
          } else {
            if (current.yearEnd?.choice === "defer_requested") fail(409, "이미 유예 신청 희망이 등록되어 있습니다.");
            if (current.yearEnd && !values.replaceExisting) fail(409, "기존 본인 응답을 확인하고 정정에 동의해 주세요.");
            change = { yearEnd: { choice: "defer_requested", plannedDate: null, submittedAt: timestamp, source: "staff_recorded",
              registeredByStaffId: actor.staffId, registeredByRole: ediActorRole, previousResponse: current.yearEnd ?? null } };
          }
        } else if (edi) {
          const { asOf, state } = values;
          check(yearDate(asOf, year) && asOf <= today(timestamp) && oneOf(state, ["not_examined", "examined", "not_eligible"]));
          if (current.edi?.asOf > asOf) fail(409, "최근 확인보다 이전 회차입니다.");
          const round = ref.collection("ediRounds").doc(asOf);
          const existingRound = read(await tx.get(round));
          if (action === "ediCorrect" || (importing && values.confirmedCorrection)) {
            if (!existingRound || current.edi?.asOf !== asOf || current.edi.state === state) {
              fail(409, "현재 기준일의 기존 EDI 상태와 다른 값만 정정할 수 있습니다.");
            }
          } else if (existingRound) fail(409, "같은 기준일의 EDI 확인이 이미 기록되었습니다.");
          change = { edi: { asOf, state } };
          const event = { previous: current.edi ?? null, ...change.edi, action, actor: actor.staffId, actorRole: ediActorRole, timestamp,
            ...(importing ? { source: { type: "edi_pdf", received: values.received, printed: values.printed } } : {}) };
          if (existingRound) {
            tx.set(round, { ...existingRound, latestCorrection: event });
            tx.create(round.collection("corrections").doc(String(expectedRevision + 1)), event);
          } else tx.create(round, event);
        } else if (action === "deferral") {
          const from = current.deferral?.state ?? "unprocessed";
          check(current.yearEnd?.choice === "defer_requested");
          check((from === "unprocessed" && values.state === "processing") ||
            (from === "processing" && oneOf(values.state, ["edi_processed", "closed_unprocessed"])));
          if (values.state === "edi_processed") check(yearDate(values.processedDate, year) && values.processedDate <= today(timestamp));
          change = { deferral: { state: values.state, processedDate: values.state === "edi_processed" ? values.processedDate : null,
            handledByStaffId: actor.staffId, handledAt: timestamp } };
        } else {
          check(id(values.submissionId));
          let revision;
          try { revision = await verifiedEvidence(db, (source) => tx.get(source), year, staffId, values.submissionId); }
          catch (error) {
            if (error instanceof NhisError) fail(409, error.message);
            throw error;
          }
          change = { evidence: { submissionId: values.submissionId, approvalRevision: revision } };
        }
        const revision = expectedRevision + 1;
        const next = { ...current, ...change, ...(!settings && !grantAction ? { staffId, calendarYear: year } : {}),
          revision, updatedAt: timestamp };
        tx.set(ref, next);
        tx.create(ref.collection("history").doc(String(revision)), {
          action, actor: actor.staffId, timestamp, revision,
          ...(edi || direct || followup ? { actorRole: ediActorRole } : {}),
          ...(importing ? { source: { type: "edi_pdf", received: values.received, printed: values.printed } } : {}),
          before: Object.fromEntries(Object.keys(change).map((key) => [key, current[key] ?? null])), after: change,
        });
        tx.create(receipt, { revision, fingerprint });
        return { revision, duplicate: false };
      });
    },
  };
}

async function verifiedEvidence(db, get, year, staffId, submissionId) {
  check(id(submissionId));
  const statusRef = db.collection("staff_submission_status_qa").doc(`${staffId}_tb-screening-${year}`);
  const [evidenceSnap, statusSnap] = await Promise.all([
    get(db.collection("tb_certificate_submissions_qa").doc(submissionId)), get(statusRef),
  ]);
  const evidence = evidenceSnap.data();
  const audit = statusSnap.data();
  if (evidence?.reviewState === "invalid" && evidence.staffId === staffId
    && evidence.subjectStaffId === staffId && evidence.schoolYear === year) fail(422, "무효 증빙입니다.");
  const fileId = evidence?.fileId || evidence?.evidenceFiles?.[0]?.fileId;
  const revision = audit?.revision;
  if (!Number.isSafeInteger(revision) || revision < 1) fail(409, "유효한 증빙 확인 이력이 없습니다.");
  const approval = (await get(statusRef.collection("confirmationHistory").doc(String(revision)))).data();
  if (evidence?.environment !== "qa" || evidence.staffId !== staffId || evidence.subjectStaffId !== staffId
    || evidence.submissionId !== submissionId || evidence.schoolYear !== year || !date(evidence.checkupDate)
    || !evidence.checkupDate.startsWith(`${year}-`)
    || evidence.documentType !== "국민건강보험공단 발급 건강검진확인서" || evidence.reviewState !== "confirmed"
    || evidence.status !== "completed" || !id(fileId) || audit.staffId !== staffId || audit.schoolYear !== year
    || audit.discrepancy || audit.evidenceSubmissionId !== submissionId
    || approval?.action !== "confirm" || approval.schoolYear !== year || !id(approval.confirmedBy)
    || typeof approval.confirmedAt !== "string" || !Number.isFinite(Date.parse(approval.confirmedAt))
    || approval.confirmedBy !== evidence.reviewedBy || approval.confirmedAt !== evidence.reviewedAt
    || approval.evidenceSnapshot?.fileId !== fileId || approval.evidenceSubmissionId !== submissionId) {
    fail(409, "동일 교직원·연도의 공단 확인서와 유효한 승인 이력을 확인해 주세요.");
  }
  return revision;
}
