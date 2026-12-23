import { FieldPath, Timestamp } from "firebase-admin/firestore";
import { getFirebaseAdminDb } from "../../server/lib/firebaseAdmin.js";
import { getAdminPushTokenId, verifyAdminRequestUser } from "../../server/lib/adminPushNotifications.js";

export const ADMIN_NOTIFICATION_LIST_LIMIT = 20;
const ADMIN_NOTIFICATION_DISPLAY_LIMIT = 5;

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body);

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bodyText = Buffer.concat(chunks).toString("utf8");
  return bodyText ? JSON.parse(bodyText) : {};
}

function serializeTimestamp(value) {
  if (!value?.toDate) return null;
  return value.toDate().toISOString();
}

function serializeNotification(docSnapshot) {
  const data = docSnapshot.data();
  return {
    id: docSnapshot.id,
    type: data.type || "admin_notice",
    title: data.title || "온라인 보건실 알림",
    body: data.body || "",
    destination: data.destination || "/firebase-dashboard",
    read: data.read === true,
    createdAt: serializeTimestamp(data.createdAt),
  };
}

function normalizePlatform(value) {
  const platform = String(value || "").trim().replace(/\s+/g, " ");
  return platform.slice(0, 40) || "web";
}

function normalizeUserAgent(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 180);
}

function normalizeNoticeId(value) {
  return String(value || "").trim().replace(/\s+/g, "-").slice(0, 120);
}

function isValidNoticeId(value) {
  return /^[a-z0-9:_-]{1,120}$/.test(value);
}

export async function getUnreadCount(db, uid) {
  const inboxRef = db.collection("admin_notification_inboxes").doc(uid).collection("items");
  const unreadSnapshot = await inboxRef.where("read", "==", false).count().get();
  return Number(unreadSnapshot.data().count || 0);
}

const inbox = (db, uid) => db.collection("admin_notification_inboxes").doc(uid);
const validId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);

export async function readNotificationList(db, uid, mode = "active", cursor = "") {
  const size = mode === "active" ? ADMIN_NOTIFICATION_DISPLAY_LIMIT : ADMIN_NOTIFICATION_LIST_LIMIT;
  const items = inbox(db, uid).collection("items");
  let query = mode === "all" ? items : items.where("read", "==", mode === "read");
  query = query.orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc");
  if (cursor) {
    const [seconds, nanos, id] = cursor.split(":");
    query = query.startAfter(new Timestamp(Number(seconds), Number(nanos)), id);
  }
  const [page, unreadCount] = await Promise.all([query.limit(size + 1).get(), getUnreadCount(db, uid)]);
  const last = page.docs[size - 1];
  const time = last?.get("createdAt");
  return {
    notifications: page.docs.slice(0, size).map(doc => {
      const row = serializeNotification(doc);
      return { ...row, acknowledged: row.read };
    }),
    unreadCount,
    nextCursor: page.size > size ? [time.seconds, time.nanoseconds, last.id].join(":") : null,
  };
}

async function listNotifications(req, res, uid) {
  const { mode = req.query?.includeAcknowledged === "true" ? "all" : "active", cursor = "" } = req.query || {};
  if (!["active", "unread", "all", "read"].includes(mode) || typeof cursor !== "string" ||
      (cursor && !/^[0-9]{1,11}:[0-9]{1,9}:[a-f0-9]{64}$/.test(cursor))) {
    return res.status(400).json({ ok: false });
  }
  return res.status(200).json({ ok: true, ...await readNotificationList(getFirebaseAdminDb(), uid, mode, cursor) });
}

export async function markOne(db, uid, id, recipient) {
  const ref = inbox(db, uid).collection("items").doc(id);
  return db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    if (!doc.exists || (recipient !== undefined && (!recipient || doc.get("recipient") !== recipient))) return false;
    if (!doc.get("read")) {
      const now = Timestamp.now();
      tx.update(ref, { read: true, readAt: now, updatedAt: now });
    }
    return true;
  });
}

// The operation's Firestore creation time fences late deliveries, even with backdated createdAt.
export async function markAllNotificationsRead(db, uid, requestId) {
  const root = inbox(db, uid);
  const op = root.collection("readOperations").doc(requestId);
  await db.runTransaction(async tx => {
    if (!(await tx.get(op)).exists) tx.create(op, { markedCount: 0, cursor: null });
  });
  for (let page = 0; page < 10; page++) {
    const result = await db.runTransaction(async tx => {
      const state = await tx.get(op);
      const { cursor, completed, markedCount } = state.data();
      if (completed) return { completed, markedCount };
      let query = root.collection("items").where("read", "==", false).orderBy(FieldPath.documentId());
      if (cursor) query = query.startAfter(cursor);
      const rows = await tx.get(query.limit(200));
      const now = Timestamp.now();
      let count = markedCount;
      for (const doc of rows.docs) {
        if (doc.createTime.valueOf() > state.createTime.valueOf()) continue;
        tx.update(doc.ref, { read: true, readAt: now, updatedAt: now });
        count++;
      }
      const progress = { cursor: rows.docs.at(-1)?.id || cursor, completed: rows.size < 200, markedCount: count };
      tx.update(op, progress);
      return progress;
    });
    if (result.completed) return result;
  }
  return { completed: false };
}

