import { serverFirestoreResource } from "./firestoreResources.js";
import { runManualCprBatch, ManualCprError } from "./cprManualBatch.js";
import { trainingDriveConfig, resourceSecret, ResourcePolicyError, sendResourceError } from "./environmentResources.js";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { getFirebaseAdminAuth, getFirebaseAdminDb } from "./firebaseAdmin.js";
import { readJsonBody, readStaffDirectory, sendCors } from "./staffDirectory.js";
import { getTrainingSpreadsheetId, TARGET_HEADERS, TRAINING_HEADERS, TRAINING_RUNTIME_HEADERS, TRAINING_SHEETS, TrainingSourceNotReadyError } from "./trainingCenter.js";
import { resolveTrainingAccess } from "./trainingCenterAccess.js";
import { trainingCenterStore } from "./trainingCenterStore.js";
import { AttendanceConflictError, assertCompletedAttendanceLock, attachAttendanceFile, cancelAttendanceLock, finishAttendance, markAttendanceAppendStarted, reserveAttendance } from "./trainingAttendanceCoordinator.js";
import { applyAttendanceRecovery, inspectAttendanceRecovery, listAttendanceRecoveryCandidates, RecoveryConflictError } from "./trainingAttendanceRecovery.js";
import { activeSignature, attendanceEligibility, decodeInkSignature, finalSheetModel, issueQrChallenge, newSignatureId, parseTrainingSource, readQrChallenge, resolveEvents, resolveEventsByIds, sheetRows, SIGNATURE_HEADERS, truthy, validateTrainingInput, verifyQrChallenge } from "./trainingCenterPhase2.js";
import { makeTrainingRosterXlsx, trainingRosterPdfFilename, trainingRosterXlsxFilename } from "./trainingFinalSheet.js";
import { trainingRosterPdfRenderer } from "./trainingRosterPdf.js";
import { signatureStorageYear, SignatureStorageError } from "./trainingSignatureStorage.js";
import { recordRosterPdfVerification } from "./trainingSignatureLifecycle.js";
import { TRAINING_PHASE2_RESOURCES } from "./trainingCenterPhase2Resources.js";
import { requireTrainingEnvironment, TrainingDeploymentError } from "./trainingDeployment.js";
import { readCprProjection, reconcileCprTrainingStatus, saveCompletedCprGroupTraining } from "./cprTrainingStatus.js";
import { TrainingEventConflictError } from "./trainingEventStore.js";
import { trainingEventGroupStore, TrainingEventGroupConflictError } from "./trainingEventGroupStore.js";
import { TrainingSignatureConflictError } from "./trainingSignatureLedger.js";
import { listTrainingAttendanceStatuses, saveTrainingAttendanceStatus, TRAINING_ABSENCE_REASONS } from "./trainingAbsenceStatus.js";
import { selectTrainingTargets } from "../../common/trainingTargetSelection.js";

function bad(res, status, message, code = "") {
  return res.status(status).json({ ok: false, ...(code ? { code } : {}), message });
}

const ATTENDANCE_FAILURE_STAGES = new Set([
  "SIGNATURE_STORAGE_CONFIG", "SIGNATURE_STORAGE_SAVE", "SIGNATURE_STORAGE_READ", "SIGNATURE_STORAGE_DELETE",
  "ROSTER_BUILD", "ROSTER_SIGNATURE_FETCH", "ROSTER_TEMPLATE_FILL", "ROSTER_PDF_GENERATE", "ROSTER_PDF_AUDIT", "SHEET_APPEND", "LEDGER_WRITE", "LOCK_FINALIZE",
]);

function logAttendanceFailure(error, fallbackStage, eventCount) {
  const stage = ATTENDANCE_FAILURE_STAGES.has(error?.stage) ? error.stage : fallbackStage;
  const storageError = error instanceof SignatureStorageError;
  console.error(JSON.stringify({ event: "training_attendance_failure", stage,
    status: 0, code: storageError ? error.code : "",
    errorName: storageError ? "SignatureStorageError" :
      error instanceof TrainingSourceNotReadyError ? "TrainingSourceNotReadyError" : "Error", eventCount }));
  return stage;
}

function param(value) {
  return typeof value === "string" && value.length <= 120 ? value.trim() : "";
}

function publicFinalModel(model) {
  return { event: model.event, counts: model.counts, rows: model.rows.map(({ fileId, ...row }) => ({ ...row, hasSignatureImage: Boolean(fileId) })) };
}

function canManageTraining(access, event) {
  return access.isAdmin || (access.isTrainingAdmin && event?.ownerStaffId === access.assignment.staffId);
}

function denyUnownedTraining(res, access, event) {
  return canManageTraining(access, event) ? null : bad(res, 403, "본인이 생성한 교육만 관리할 수 있습니다.");
}

function validateTarget(input, source, directory) {
  const eventId = param(input?.eventId);
  const staffId = param(input?.staffId);
  if (!eventId || !staffId || !source.trainings.some((row) => row.eventId === eventId) || directory.filter((row) => row.staffId === staffId && row.employmentStatus === "재직").length !== 1) {
    throw new RangeError("교육 또는 재직 교직원 정보를 확인해 주세요.");
  }
  const state = input?.targetStatus;
  if (!["대상", "비대상", "제외"].includes(state)) throw new RangeError("대상 상태를 확인해 주세요.");
  const reason = String(input?.excludedReason || "").normalize("NFKC").trim();
  if (state === "제외" && !reason) throw new RangeError("제외 사유를 입력해 주세요.");
  return { eventId, "교직원ID": staffId, "대상상태": state, "필수여부": state === "대상" && input?.required === true ? "Y" : "N",
    "제외여부": state === "제외" ? "Y" : "N", "제외사유": reason.slice(0, 200) };
}

function targetRevision(rows) {
  const stable = rows.map((row) => Object.fromEntries(TARGET_HEADERS.map((header) => [header, row[header] || ""])))
    .sort((a, b) => a["교직원ID"].localeCompare(b["교직원ID"]));
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}

