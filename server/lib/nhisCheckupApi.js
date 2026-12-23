import { nhisReleaseEnvironment } from "../../common/nhisReleasePolicy.js";
import { verifyCurrentStaffSubmissionIdentity } from "./tbSubmissionGuard.js";
import { readJsonBody, readStaffDirectory } from "./staffDirectory.js";
import { createNhisStore, NhisError } from "./nhisCheckupStore.js";
import { assertSheetResource, sheetResource } from "./environmentResources.js";

async function readNhisDirectory(context, environment) {
  const workbook = sheetResource("staff", context);
  if (assertSheetResource(workbook, context).policy !== (environment === "qa" ? "qaDedicated" : "productionOnly")) {
    throw new NhisError(503, "공단검진 환경에 맞는 교직원 명단이 필요합니다.");
  }
  return readStaffDirectory({ allowInvalidEmploymentStatus: false, context });
}

export async function handleNhisCheckupRequest(req, res, {
  context = process.env, auth = verifyCurrentStaffSubmissionIdentity,
  directory, now = () => new Date().toISOString(),
} = {}) {
  res.setHeader("Cache-Control", "private, no-store");
  const error = (status, message) => res.status(status).json({ ok: false, message });
  const environment = nhisReleaseEnvironment(context);
  if (!environment) {
    return error(503, "공단검진 기능이 활성화되지 않았습니다.");
  }
  if (!["GET", "POST"].includes(req.method)) return error(405, "지원하지 않는 요청입니다.");
  try {
    const access = await auth(req, { context });
    if (!access.ok) return error(access.status, access.message);
    const uid = access.submitter?.uid;
    const safeId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    if (!safeId(uid) || !safeId(access.staffId)
      || !access.roles?.some((role) => ["staff", "homeroom", "health_teacher", "admin"].includes(role))) {
      return error(403, "현재 교직원 연결이 필요합니다.");
    }
    const actor = { uid, staffId: access.staffId, roles: access.roles };
    const store = createNhisStore(access.db, context);
    let roster;
    const readRoster = () => (roster ??= Promise.resolve()
      .then(() => directory ? directory({ allowInvalidEmploymentStatus: false }) : readNhisDirectory(context, environment))
      .then((result) => result.directory));
    async function validateStaff(staffId, status = 400) {
      const matches = (await readRoster()).filter((item) => item.staffId === staffId);
      if (matches.length !== 1 || matches[0].employmentStatus !== "재직") {
        throw new NhisError(status, "재직 교직원 ID를 확인해 주세요.");
      }
    }
    if (environment === "production") await validateStaff(actor.staffId, 403);
    if (req.method === "POST" && req.query?.scope === "deferralExport") {
      const exportInput = await readJsonBody(req, { maxBytes: 65536 });
      const result = await store.deferralExport(actor, exportInput, readRoster);
      const { makeNhisDeferralXlsx, nhisExportFilename, NHIS_XLSX_TYPE } = await import("./nhisDeferralXlsx.js");
      const bytes = await makeNhisDeferralXlsx(result.year, result.entries);
      res.setHeader("Content-Type", NHIS_XLSX_TYPE);
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(nhisExportFilename(result.year))}`);
      return res.status(200).send(bytes);
    }
    const input = req.method === "POST" ? await readJsonBody(req, { maxBytes: 4096 }) : req.query;
    const allowed = req.method === "POST"
      ? ["action", "calendarYear", "staffId", "targetUid", "requestId", "expectedRevision", "values"]
      : ["resource", "calendarYear", "staffId", "scope", "after", "targetUid", "asOf"];
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key))) {
      return error(400, "공단검진 요청 값을 확인해 주세요.");
    }
    const result = req.method === "GET" ? await store.get(actor, input, readRoster, now())
      : await store.change(actor, input, now(), validateStaff);
    return res.status(200).json({ ok: true, ...result });
  } catch (cause) {
    if (cause instanceof NhisError) return error(cause.status, cause.message);
    if (cause.code === "body-too-large") return error(413, "요청 본문이 너무 큽니다.");
    if (cause instanceof SyntaxError) return error(400, "요청 형식을 확인해 주세요.");
    return error(503, "공단검진 요청을 처리하지 못했습니다.");
  }
}