async function changeReadState(res, uid, body, all) {
  const db = getFirebaseAdminDb();
  const valid = all
    ? typeof body.requestId === "string" && /^[a-f0-9]{32}$/.test(body.requestId)
    : validId(body.notificationId);
  if (!valid) return res.status(400).json({ ok: false });
  let completed = true;
  try {
    if (all) {
      ({ completed } = await markAllNotificationsRead(db, uid, body.requestId));
    } else if (!await markOne(db, uid, body.notificationId, body.recipient)) {
      return res.status(404).json({ ok: false, message: "알림을 찾을 수 없습니다." });
    }
  } catch {
    completed = false;
  }
  const unreadCount = await getUnreadCount(db, uid).catch(() => null);
  const ok = completed && unreadCount !== null;
  return res.status(ok ? 200 : 503).json({ ok, unreadCount,
    message: ok ? "" : "처리 결과를 확인하지 못했습니다. 다시 시도해 주세요." });
}

async function getNoticeAcknowledgement(res, uid, body) {
  const notificationId = normalizeNoticeId(body.notificationId);
  if (!isValidNoticeId(notificationId)) {
    return res.status(400).json({ ok: false, message: "알림 정보를 확인하지 못했습니다." });
  }

  const snapshot = await getFirebaseAdminDb()
    .collection("admin_notification_inboxes")
    .doc(uid)
    .collection("acknowledgements")
    .doc(notificationId)
    .get();

  return res.status(200).json({ ok: true, acknowledged: snapshot.exists });
}

async function acknowledgeNotice(res, uid, body) {
  const notificationId = normalizeNoticeId(body.notificationId);
  if (!isValidNoticeId(notificationId)) {
    return res.status(400).json({ ok: false, message: "알림 정보를 확인하지 못했습니다." });
  }

  await getFirebaseAdminDb()
    .collection("admin_notification_inboxes")
    .doc(uid)
    .collection("acknowledgements")
    .doc(notificationId)
    .set({
      notificationId,
      uid,
      acknowledgedAt: Timestamp.now(),
    }, { merge: true });

  return res.status(200).json({ ok: true });
}

async function registerToken(res, uid, req, body) {
  const token = String(body.token || "").trim();
  if (!token || token.length < 20) {
    return res.status(400).json({ ok: false, message: "알림 기기 정보를 확인하지 못했습니다." });
  }

  const now = Timestamp.now();
  const tokenRef = getFirebaseAdminDb()
    .collection("admin_push_tokens")
    .doc(uid)
    .collection("tokens")
    .doc(getAdminPushTokenId(token));

  await getFirebaseAdminDb().runTransaction(async (transaction) => {
    const tokenSnapshot = await transaction.get(tokenRef);
    transaction.set(tokenRef, {
      token,
      platform: normalizePlatform(body.platform),
      userAgent: normalizeUserAgent(req.headers["user-agent"] || body.userAgent),
      active: true,
      createdAt: tokenSnapshot.exists ? tokenSnapshot.data().createdAt || now : now,
      updatedAt: now,
    }, { merge: true });
  });

  return res.status(200).json({ ok: true });
}

async function getRegistrationStatus(res, uid, body) {
  const token = String(body.token || "").trim();
  if (!token || token.length < 20) {
    return res.status(400).json({ ok: false, message: "알림 기기 정보를 확인하지 못했습니다." });
  }

  const tokenSnapshot = await getFirebaseAdminDb()
    .collection("admin_push_tokens")
    .doc(uid)
    .collection("tokens")
    .doc(getAdminPushTokenId(token))
    .get();
  const registered = tokenSnapshot.exists && tokenSnapshot.data()?.active === true;

  return res.status(200).json({ ok: true, registered });
}

async function removeToken(res, uid, body) {
  const token = String(body.token || "").trim();
  const tokenId = String(body.tokenId || (token ? getAdminPushTokenId(token) : "")).trim();
  if (!/^[a-f0-9]{64}$/.test(tokenId)) {
    return res.status(400).json({ ok: false, message: "알림 기기 정보를 확인하지 못했습니다." });
  }

  await getFirebaseAdminDb()
    .collection("admin_push_tokens")
    .doc(uid)
    .collection("tokens")
    .doc(tokenId)
    .set({ active: false, updatedAt: Timestamp.now() }, { merge: true });

  return res.status(200).json({ ok: true });
}

async function handleGet(req, res, uid) {
  const action = String(req.query?.action || "listNotifications");
  if (action === "getUnreadCount") {
    return res.status(200).json({ ok: true, unreadCount: await getUnreadCount(getFirebaseAdminDb(), uid) });
  }
  if (action === "listNotifications") return listNotifications(req, res, uid);

  return res.status(400).json({ ok: false, message: "지원하지 않는 알림 요청입니다." });
}

async function handlePost(req, res, uid) {
  const body = await readJsonBody(req);
  const action = String(body.action || "markNotificationRead");

  if (action === "registerToken") return registerToken(res, uid, req, body);
  if (action === "getRegistrationStatus") return getRegistrationStatus(res, uid, body);
  if (action === "removeToken") return removeToken(res, uid, body);
  if (action === "markNotificationRead") return changeReadState(res, uid, body, false);
  if (action === "markAllNotificationsRead") return changeReadState(res, uid, body, true);
  if (action === "getNoticeAcknowledgement") return getNoticeAcknowledgement(res, uid, body);
  if (action === "acknowledgeNotice") return acknowledgeNotice(res, uid, body);

  return res.status(400).json({ ok: false, message: "지원하지 않는 알림 요청입니다." });
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    const verified = await verifyAdminRequestUser(req);
    if (!verified.ok) return res.status(verified.status).json({ ok: false, message: verified.message });

    if (req.method === "GET") return await handleGet(req, res, verified.uid);
    if (req.method === "POST") return await handlePost(req, res, verified.uid);

    return res.status(405).json({ ok: false, message: "지원하지 않는 요청입니다." });
  } catch (error) {
    console.error("[admin-push] API failed", error?.message || error);
    return res.status(500).json({ ok: false, message: "관리자 알림을 처리하지 못했습니다." });
  }
}