function managedTargetSnapshot(directory, currentRows, selection, details, timestamp) {
  const selected = selectTrainingTargets(directory, selection);
  if (!Array.isArray(details) || details.length > 500) throw new RangeError("개별 예외 설정을 확인해 주세요.");
  const currentById = new Map(currentRows.map((row) => [row["교직원ID"], row]));
  const activeById = new Map(directory.filter((person) => person.employmentStatus === "재직").map((person) => [person.staffId, person]));
  const selectedIds = new Set(selected.members.map((person) => person.staffId));
  const detailById = new Map();
  for (const detail of details) {
    const staffId = detail?.staffId;
    if (!activeById.has(staffId) || detailById.has(staffId) || !["대상", "비대상", "제외"].includes(detail?.targetStatus) ||
      (detail.targetStatus === "대상") !== selectedIds.has(staffId) || typeof detail.required !== "boolean" ||
      typeof detail.excludedReason !== "string" || detail.excludedReason.length > 200 ||
      (detail.targetStatus === "제외" && !detail.excludedReason.normalize("NFKC").trim())) {
      throw new RangeError("개별 예외 설정을 확인해 주세요.");
    }
    detailById.set(staffId, detail);
  }
  const members = selected.members.map((person) => {
    const previous = currentById.get(person.staffId);
    const detail = detailById.get(person.staffId);
    return { ...person, required: detail?.required ?? (previous && ["대상", "교육 대상"].includes(previous["대상상태"])
      ? previous["필수여부"] === "Y" : true) };
  });
  for (const row of currentRows) {
    const staffId = row["교직원ID"];
    if (selectedIds.has(staffId) || detailById.has(staffId) ||
      (row["대상상태"] !== "제외" && row["제외여부"] !== "Y")) continue;
    const person = activeById.get(staffId);
    members.push({ staffId, name: row.snapshotName || person?.name || "", department: row.snapshotDepartment || person?.department || "",
      position: row.snapshotPosition || person?.position || "", targetStatus: "제외", required: false, excludedReason: row["제외사유"] || "" });
  }
  for (const detail of details) {
    if (detail.targetStatus !== "제외") continue;
    const person = activeById.get(detail.staffId);
    members.push({ staffId: detail.staffId, name: person.name, department: person.department, position: person.position,
      targetStatus: "제외", required: false, excludedReason: detail.excludedReason.normalize("NFKC").trim() });
  }
  return { schemaVersion: 1, confirmedAt: timestamp, updatedAt: timestamp, selection: selected.selection, members };
}

function qrScope(query) {
  const eventId = param(query?.eventId);
  const eventGroupId = param(query?.eventGroupId);
  if (Boolean(eventId) === Boolean(eventGroupId) || (eventId && !/^[A-Za-z0-9_-]{3,120}$/.test(eventId)) || (eventGroupId && !/^[A-Za-z0-9_-]{3,120}$/.test(eventGroupId))) {
    throw new RangeError("QR 교육 식별자를 확인해 주세요.");
  }
  return { eventId, eventGroupId };
}

async function loadAttendanceContext({ scope, challenge, qrSecret, timestamp, store, groups }) {
  if (typeof challenge === "string" && /^msg_[a-f0-9-]{72}$/.test(challenge)) {
    if (!scope.eventId || scope.eventGroupId) return null;
    const source = parseTrainingSource(await store.readSource(scope.eventId));
    const events = resolveEvents(source, scope);
    if (!events.length || !await store.events.messengerLink(scope.eventId, { token: challenge, now: timestamp })) return null;
    return { source, events, group: null };
  }
  const payload = readQrChallenge(challenge, { secret: qrSecret, now: timestamp });
  if (!payload || payload.eventId !== scope.eventId || payload.eventGroupId !== scope.eventGroupId) return null;
  if (payload.groupRevision !== undefined || payload.groupDigest !== undefined) {
    const group = await groups.getGroup(scope.eventGroupId);
    if (!group || !verifyQrChallenge(challenge, { ...scope, groupRevision: group.revision, groupDigest: group.digest,
      secret: qrSecret, now: timestamp })) throw new TrainingEventGroupConflictError("묶음 구성이 변경되었습니다. 새 QR을 사용해 주세요.");
    if (!group.ready) throw new TrainingEventGroupConflictError("묶음 교육 참여 승인을 확인해 주세요.");
    const source = parseTrainingSource(await store.readSourceForEvents(group.eventIds));
    const events = resolveEventsByIds(source, group.eventIds);
    if (events.length !== group.eventIds.length || (!group.lockedAt && events.some((event) =>
      group.approvals.find((item) => item.eventId === event.eventId)?.ownerStaffId !== event.ownerStaffId))) {
      throw new TrainingEventGroupConflictError("교육 담당자 또는 묶음 구성이 변경되었습니다.");
    }
    return { source, events, group };
  }
  if (!verifyQrChallenge(challenge, { ...scope, secret: qrSecret, now: timestamp })) return null;
  const source = parseTrainingSource(await store.readSource(scope.eventId));
  return { source, events: resolveEvents(source, scope), group: null };
}

function createSignatureRecord(event, staffId, { fileId = "", method = "qr", actor = "", reason = "", now = new Date() } = {}) {
  const iso = now.toISOString();
  return { signatureId: newSignatureId(), eventId: event.eventId, eventGroupId: event.eventGroupId,
    "교직원ID": staffId, "서명일시": iso, "출석방식": method, "서명파일ID": fileId,
    "상태": "완료", "취소여부": "N", "취소사유": reason, "정정자": actor,
    "정정일시": actor ? iso : "", createdAt: iso };
}

