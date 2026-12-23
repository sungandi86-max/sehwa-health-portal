import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { verifyAdminRequestUser } from "./adminPushNotifications.js";
import { getUnreadCount, readNotificationList } from "../../api/firebase/admin-push.js";

function notificationDoc(id, overrides = {}) {
  return {
    id,
    get: () => ({ seconds: 1, nanoseconds: 0 }),
    data: () => ({ title: id, body: "body", destination: "/firebase-dashboard", read: false,
      createdAt: { toDate: () => new Date("2026-10-14T00:00:00.000Z") }, ...overrides }),
  };
}

function fakeDb({ recent = [], unreadCount = 0 } = {}) {
  const calls = { acknowledgementRefs: 0, listLimit: null, unreadAggregations: 0 };
  const items = {
    where: (field, op, value) => ({
      orderBy() { return this; },
      limit(limit) {
        calls.listLimit = limit;
        const docs = recent.filter(doc => doc.data()[field] === value).slice(0, limit);
        return { get: async () => ({ docs, size: docs.length }) };
      },
      count: () => ({
        get: async () => {
          calls.unreadAggregations += 1;
          return { data: () => ({ count: unreadCount }) };
        },
      }),
    }),
  };
  const db = { collection: () => ({ doc: () => ({ collection: name => {
    assert.equal(name, "items");
    return items;
  } }) }) };
  return { calls, db };
}

test("old unread items remain accessible after twenty read items", async () => {
  const recent = Array.from({ length: 53 }, (_, i) => notificationDoc(String(i), { read: i < 20 }));
  const { calls, db } = fakeDb({ recent, unreadCount: 33 });
  const result = await readNotificationList(db, "admin");
  assert.equal(calls.listLimit, 6);
  assert.equal(result.unreadCount, 33);
  assert.deepEqual(result.notifications.map(n => n.id), ["20", "21", "22", "23", "24"]);
});

test("unread count uses aggregation without reading unread documents", async () => {
  const { calls, db } = fakeDb({ unreadCount: 321 });
  assert.equal(await getUnreadCount(db, "admin"), 321);
  assert.equal(calls.unreadAggregations, 1);
  assert.equal(calls.acknowledgementRefs, 0);
});

test("notification authorization uses verified uid and rejects anonymous and ordinary users", async () => {
  assert.equal((await verifyAdminRequestUser({ headers: {} })).status, 401);
  const req = { headers: { authorization: "Bearer synthetic" }, body: { uid: "other" } };
  const auth = () => ({ verifyIdToken: async () => ({ uid: "A" }) });
  const verify = role => verifyAdminRequestUser(req, auth, () => ({
    collection: () => ({ doc: key => {
      assert.equal(key, "A_2026_2");
      return { get: async () => ({ exists: true, data: () => ({
        active: true, schoolYear: 2026, semester: 2, roles: [role],
      }) }) };
    } }),
  }));
  assert.equal((await verify("teacher")).status, 403);
  assert.equal((await verify("admin")).uid, "A");
});

test("push click delivers only event and recipient to a same-origin client after navigation", async () => {
  const events = {};
  const location = new URL("https://example.invalid/");
  const client = {
    focus: async () => {},
    postMessage(message, [port]) {
      assert.equal(message.eventId, "a".repeat(64));
      assert.equal(message.recipient, "synthetic");
      assert.equal(message.type, "admin-inbox-click");
      port.postMessage(true);
      port.close();
    },
  };
  let opened;
  const self = {
    location, addEventListener: (name, fn) => { events[name] = fn; },
    clients: { matchAll: async () => [], openWindow: async url => { opened = url; return client; } },
  };
  vm.runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"),
    { self, URL, MessageChannel, setTimeout, importScripts() {} });
  let complete;
  events.notificationclick({
    notification: { close() {}, data: { eventId: "a".repeat(64), recipient: "synthetic", url: "/dashboard" } },
    waitUntil: task => { complete = task; },
  });
  await complete;
  assert.equal(opened, "https://example.invalid/dashboard");
});

test("bulk read preserves history, resumes partial batches and excludes new deliveries", async () => {
  const { markAllNotificationsRead } = await import("../../api/firebase/admin-push.js");
  for (const total of [33, 220]) {
    const rows = Array.from({ length: total }, (_, i) => ({
      id: String(i).padStart(4, "0"), createTime: 1, ref: { read: false },
    }));
    const op = {};
    const items = {
      where(field, operator, value) {
        assert.deepEqual([field, operator, value], ["read", "==", false]);
        return {
          orderBy() { return this; },
          startAfter(id) { this.cursor = id; return this; },
          limit(n) {
            const docs = rows.filter(row => !row.ref.read && (!this.cursor || row.id > this.cursor)).slice(0, n);
            return { docs, size: docs.length };
          },
        };
      },
    };
    const root = { collection: name => {
      if (name === "items") return items;
      assert.equal(name, "readOperations");
      return { doc: () => op };
    } };
    let fail = total > 200;
    const db = {
      collection: () => ({ doc: () => root }),
      async runTransaction(fn) {
        const writes = [];
        const tx = {
          get: ref => ref === op ? { exists: !!op.exists, data: () => op, createTime: 2 } : ref,
          create: (ref, data) => writes.push(() => Object.assign(ref, data, { exists: true })),
          update: (ref, data) => writes.push(() => Object.assign(ref, data)),
        };
        const result = await fn(tx);
        if (fail && op.markedCount === 200 && writes.length) {
          fail = false;
          rows.push({ id: "9999", createTime: 3, ref: { read: false } });
          throw new Error("interrupted");
        }
        writes.forEach(write => write());
        return result;
      },
    };
    const run = () => markAllNotificationsRead(db, "A", "a".repeat(32));
    const unread = () => rows.filter(row => !row.ref.read).length;
    assert.equal(unread(), total);
    if (fail) {
      await assert.rejects(run(), /interrupted/);
      assert.equal(unread(), 21);
    }
    assert.equal((await run()).markedCount, total);
    assert.equal((await run()).markedCount, total);
    assert.equal(unread(), total === 33 ? 0 : 1);
    assert.ok(rows.slice(0, total).every(row => row.ref.read));
  }
});
