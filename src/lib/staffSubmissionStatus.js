import { fetchPortalUploads } from "./portalContent.js";
import { clientFirestoreResource } from "./firestoreResources.js";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "./firebase.js";
import { normalizeTbScreening } from "./tbScreeningStatusModel.js";
import { CPR_TRAINING_TASK_ID, normalizeCprTraining } from "./cprTrainingStatusModel.js";

export const STAFF_STATUS_TASK_IDS = ["tb-screening-2026", "cpr-training-2026", "health-mandatory-training-2026"];
export const HEALTH_MANDATORY_TRAINING_TASK_ID = "health-mandatory-training-2026";
export const TB_SCREENING_TASK_ID = "tb-screening-2026";
export { CPR_TRAINING_TASK_ID };

export const STAFF_STATUS_LABELS = {
  incomplete: "미완료",
  pending: "확인중",
  unknown: "상태 확인 필요",
  completed: "완료",
  not_applicable: "해당없음",
};

const HEALTH_MANDATORY_TRAINING_STATUS_LABELS = {
  ...STAFF_STATUS_LABELS,
  unknown: "미이수",
  completed: "이수완료",
};

const STATUS_ORDER = {
  incomplete: 10,
  pending: 20,
  unknown: 30,
  completed: 40,
  not_applicable: 50,
};

const HOURLY_INSTRUCTOR_POSITIONS = new Set(["강사", "시간강사"]);

const TASK_ACTIONS = {
  "tb-screening-2026": {
    type: "tb", href: "/firebase-submit/tb",
    label: "개별 건강검진 확인서 제출",
  },
  "cpr-training-2026": {
    type: "cpr", href: "/firebase-submit/cpr",
    label: "이수증 제출",
  },
};

function normalizeText(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function normalizeTask(documentSnapshot) {
  const data = documentSnapshot.data();
  return {
    taskId: data.taskId || documentSnapshot.id,
    title: data.title || documentSnapshot.id,
    description: data.description || "",
    category: data.category || "",
    sourceType: data.sourceType || "",
    enabled: data.enabled === true,
    order: Number.isFinite(Number(data.order)) ? Number(data.order) : 999,
  };
}

function normalizeStatus(documentSnapshot) {
  const data = documentSnapshot.data();
  const status = STAFF_STATUS_LABELS[data.status] ? data.status : "unknown";
  return {
    id: documentSnapshot.id,
    staffId: data.staffId || "",
    taskId: data.taskId || "",
    status,
    sourceType: data.sourceType || "",
    syncedAt: data.syncedAt || null,
    screening: normalizeTbScreening(data.screening),
    training: normalizeCprTraining(data.training),
  };
}

export function getStaffSubmissionStatusEligibility(assignment) {
  if (!assignment?.staffId) return { status: "needs-staff-id" };

  const position = normalizeText(assignment.position);
  if (HOURLY_INSTRUCTOR_POSITIONS.has(position)) return { status: "not-target" };

  return { status: "eligible" };
}

export function isHealthMandatoryTrainingTask(taskId) {
  return taskId === HEALTH_MANDATORY_TRAINING_TASK_ID;
}

export async function getStaffSubmissionTaskStatus(staffId, taskId) {
  if (!staffId || !taskId) return "unknown";

  const statusSnapshot = await getDoc(doc(db, clientFirestoreResource(db, "statuses"), `${staffId}_${taskId}`));
  if (!statusSnapshot.exists()) return "unknown";

  const statusItem = normalizeStatus(statusSnapshot);
  if (statusItem.staffId !== staffId || statusItem.taskId !== taskId) return "unknown";
  return statusItem.status;
}

export function getStaffStatusLabel(status, taskId = "") {
  if (isHealthMandatoryTrainingTask(taskId)) {
    return HEALTH_MANDATORY_TRAINING_STATUS_LABELS[status] || HEALTH_MANDATORY_TRAINING_STATUS_LABELS.unknown;
  }

  return STAFF_STATUS_LABELS[status] || STAFF_STATUS_LABELS.unknown;
}

export async function getMyStaffSubmissionStatus(staffId) {
  const taskIdSet = new Set(STAFF_STATUS_TASK_IDS);
  const [portal, taskSnapshot, statusSnapshot] = await Promise.all([
    fetchPortalUploads().catch(() => null),
    getDocs(collection(db, clientFirestoreResource(db, "tasks"))),
    getDocs(query(collection(db, clientFirestoreResource(db, "statuses")), where("staffId", "==", staffId))),
  ]);

  const tasks = taskSnapshot.docs
    .map(normalizeTask)
    .filter((task) => task.enabled && taskIdSet.has(task.taskId))
    .sort((left, right) => {
      if (left.order !== right.order) return left.order - right.order;
      return left.title.localeCompare(right.title, "ko");
    });

  const statusByTaskId = new Map(
    statusSnapshot.docs
      .map(normalizeStatus)
      .filter((statusItem) => taskIdSet.has(statusItem.taskId))
      .map((statusItem) => [statusItem.taskId, statusItem])
  );

  const items = tasks
    .map((task) => {
      const statusItem = statusByTaskId.get(task.taskId);
      const status = statusItem?.status || "unknown";
      return {
        ...task,
        status,
        statusLabel: getStaffStatusLabel(status, task.taskId),
        action: portal?.uploads?.some((card) => card.canonicalType === TASK_ACTIONS[task.taskId]?.type) ? TASK_ACTIONS[task.taskId] : null,
        syncedAt: statusItem?.syncedAt || null,
        screening: task.taskId === TB_SCREENING_TASK_ID ? normalizeTbScreening(statusItem?.screening) : null,
        training: task.taskId === CPR_TRAINING_TASK_ID ? normalizeCprTraining(statusItem?.training) : null,
      };
    })
    .filter((item) => item.status !== "not_applicable")
    .sort((left, right) => {
      const statusCompare = STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
      if (statusCompare !== 0) return statusCompare;
      if (left.order !== right.order) return left.order - right.order;
      return left.title.localeCompare(right.title, "ko");
    });

  return {
    items,
    summary: {
      incomplete: items.filter((item) => item.status === "incomplete").length,
      pending: items.filter((item) => item.status === "pending").length,
      unknown: items.filter((item) => item.status === "unknown").length,
      completed: items.filter((item) => item.status === "completed").length,
    },
  };
}