export function createTrainingPhase2Handler({ auth = getFirebaseAdminAuth, db = getFirebaseAdminDb, directory = readStaffDirectory,
  store = trainingCenterStore, groups = trainingEventGroupStore, rosterPdf = trainingRosterPdfRenderer,
  saveCprGroupStatus = saveCompletedCprGroupTraining,
  reconcileCprStatus = reconcileCprTrainingStatus,
  secret = () => resourceSecret("qr"), now = () => new Date() } = {}) {
  return async function handleTrainingPhase2(req, res) {
    sendCors(res, "GET, POST, OPTIONS");
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method === "OPTIONS") return res.status(200).end();
    if (!["GET", "POST"].includes(req.method)) return bad(res, 405, "지원하지 않는 요청입니다.");
    const resource = req.query?.resource;
    if (!TRAINING_PHASE2_RESOURCES.has(resource)) return bad(res, 400, "교육 요청 종류가 올바르지 않습니다.");
    try {
      getTrainingSpreadsheetId();
      if (store === trainingCenterStore) {
        if (["training-qr", "training-group-qr", "training-attendance-check", "training-attendance-submit"].includes(resource)) secret();
        if (["training-signature-storage-bootstrap", "training-attendance-submit", "training-attendance-recovery-apply"].includes(resource) ||
            (resource === "training-final-sheet" && ["pdf", "xlsx"].includes(req.query?.download))) trainingDriveConfig();
      }
      const manualDb = resource.startsWith("training-manual-cpr-") ? db() : null;
      if (manualDb) serverFirestoreResource(manualDb,"statuses");
      const access = await resolveTrainingAccess(req, { auth, db: manualDb ? () => manualDb : db, directory });
      if (!access.ok) return bad(res, access.status, access.message);
      const adminOnly = !["training-attendance-check", "training-attendance-submit"].includes(resource);
      if (adminOnly && !access.isAdmin && !access.isTrainingAdmin) return bad(res, 403, "교육 관리자 권한이 없습니다.");
      const topLevelOnly = resource === "training-runtime-preflight" || resource === "training-signature-storage-bootstrap" ||
        resource.startsWith("training-attendance-recovery-") || resource.startsWith("training-manual-cpr-");
      if (topLevelOnly && !access.isAdmin) return bad(res, 403, "보건교사 또는 최상위 관리자 권한이 필요합니다.");
      if (req.method === "POST" || resource.startsWith("training-attendance-recovery-") ||
        (resource === "training-final-sheet" && req.query?.download === "pdf")) requireTrainingEnvironment();
      if (resource === "training-runtime-preflight") {
        if (req.method !== "GET") return bad(res, 405, "지원하지 않는 요청입니다.");
        const qrSecret = secret();
        const qrSecretConfigured = Boolean(qrSecret);
        const qrSecretValid = qrSecretConfigured && Buffer.byteLength(qrSecret, "utf8") >= 32;
        const signatureStorageConfigured = store.signatureStorageConfigured === true;
        const storage = signatureStorageConfigured ? await store.inspectSignatureStorage() :
          { authReady: false, rootReady: false, rootPrivate: false, readReady: false, needsBootstrap: false, writeReady: null };
        const checks = {
          qrSecretConfigured, qrSecretValid, signatureStorageConfigured,
          signatureDriveAuthReady: storage.authReady === true,
          signatureDriveRootReady: storage.rootReady === true,
          signatureDriveRootPrivate: storage.rootPrivate === true,
          signatureStorageReadReady: storage.readReady === true,
          signatureSheetReady: await store.isSignatureSheetReady(), firebaseAdminReady: true,
        };
        return res.status(200).json({ ok: Object.values(checks).every(Boolean), needsBootstrap: storage.needsBootstrap === true, checks });
      }
      if (resource === "training-signature-storage-bootstrap") {
        if (req.method !== "POST") return bad(res, 405, "지원하지 않는 요청입니다.");
        const result = await store.bootstrapSignatureStorage();
        return res.status(200).json({ ok: true, created: result.created === true });
      }

      const body = req.method === "POST" ? await readJsonBody(req, { maxBytes: 400000 }) : null;
      const eventId = param(req.query?.eventId || body?.eventId);

      if (resource === "training-group-candidates" && req.method === "GET") {
        const rows = sheetRows((await store.readBase()).trainings, TRAINING_RUNTIME_HEADERS)
          .filter((row) => row.eventId && row.ownerStaffId && truthy(row["사용여부"]));
        const names = new Map(access.directory.map((person) => [person.staffId, person.name]));
        return res.status(200).json({ ok: true, items: rows.map((row) => ({ eventId: row.eventId, title: row["교육명"],
          date: row["일자"], department: row["담당부서"], ownerStaffId: row.ownerStaffId,
          ownerName: names.get(row.ownerStaffId) || row["담당자"] || "담당자 미확인" })) });
      }

      if (resource === "training-group-list" && req.method === "GET") {
        const rows = sheetRows((await store.readBase()).trainings, TRAINING_RUNTIME_HEADERS).filter((row) => row.eventId);
        const byId = new Map(rows.map((row) => [row.eventId, row]));
        const names = new Map(access.directory.map((person) => [person.staffId, person.name]));
        const ownedEventIds = rows.filter((row) => row.ownerStaffId === access.assignment.staffId).map((row) => row.eventId);
        const visibleGroups = access.isAdmin ? await groups.listGroups() : await groups.listGroupsForActor(access.assignment.staffId, ownedEventIds);
        const items = visibleGroups.map((group) => ({ ...group,
          managerName: names.get(group.managerStaffId) || "담당자 미확인",
          canEdit: access.isAdmin || group.managerStaffId === access.assignment.staffId,
          canManageQr: access.isAdmin || group.managerStaffId === access.assignment.staffId,
          events: group.eventIds.map((id) => { const event = byId.get(id); const approval = group.approvals.find((item) => item.eventId === id);
            return { eventId: id, title: event?.["교육명"] || "교육 정보 없음", date: event?.["일자"] || "",
              department: event?.["담당부서"] || "", ownerStaffId: event?.ownerStaffId || approval?.ownerStaffId || "",
              ownerName: names.get(event?.ownerStaffId || approval?.ownerStaffId) || "담당자 미확인",
              approved: approval?.approved === true, canApprove: event?.ownerStaffId === access.assignment.staffId && approval?.approved !== true };
          }) }));
        return res.status(200).json({ ok: true, actorStaffId: access.assignment.staffId, items });
      }

      if (resource === "training-group-save" && req.method === "POST") {
        const rows = sheetRows((await store.readBase()).trainings, TRAINING_RUNTIME_HEADERS).filter((row) => row.eventId);
        const current = body?.groupId ? await groups.getGroup(param(body.groupId)) : null;
        const managerStaffId = access.isAdmin ? param(body?.managerStaffId) : access.assignment.staffId;
        if (!access.isAdmin && ((current && current.managerStaffId !== access.assignment.staffId) ||
          (!current && body?.managerStaffId && body.managerStaffId !== access.assignment.staffId))) return bad(res, 403, "지정된 묶음 관리자만 구성을 변경할 수 있습니다.");
        if (!access.directory.some((person) => person.staffId === managerStaffId && person.employmentStatus === "재직")) throw new RangeError("묶음 관리자를 확인해 주세요.");
        const input = { name: body?.name, eventIds: body?.eventIds, managerStaffId, actorUid: access.decoded.uid,
          actorStaffId: access.assignment.staffId, events: rows };
        const item = current
          ? await groups.updateGroup(current.groupId, { ...input, expectedRevision: Number(body?.revision) })
          : await groups.createGroup({ ...input, ...(body?.groupId ? { groupId: param(body.groupId) } : {}) });
        return res.status(200).json({ ok: true, item });
      }

      if (resource === "training-group-approve" && req.method === "POST") {
        const rows = sheetRows((await store.readBase()).trainings, TRAINING_RUNTIME_HEADERS).filter((row) => row.eventId);
        const item = await groups.approveEvent(param(body?.groupId), eventId, { actorStaffId: access.assignment.staffId, events: rows });
        return res.status(200).json({ ok: true, item });
      }

      if (resource === "training-owner-transfer" && req.method === "POST") {
        if (!access.isAdmin) return bad(res, 403, "보건교사 또는 최상위 관리자만 교육 담당자를 이관할 수 있습니다.");
        const nextOwner = param(body?.newOwnerStaffId);
        if (access.directory.filter((person) => person.staffId === nextOwner && person.employmentStatus === "재직").length !== 1) throw new RangeError("새 담당자를 확인해 주세요.");
        const item = await store.events.transferOwner(eventId, { expectedOwnerStaffId: param(body?.expectedOwnerStaffId), newOwnerStaffId: nextOwner,
          actorUid: access.decoded.uid, actorStaffId: access.assignment.staffId, reason: body?.reason });
        return res.status(200).json({ ok: true, item });
      }

      if (resource === "training-attendance-recovery-candidates" && req.method === "GET") {
        return res.status(200).json({ ok: true, ...await listAttendanceRecoveryCandidates({ db: access.db, now: now().getTime() }) });
      }

      if (["training-attendance-recovery-check", "training-attendance-recovery-apply"].includes(resource)) {
        const apply = resource === "training-attendance-recovery-apply";
        if (req.method !== (apply ? "POST" : "GET")) return bad(res, 405, "지원하지 않는 요청입니다.");
        const staffId = param(req.query?.staffId || body?.staffId);
        if (!eventId || !staffId) return bad(res, 400, "복구 대상 교육과 교직원ID가 필요합니다.");
        const args = { db: access.db, store, eventId, staffId, actor: access.assignment.staffId, now: now().getTime(),
          confirmedNoInflight: body?.confirmedNoInflight === true, reason: body?.reason };
        const result = await (apply ? applyAttendanceRecovery(args) : inspectAttendanceRecovery(args));
        if (apply && !result.recoverable) return bad(res, 409, "자동 복구할 수 없는 잠금입니다. 기록을 확인해 주세요.");
        return res.status(200).json({ ok: true, status: result.status, recoverable: result.recoverable,
          eventCount: result.eventIds.length, orphanFileCount: result.orphanFiles?.length || 0,
          orphanFiles: (result.orphanFiles || []).map(({ fileId, private: isPrivate }) => ({ fileId, private: isPrivate })),
          canReviewedRetry: result.canReviewedRetry === true, reviewedRelease: result.reviewedRelease === true });
      }

      if (resource.startsWith("training-manual-cpr-")) {
        if (req.method !== "POST") return bad(res,405,"지원하지 않는 요청입니다.");
        const events = await store.events.listEvents();
        const result = await runManualCprBatch({db:access.db, actor:access.assignment.staffId, directory:access.directory,
          input:body, commit:resource === "training-manual-cpr-commit", now:now(), events});
        return res.status(200).json(result);
      }

      if (resource === "training-admin-list" && req.method === "GET") {
        const base = await store.readBase();
        const items = sheetRows(base.trainings, TRAINING_RUNTIME_HEADERS).filter((row) => row.eventId && canManageTraining(access, row))
          .map(({ rowNumber, ...row }) => row);
        const eventIds = items.map((item) => item.eventId);
        const source = eventIds.length ? parseTrainingSource(await store.readSourceForEvents(eventIds, base)) : null;
        const summaries = Object.fromEntries(eventIds.map((id) => {
          const model = finalSheetModel(source, access.directory, id);
          return [id, { counts: model?.counts || { target: 0, signed: 0, excluded: 0 } }];
        }));
        return res.status(200).json({ ok: true, items, summaries });
      }
      if (resource === "training-admin-save" && req.method === "POST") {
        const base = await store.readBase();
        const rows = sheetRows(base.trainings, TRAINING_RUNTIME_HEADERS);
        const existing = rows.find((row) => row.eventId === body?.eventId);
        if (body?.eventId && !existing) return bad(res, 404, "수정할 교육을 찾을 수 없습니다.");
        if (existing?.registrationMode === "admin_offline_cpr_2026") return bad(res,409,"오프라인 일괄 등록 교육의 원본은 일반 교육 수정으로 변경할 수 없습니다.");
        if (existing) {
          const denied = denyUnownedTraining(res, access, existing);
          if (denied) return denied;
        }
        const ownerStaffId = existing ? existing.ownerStaffId : access.assignment.staffId;
        const ownedInput = { ...body, ownerStaffId };
        const input = !body?.eventId && store.events?.environment === "qa" ? { ...ownedInput, eventId: `QA-TR-${randomUUID()}` } : ownedInput;
        const values = validateTrainingInput(input, { existing });
        values.ownerStaffId = ownerStaffId;
        if (existing && (values.completionTaskId || "") !== (existing.completionTaskId || "")) {
          const recorded = parseTrainingSource(await store.readSource(existing.eventId));
          if (recorded.signatures.some((record) => record.eventId === existing.eventId)) return bad(res, 409, "출석 기록이 있는 교육의 이수 연계는 변경할 수 없습니다.");
        }
        if (!existing) {
          const targets = selectTrainingTargets(access.directory, body?.targetSelection);
          const reviewed = targets.members.map(({ staffId, name, position, department }) => ({ staffId, name, position, department }));
          if (JSON.stringify(body?.reviewedTargets) !== JSON.stringify(reviewed)) {
            throw new TrainingEventConflictError("대상자 명단이 변경되었습니다. 목록을 다시 확인한 뒤 생성해 주세요.");
          }
          values.targetSnapshot = { schemaVersion: 1, confirmedAt: now().toISOString(), selection: targets.selection,
            members: targets.members };
        }
        if (!existing && rows.some((row) => row.eventId === values.eventId)) return bad(res, 409, "교육 ID가 이미 존재합니다.");
        await store.saveEvent(values, existing, { uid: access.decoded.uid, staffId: access.assignment.staffId });
        return res.status(200).json({ ok: true, item: { ...values, targetSnapshot: undefined,
          ...(values.targetSnapshot ? { targetCount: values.targetSnapshot.members.length } : {}) } });
      }
      if (resource === "training-admin-directory" && req.method === "GET") {
        return res.status(200).json({ ok: true, items: access.directory.filter((row) => row.employmentStatus === "재직")
          .map(({ staffId, name, position, department, employmentStatus }) => ({ staffId, name, position, department, employmentStatus })) });
      }
      if (resource === "training-targets" && req.method === "GET") {
        if (!eventId) return bad(res, 400, "교육 ID가 필요합니다.");
        const base = await store.readBase();
        const trainings = sheetRows(base.trainings, TRAINING_RUNTIME_HEADERS);
        const training = trainings.find((row) => row.eventId === eventId);
        if (!training) return bad(res, 404, "교육을 찾을 수 없습니다.");
        const denied = denyUnownedTraining(res, access, training);
        if (denied) return denied;
        const header = base.targets[0] || [];
        const items = sheetRows(base.targets, TARGET_HEADERS).filter((row) => row.eventId === eventId).map(({ rowNumber, ...row }) => ({ ...row,
          ...Object.fromEntries(["snapshotName", "snapshotDepartment", "snapshotPosition"].filter((name) => header.includes(name))
            .map((name) => [name, base.targets[rowNumber - 1]?.[header.indexOf(name)] || ""])) }));
        return res.status(200).json({ ok: true, items, revision: targetRevision(items) });
      }
      if (resource === "training-targets-batch-save" && req.method === "POST") {
        if (store.events?.environment !== "qa") return bad(res, 403, "QA 교육 대상 관리에서만 사용할 수 있습니다.");
        const base = await store.readBase();
        const training = sheetRows(base.trainings, TRAINING_RUNTIME_HEADERS).find((row) => row.eventId === eventId);
        if (!training) return bad(res, 404, "교육을 찾을 수 없습니다.");
        if (training.registrationMode === "admin_offline_cpr_2026") return bad(res,409,"오프라인 확정 명부는 일반 대상자 편집으로 변경할 수 없습니다.");
        const denied = denyUnownedTraining(res, access, training);
        if (denied) return denied;
        const currentRows = sheetRows(base.targets, TARGET_HEADERS).filter((row) => row.eventId === eventId);
        if (body?.revision !== targetRevision(currentRows)) {
          throw new TrainingEventConflictError("교육 대상자 명단이 변경되었습니다. 다시 확인해 주세요.");
        }
        const reviewed = selectTrainingTargets(access.directory, body?.targetSelection).members
          .map(({ staffId, name, position, department }) => ({ staffId, name, position, department }));
        if (JSON.stringify(body?.reviewedTargets) !== JSON.stringify(reviewed)) {
          throw new TrainingEventConflictError("대상자 명단이 변경되었습니다. 다시 확인해 주세요.");
        }
        const existing = await store.events.getEvent(eventId);
        const snapshot = managedTargetSnapshot(access.directory, currentRows, body.targetSelection, body.targetDetails || [], now().toISOString());
        await store.saveTargetSnapshot(eventId, snapshot, existing?.targetSnapshot || null);
        return res.status(200).json({ ok: true, targetCount: reviewed.length });
      }
      if (resource === "training-target-save" && req.method === "POST") {
        const base = await store.readBase();
        const source = { trainings: sheetRows(base.trainings, TRAINING_RUNTIME_HEADERS), targets: sheetRows(base.targets, TARGET_HEADERS) };
        const training = source.trainings.find((row) => row.eventId === eventId);
        if (!training) return bad(res, 404, "교육을 찾을 수 없습니다.");
        if (training.registrationMode === "admin_offline_cpr_2026") return bad(res,409,"오프라인 확정 명부는 일반 대상자 편집으로 변경할 수 없습니다.");
        const denied = denyUnownedTraining(res, access, training);
        if (denied) return denied;
        if (store.events?.environment === "qa") return bad(res, 409, "QA 교육 대상은 일괄 설정에서 변경해 주세요.");
        const values = validateTarget(body, source, access.directory);
        const matches = source.targets.filter((row) => row.eventId === values.eventId && row["교직원ID"] === values["교직원ID"]);
        if (matches.length > 1) throw new TrainingSourceNotReadyError();
        const snapshotEvent = await store.events?.getEvent?.(eventId);
        if (snapshotEvent?.targetSnapshot?.schemaVersion === 1) {
          await store.saveSnapshotTarget(eventId, values, access.directory.find((person) => person.staffId === values["교직원ID"]));
        } else await store.saveRow(TRAINING_SHEETS.targets, TARGET_HEADERS, values, matches[0]?.rowNumber);
        return res.status(200).json({ ok: true, item: values });
      }
      if (resource === "training-group-qr" && req.method === "GET") {
        if (Buffer.byteLength(secret(), "utf8") < 32) throw new TrainingSourceNotReadyError();
        store.assertSignatureStorageConfigured();
        const storage = await store.inspectSignatureStorage();
        if (!storage.authReady || !storage.rootReady || !storage.rootPrivate || !storage.readReady) {
          return res.status(503).json({ ok: false, code: "training-signature-storage-not-ready", message: "서명 저장소 준비 상태를 확인해 주세요." });
        }
        const group = await groups.getGroup(param(req.query?.groupId));
        if (!group) return bad(res, 404, "묶음을 찾을 수 없습니다.");
        if (!access.isAdmin && group.managerStaffId !== access.assignment.staffId) return bad(res, 403, "지정된 묶음 관리자만 QR을 생성할 수 있습니다.");
        if (!group.ready) return bad(res, 409, "모든 교육 담당자의 참여 승인이 필요합니다.");
        const source = parseTrainingSource({ ...(await store.readBase()), signatures: [SIGNATURE_HEADERS] });
        const events = resolveEventsByIds(source, group.eventIds);
        if (events.length !== group.eventIds.length || (!group.lockedAt && events.some((event) =>
          group.approvals.find((item) => item.eventId === event.eventId)?.ownerStaffId !== event.ownerStaffId))) {
          return bad(res, 409, "교육 담당자 또는 묶음 구성이 변경되었습니다.");
        }
        const challenge = issueQrChallenge({ eventGroupId: group.groupId, groupRevision: group.revision,
          groupDigest: group.digest, secret: secret(), now: now().getTime() });
        const path = `/training/attendance/group/${encodeURIComponent(group.groupId)}`;
        return res.status(200).json({ ok: true, path: `${path}?challenge=${encodeURIComponent(challenge)}`,
          expiresAt: new Date(now().getTime() + 15 * 60 * 1000).toISOString(), eventCount: events.length,
          group: { groupId: group.groupId, name: group.name, revision: group.revision,
            events: events.map((event) => ({ eventId: event.eventId, title: event["교육명"] })) } });
      }
      if (resource === "training-messenger-link") {
        const action = req.method === "GET" ? "read" : body?.action;
        if (!/^[A-Za-z0-9_-]{3,120}$/.test(eventId) || !["read", "issue", "revoke"].includes(action)
            || (req.method === "POST" && action === "read")) throw new RangeError("교육과 링크 작업을 확인해 주세요.");
        const event = await store.events.getEvent(eventId);
        if (!event) return bad(res, 404, "교육을 찾을 수 없습니다.");
        const denied = denyUnownedTraining(res, access, event);
        if (denied) return denied;
        const link = await store.events.messengerLink(eventId, { action, now: now().getTime(),
          canManage: (candidate) => canManageTraining(access, candidate) });
        return res.status(200).json({ ok: true, link: link ? {
          path: `/training/attendance/${encodeURIComponent(eventId)}?challenge=${encodeURIComponent(link.token)}`,
          expiresAt: new Date(link.expiresAt).toISOString(),
        } : null });
      }
      if (resource === "training-qr" && req.method === "GET") {
        if (Buffer.byteLength(secret(), "utf8") < 32) throw new TrainingSourceNotReadyError();
        store.assertSignatureStorageConfigured();
        const storage = await store.inspectSignatureStorage();
        if (!storage.authReady || !storage.rootReady || !storage.rootPrivate || !storage.readReady) {
          return res.status(503).json({ ok: false,
            code: storage.needsBootstrap ? "training-signature-needs-bootstrap" : "training-signature-storage-not-ready",
            needsBootstrap: storage.needsBootstrap === true,
            message: storage.needsBootstrap ? "서명 저장소 초기화가 필요합니다." : "서명 저장소 준비 상태를 확인해 주세요." });
        }
        const scope = qrScope(req.query);
        const base = await store.readBase();
        const source = parseTrainingSource({ ...base, signatures: [SIGNATURE_HEADERS] });
        const events = resolveEvents(source, scope);
        if (!events.length) return bad(res, 404, "교육을 찾을 수 없습니다.");
        if (events.some((item) => !canManageTraining(access, item))) return bad(res, 403, "본인이 생성한 교육만 관리할 수 있습니다.");
        const challenge = issueQrChallenge({ ...scope, secret: secret(), now: now().getTime() });
        const path = scope.eventGroupId ? `/training/attendance/group/${encodeURIComponent(scope.eventGroupId)}` : `/training/attendance/${encodeURIComponent(scope.eventId)}`;
        return res.status(200).json({ ok: true, path: `${path}?challenge=${encodeURIComponent(challenge)}`, expiresAt: new Date(now().getTime() + 15 * 60 * 1000).toISOString(), eventCount: events.length });
      }
      if (resource === "training-attendance-check" && req.method === "GET") {
        if (Buffer.byteLength(secret(), "utf8") < 32) throw new TrainingSourceNotReadyError();
        const scope = qrScope(req.query);
        const context = await loadAttendanceContext({ scope, challenge: req.query?.challenge, qrSecret: secret(),
          timestamp: now().getTime(), store, groups });
        if (!context) return bad(res, 403, "QR 유효시간이 지났거나 링크가 올바르지 않습니다.");
        const { source, events } = context;
        if (!events.length) return bad(res, 404, "교육을 찾을 수 없습니다.");
        const eligibility = attendanceEligibility(source, events, access.assignment.staffId, now());
        return res.status(200).json({ ok: true, items: eligibility, canSubmit: eligibility.every((item) => item.eligible),
          ...(context.group ? { group: { groupId: context.group.groupId, name: context.group.name, revision: context.group.revision } } : {}) });
      }
      if (resource === "training-attendance-submit" && req.method === "POST") {
        if (Buffer.byteLength(secret(), "utf8") < 32) throw new TrainingSourceNotReadyError();
        store.assertSignatureStorageConfigured();
        const scope = qrScope(body);
        const context = await loadAttendanceContext({ scope, challenge: body?.challenge, qrSecret: secret(),
          timestamp: now().getTime(), store, groups });
        if (!context) return bad(res, 403, "QR 유효시간이 지났거나 링크가 올바르지 않습니다.");
        const bytes = decodeInkSignature(body?.signature);
        const { source, events } = context;
        if (!events.length) return bad(res, 404, "교육을 찾을 수 없습니다.");
        const eligibility = attendanceEligibility(source, events, access.assignment.staffId, now());
        if (eligibility.some((item) => !item.eligible)) return bad(res, 409, eligibility.find((item) => !item.eligible).reason);
        const reservation = await reserveAttendance(access.db, events.map((event) => event.eventId), access.assignment.staffId, now().getTime());
        let fileId = "";
        let records = [];
        let appendStarted = false;
        let groupAttemptStarted = false;
        let groupLockReconciled = !context.group;
        let stage = "SIGNATURE_STORAGE_READ";
        try {
          if (context.group) {
            stage = "GROUP_ATTENDANCE_BEGIN";
            await groups.beginAttendance(context.group.groupId, { revision: context.group.revision,
              digest: context.group.digest, requestId: reservation.requestId, actorStaffId: access.assignment.staffId });
            groupAttemptStarted = true;
          }
          let storageRequestId = reservation.originalRequestId;
          const priorFiles = [];
          for (const requestId of reservation.priorRequestIds) {
            const files = await store.listSignatureFilesByRequest(requestId,
              reservation.legacyYearLookup ? {} : { year: signatureStorageYear(reservation.originalCreatedAt) });
            if (files.some((file) => file.private !== true)) throw new SignatureStorageError("SIGNATURE_STORAGE_READ", { code: "PUBLIC_PERMISSION" });
            priorFiles.push(...files.map((file) => ({ requestId, fileId: file.id })));
          }
          if (priorFiles.length > 1) throw new SignatureStorageError("SIGNATURE_STORAGE_READ", { code: "DUPLICATE_OBJECT" });
          if (priorFiles.length === 1) {
            storageRequestId = priorFiles[0].requestId;
            decodeInkSignature(`data:image/png;base64,${(await store.downloadSignature(priorFiles[0].fileId)).toString("base64")}`);
            fileId = priorFiles[0].fileId;
          } else {
            stage = "SIGNATURE_STORAGE_SAVE";
            fileId = await store.uploadSignature(bytes, events[0].eventId, new Date(reservation.originalCreatedAt), storageRequestId);
          }
          stage = "LOCK_FINALIZE";
          await attachAttendanceFile(reservation, fileId, now().getTime(), storageRequestId);
          records = events.map((event) => createSignatureRecord({ ...event,
            eventGroupId: context.group?.groupId || event.eventGroupId }, access.assignment.staffId, { fileId, now: now() }));
          stage = store.usesFirestoreSignatureLedger ? "LEDGER_WRITE" : "SHEET_APPEND";
          await markAttendanceAppendStarted(reservation, now().getTime());
          appendStarted = true;
          await store.appendSignatures(records);
          if (context.group) {
            stage = "GROUP_ATTENDANCE_COMPLETE";
            try {
              await groups.completeAttendance(context.group.groupId, { requestId: reservation.requestId });
              groupLockReconciled = true;
            } catch (error) { logAttendanceFailure(error, stage, events.length); }
          }
        } catch (error) {
          const failureCategory = logAttendanceFailure(error, stage, events.length);
          let committed = false;
          let certain = !records.length;
          if (records.length) {
            try {
              const latest = parseTrainingSource(await store.readSource());
              const found = records.filter((record) => latest.signatures.some((row) => row.signatureId === record.signatureId));
              committed = found.length === records.length;
              certain = committed || (found.length === 0 && (!appendStarted || store.usesFirestoreSignatureLedger));
            } catch { certain = false; }
          }
          if (!committed && certain) {
            try { await finishAttendance(reservation, "failed", { orphanFileIds: fileId ? [fileId] : [], failureCategory }); }
            catch (lockError) {
              logAttendanceFailure(lockError, "LOCK_FINALIZE", events.length);
              return bad(res, 503, "출석 저장 결과를 확인 중입니다. 관리자에게 문의해 주세요.");
            }
            if (context.group && groupAttemptStarted) {
              try { await groups.releaseAttendance(context.group.groupId, { requestId: reservation.requestId }); }
              catch (releaseError) { logAttendanceFailure(releaseError, "GROUP_ATTENDANCE_RELEASE", events.length); }
            }
          }
          if (!committed) return bad(res, 503, certain ? "출석 저장에 실패했습니다. 다시 시도해 주세요." : "출석 저장 결과를 확인 중입니다. 관리자에게 문의해 주세요.");
          if (context.group && !groupLockReconciled) {
            try {
              await groups.completeAttendance(context.group.groupId, { requestId: reservation.requestId });
              groupLockReconciled = true;
            } catch (groupError) { logAttendanceFailure(groupError, "GROUP_ATTENDANCE_COMPLETE", events.length); }
          }
        }
        let coordinationReconciled = true;
        try { await finishAttendance(reservation, "completed", { signatureIds: records.map((record) => record.signatureId) }); }
        catch (error) { coordinationReconciled = false; logAttendanceFailure(error, "LOCK_FINALIZE", events.length); }
        let cprProjectionSynced = true;
        try { await saveCprGroupStatus({ db: access.db, staffId: access.assignment.staffId, events, ...(store.assertCprAttendanceCurrent ? { verifySource: (transaction) => store.assertCprAttendanceCurrent(transaction, access.assignment.staffId, records) } : {}) }); }
        catch { cprProjectionSynced = false; console.error(JSON.stringify({ event: "cpr_status_reconciliation_failed", eventCount: events.length })); }
        try {
          await Promise.all(events.map((event) => saveTrainingAttendanceStatus(access.db, { eventId: event.eventId,
            staffId: access.assignment.staffId, attendanceStatus: "attended", actorStaffId: access.assignment.staffId,
            updatedAt: now().toISOString() })));
        } catch { console.error(JSON.stringify({ event: "training_attendance_status_reconciliation_failed", eventCount: events.length })); }
        return res.status(200).json({ ok: true, eventIds: events.map((event) => event.eventId), signedAt: records[0]["서명일시"], coordinationReconciled, cprProjectionSynced,
          ...(context.group ? { groupLockReconciled } : {}) });
      }
      if (["training-attendance-summary", "training-final-sheet"].includes(resource) && req.method === "GET") {
        if (!eventId) return bad(res, 400, "교육 ID가 필요합니다.");
        const source = parseTrainingSource(await store.readSource(eventId));
        const event = source.trainings.find((row) => row.eventId === eventId);
        const denied = denyUnownedTraining(res, access, event);
        if (event && denied) return denied;
        const attendanceStatuses = await listTrainingAttendanceStatuses(access.db, eventId);
        const model = finalSheetModel(source, access.directory, eventId, attendanceStatuses);
        if (!model) return bad(res, 404, "교육을 찾을 수 없습니다.");
        if (resource === "training-final-sheet" && ["pdf", "xlsx"].includes(req.query?.download)) {
          if (req.query.download === "xlsx") {
            let xlsx;
            try { xlsx = await makeTrainingRosterXlsx(model, { readSignature: (storageKey) => store.downloadSignature(storageKey) }); }
            catch (error) { logAttendanceFailure(error, "ROSTER_BUILD", model.rows.length); throw error; }
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            res.setHeader("Content-Disposition", `attachment; filename="training-roster.xlsx"; filename*=UTF-8''${encodeURIComponent(trainingRosterXlsxFilename(model.event))}`);
            return res.status(200).send(xlsx);
          }
          const filename = trainingRosterPdfFilename(model.event);
          let pdf;
          const includedFileIds = new Set();
          try { pdf = await rosterPdf.render({ model, filename, readSignature: async (storageKey) => {
            const bytes = await store.downloadSignature(storageKey);
            includedFileIds.add(storageKey);
            return bytes;
          } }); }
          catch (error) {
            logAttendanceFailure(error, "ROSTER_PDF_GENERATE", model.rows.length);
            throw error;
          }
          try {
            await recordRosterPdfVerification({ db: access.db, eventId, rows: model.rows,
              includedFileIds: [...includedFileIds], pdf, actor: access.assignment.staffId, now: now().getTime() });
          } catch (error) {
            logAttendanceFailure(error, "ROSTER_PDF_AUDIT", model.rows.length);
          }
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", `attachment; filename="training-roster.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`);
          return res.status(200).send(pdf);
        }
        return res.status(200).json({ ok: true, ...publicFinalModel(model) });
      }
      if (resource === "training-attendance-correct" && req.method === "POST") {
        const staffId = param(body?.staffId);
        const reason = String(body?.reason || "").normalize("NFKC").trim();
        const action = body?.action;
        if (!eventId || !staffId || !reason || reason.length > 200 || !["cancel", "mark-attended", "set-absence-reason", "reconcile-cpr"].includes(action)) throw new RangeError("정정 대상과 사유를 확인해 주세요.");
        const source = parseTrainingSource(await store.readSource(eventId));
        const event = source.trainings.find((row) => row.eventId === eventId);
        if (!event) return bad(res, 404, "교육을 찾을 수 없습니다.");
        const denied = denyUnownedTraining(res, access, event);
        if (denied) return denied;
        if (event.registrationMode === "admin_offline_cpr_2026" && (!access.isAdmin || !["cancel","reconcile-cpr"].includes(action))) return bad(res,403,"오프라인 원본은 관리자 취소·현황 복구만 가능합니다.");
        const target = source.targets.find((row) => row.eventId === eventId && row["교직원ID"] === staffId);
        if (!target || access.directory.filter((row) => row.staffId === staffId && row.employmentStatus === "재직").length !== 1) return bad(res, 404, "정정 대상을 찾을 수 없습니다.");
        if (action === "reconcile-cpr") {
          if (!access.isAdmin) return bad(res, 403, "전체 CPR 현황 재계산은 보건교사·관리자만 가능합니다.");
          // Rebuild only derived CPR state, never append a signature or upload.
          const expectedProjection = await readCprProjection(access.db, staffId);
          const latest = parseTrainingSource(await (store.readCprSource ? store.readCprSource(staffId) : store.readSource()));
          await reconcileCprStatus({ db: access.db, staffId, source: latest, expectedProjection, ...(store.assertCprSourceCurrent ? { verifySource: (transaction) => store.assertCprSourceCurrent(transaction, staffId, latest) } : {}) });
          return res.status(200).json({ ok: true, cprProjectionSynced: true });
        }
        let cprProjectionSynced = true;
        const active = source.signatures.find((row) => row.eventId === eventId && row["교직원ID"] === staffId && activeSignature(row));
        if (action === "set-absence-reason") {
          if (active || truthy(target["제외여부"]) || !["대상", "교육 대상"].includes(target["대상상태"])) return bad(res, 409, "미참석 대상만 사유를 등록할 수 있습니다.");
          const absenceReason = body?.absenceReason === null || body?.absenceReason === "" ? null : param(body?.absenceReason);
          const absenceNote = String(body?.absenceNote || "").normalize("NFKC").trim();
          if ((absenceReason !== null && !TRAINING_ABSENCE_REASONS.includes(absenceReason)) || absenceNote.length > 200) throw new RangeError("미참석 사유를 확인해 주세요.");
          await saveTrainingAttendanceStatus(access.db, { eventId, staffId, attendanceStatus: "absent", absenceReason,
            absenceNote, actorStaffId: access.assignment.staffId, updatedAt: now().toISOString() });
        } else if (action === "cancel") {
          if (!active) {
            if (source.signatures.some((row) => row.eventId === eventId && row["교직원ID"] === staffId && truthy(row["취소여부"]))) {
              await cancelAttendanceLock(access.db, eventId, staffId, access.assignment.staffId);
              return res.status(200).json({ ok: true });
            }
            return bad(res, 409, "취소할 출석 기록이 없습니다.");
          }
          await assertCompletedAttendanceLock(access.db, eventId, staffId);
          const expectedProjection = await readCprProjection(access.db, staffId);
          const corrected = { ...active, "상태": "취소", "취소여부": "Y", "취소사유": reason, "정정자": access.assignment.staffId, "정정일시": now().toISOString() };
          await store.cancelSignature(active, corrected);
          await cancelAttendanceLock(access.db, eventId, staffId, access.assignment.staffId);
          try { const nextSource = parseTrainingSource(await (store.readCprSource ? store.readCprSource(staffId) : store.readSource())); await reconcileCprStatus({ db: access.db, staffId, source: nextSource, expectedProjection, ...(store.assertCprSourceCurrent ? { verifySource: (transaction) => store.assertCprSourceCurrent(transaction, staffId, nextSource) } : {}) }); }
          catch { cprProjectionSynced = false; console.error(JSON.stringify({ event: "cpr_status_reconciliation_failed", eventCount: 1 })); }
          try { await saveTrainingAttendanceStatus(access.db, { eventId, staffId, attendanceStatus: "absent", absenceReason: null,
            actorStaffId: access.assignment.staffId, updatedAt: now().toISOString() }); }
          catch { console.error(JSON.stringify({ event: "training_attendance_status_reconciliation_failed", eventCount: 1 })); }
        } else {
          if (active || truthy(target["제외여부"]) || !["대상", "교육 대상"].includes(target["대상상태"])) return bad(res, 409, "이미 출석했거나 현재 교육 대상이 아닙니다.");
          const reservation = await reserveAttendance(access.db, [eventId], staffId, now().getTime());
          const record = createSignatureRecord(event, staffId, { method: "correction", actor: access.assignment.staffId, reason, now: now() });
          let appendStarted = false;
          try { await markAttendanceAppendStarted(reservation, now().getTime()); appendStarted = true; await store.appendSignatures([record]); await finishAttendance(reservation, "completed", { signatureIds: [record.signatureId] }); }
          catch {
            let committed = false;
            try { committed = parseTrainingSource(await store.readSource(eventId)).signatures.some((row) => row.signatureId === record.signatureId); }
            catch { return bad(res, 503, "출석 정정 결과를 확인 중입니다. 관리자에게 문의해 주세요."); }
            if (!committed && (!appendStarted || store.usesFirestoreSignatureLedger)) {
              await finishAttendance(reservation, "failed");
              return bad(res, 503, "출석 정정에 실패했습니다.");
            }
            if (!committed) return bad(res, 503, "출석 정정 결과를 확인 중입니다. 관리자에게 문의해 주세요.");
            try { await finishAttendance(reservation, "completed", { signatureIds: [record.signatureId] }); }
            catch { console.warn("[training] correction coordination reconciliation needed"); }
          }
          try { await saveCprGroupStatus({ db: access.db, staffId, events: [event], ...(store.assertCprAttendanceCurrent ? { verifySource: (transaction) => store.assertCprAttendanceCurrent(transaction, staffId, [record]) } : {}) }); }
          catch { cprProjectionSynced = false; console.error(JSON.stringify({ event: "cpr_status_reconciliation_failed", eventCount: 1 })); }
          try { await saveTrainingAttendanceStatus(access.db, { eventId, staffId, attendanceStatus: "attended",
            actorStaffId: access.assignment.staffId, updatedAt: now().toISOString() }); }
          catch { console.error(JSON.stringify({ event: "training_attendance_status_reconciliation_failed", eventCount: 1 })); }
        }
        return res.status(200).json({ ok: true, cprProjectionSynced });
      }
      return bad(res, 405, "지원하지 않는 요청입니다.");
    } catch (error) {
      if (error instanceof ManualCprError) return bad(res,error.status,error.message,error.code);
      if (error instanceof ResourcePolicyError) return sendResourceError(res, error);
      if (error instanceof TrainingDeploymentError) return bad(res, 503, error.message, error.code);
      if (error instanceof AttendanceConflictError) return bad(res, 409, error.message, error.code);
      if (error instanceof RecoveryConflictError) return bad(res, 409, error.message, "recovery-conflict");
      if (error instanceof TrainingEventConflictError) return bad(res, 409, error.message, "training-event-conflict");
      if (error instanceof TrainingEventGroupConflictError) return bad(res, 409, error.message, "training-group-conflict");
      if (error instanceof TrainingSignatureConflictError) return bad(res, 409, error.message, "training-signature-conflict");
      if (error instanceof TrainingSourceNotReadyError) return bad(res, 503, "교육센터 Sheet 또는 저장소 설정을 확인해 주세요.", error.code);
      if (error instanceof RangeError || error instanceof SyntaxError) return bad(res, 400, error.message);
      return bad(res, 500, "교육 업무를 처리하지 못했습니다.");
    }
  };
}

export const handleTrainingPhase2Resource = createTrainingPhase2Handler();
