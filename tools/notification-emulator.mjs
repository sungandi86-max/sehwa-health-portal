import assert from "node:assert/strict";
import { Firestore, Timestamp } from "@google-cloud/firestore";
import { requireLocalTarget, PROJECT_ID } from "./firestore-rules/safety.mjs";
import { markOne, markAllNotificationsRead, readNotificationList, getUnreadCount } from "../api/firebase/admin-push.js";

const { host, port } = requireLocalTarget(PROJECT_ID, process.env.FIRESTORE_EMULATOR_HOST);
const db = new Firestore({ projectId: PROJECT_ID, host: host + ":" + port, ssl: false });
const id = i => i.toString(16).padStart(64, "0");
const root = uid => db.collection("admin_notification_inboxes").doc(uid);
const item = (uid, i) => root(uid).collection("items").doc(id(i));
const row = { read: false, createdAt: Timestamp.fromMillis(1000), recipient: "A" };
try {
  const seed = db.batch();
  for (let i = 1; i <= 53; i++) seed.create(item("A", i), { ...row, read: i > 33 });
  seed.create(item("B", 1), { ...row, recipient: "B" });
  const ack = root("A").collection("acknowledgements");
  const pending = db.doc("access_requests/synthetic");
  seed.create(pending, { status: "pending" });
  seed.create(ack.doc("receipt-alert:synthetic"), { confirmed: true });
  seed.create(ack.doc(id(33)), { confirmed: true });
  await seed.commit();
  const first = await readNotificationList(db, "A", "unread");
  const second = await readNotificationList(db, "A", "unread", first.nextCursor);
  assert.equal(first.unreadCount, 33);
  assert.equal(new Set([...first.notifications, ...second.notifications].map(n => n.id)).size, 33);
  assert.equal((await readNotificationList(db, "A")).notifications[0].id, id(33));
  assert.equal(await markOne(db, "A", id(99)), false);
  assert.equal((await item("A", 99).get()).exists, false);
  assert.equal(await markOne(db, "B", id(1), "A"), false);
  const all = () => markAllNotificationsRead(db, "A", "a".repeat(32));
  assert.equal((await all()).markedCount, 33);
  assert.equal(await getUnreadCount(db, "A"), 0);
  assert.equal(await getUnreadCount(db, "B"), 1);
  assert.equal((await root("A").collection("items").get()).size, 53);
  assert.equal((await readNotificationList(db, "A", "read")).notifications.length, 20);
  assert.equal((await pending.get()).get("status"), "pending");
  assert.equal((await ack.get()).size, 2);
  await item("A", 54).create(row);
  await all();
  assert.equal(await getUnreadCount(db, "A"), 1);
  await markOne(db, "A", id(54), "A");
  const at = (await item("A", 54).get()).get("readAt");
  await markOne(db, "A", id(54));
  assert.ok(at.isEqual((await item("A", 54).get()).get("readAt")));
  console.log("PASS 33 -> 0, history 53, pagination, isolation, acknowledgements, pending, idempotency");

  const many = db.batch();
  for (let i = 1; i <= 220; i++) many.create(item("C", i), row);
  await many.commit();
  let calls = 0;
  const failing = {
    collection: db.collection.bind(db),
    async runTransaction(fn) {
      if (++calls === 3) {
        await item("C", 221).create(row);
        throw new Error("injected");
      }
      return db.runTransaction(fn);
    },
  };
  await assert.rejects(markAllNotificationsRead(failing, "C", "b".repeat(32)), /injected/);
  assert.equal(await getUnreadCount(db, "C"), 21);
  await markAllNotificationsRead(db, "C", "b".repeat(32));
  assert.equal(await getUnreadCount(db, "C"), 1);
  assert.equal((await item("C", 221).get()).get("read"), false);
  console.log("PASS partial 200/220, remaining 21, retry preserves late arrival");
} finally {
  await db.terminate();
}
