import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  fetchAdminNotifications, announceInboxChange, markAllAdminNotificationsRead,
  subscribeInboxCount, getInboxCount, publishInboxCount,
  ensureAdminPushTokenRegistered,
  getBrowserNotificationPermission,
  getPushCapability,
  invalidateAdminNotificationCache,
  markAdminNotificationRead,
  registerAdminPushToken,
  subscribeToForegroundAdminNotifications,
} from "../lib/adminNotifications.js";

const ADMIN_NOTIFICATIONS_CHANGED_EVENT = "admin-notifications:changed";

function notifyAdminNotificationsChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(ADMIN_NOTIFICATIONS_CHANGED_EVENT));
}

export function useAdminNotifications({ user, enabled, mode = "active", cursor = "" }) {
  const [state, setState] = useState({ status: "idle", message: "" });
  const [notifications, setNotifications] = useState([]);
  const unreadCount = useSyncExternalStore(subscribeInboxCount, () => getInboxCount(user));
  const [nextCursor, setNextCursor] = useState(null);
  const version = useRef(0);
  const [permission, setPermission] = useState(getBrowserNotificationPermission());
  const [registrationStatus, setRegistrationStatus] = useState("unknown");
  const [isRegistering, setIsRegistering] = useState(false);
  const [foregroundNotice, setForegroundNotice] = useState(null);
  const capability = useMemo(() => getPushCapability(), []);

  const refresh = useCallback(async ({ force = false } = {}) => {
    const request = ++version.current;
    if (!enabled || !user) {
      setNotifications([]);

      setRegistrationStatus("unknown");
      setState({ status: "idle", message: "" });
      return;
    }

    setState({ status: "loading", message: "" });
    try {
      const result = await fetchAdminNotifications(user, { mode, cursor, force });
      if (request !== version.current) return;
      setNextCursor(result.nextCursor);
      setNotifications(result.notifications);
      publishInboxCount(user, result.unreadCount);
      const nextPermission = getBrowserNotificationPermission();
      setPermission(nextPermission);
      if (nextPermission === "granted" && capability.supported) {
        setRegistrationStatus("checking");
        try {
          const registration = await ensureAdminPushTokenRegistered(user, { requestPermission: false });
          if (request !== version.current) return;
          setRegistrationStatus(registration.registered ? "registered" : "unregistered");
        } catch {
          if (request !== version.current) return;
          setRegistrationStatus("unknown");
        }
      } else {
        setRegistrationStatus("unregistered");
      }
      setState({ status: "success", message: "" });
    } catch (error) {
      if (request !== version.current) return;
      setState({ status: "error", message: error?.message || "관리자 알림을 불러오지 못했습니다." });
    }
  }, [capability.supported, enabled, mode, cursor, user]);

  useEffect(() => {
    setNotifications([]);
    setNextCursor(null);
    void refresh();
    return () => { version.current++; };
  }, [refresh]);

  useEffect(() => {
    if (!enabled || !user) return;
    const refreshVisible = () => {
      if (!document.hidden) void refresh({ force: true });
    };
    const changed = (event) => {
      setForegroundNotice(null);
      if (Number.isSafeInteger(event.detail)) publishInboxCount(user, event.detail);
      void refresh({ force: true });
    };
    const storage = (event) => {
      if (event.key !== "admin-inbox-refresh") return;
      invalidateAdminNotificationCache(user);
      changed(event);
    };
    window.addEventListener("storage", storage);
    window.addEventListener(ADMIN_NOTIFICATIONS_CHANGED_EVENT, changed);
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener(ADMIN_NOTIFICATIONS_CHANGED_EVENT, changed);
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [enabled, refresh, user]);

  useEffect(() => {
    if (!enabled || !user) return undefined;

    let active = true;
    let unsubscribe = null;
    subscribeToForegroundAdminNotifications((notification) => {
      if (!active) return;
      invalidateAdminNotificationCache(user);
      void fetchAdminNotifications(user, { force: true }).then(result => {
        if (!active) return;
        const own = result.notifications.find(row => row.id === notification.id);
        if (own) setForegroundNotice(own);
        void refresh();
      }).catch(() => { if (active) void refresh(); });
    }).then((nextUnsubscribe) => {
      if (!active) {
        nextUnsubscribe?.();
        return;
      }
      unsubscribe = nextUnsubscribe;
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [enabled, refresh, user]);

  const register = async () => {
    if (!enabled || !user) return;

    setIsRegistering(true);
    setRegistrationStatus("checking");
    setState({ status: "loading", message: "" });
    try {
      await registerAdminPushToken(user);
      setPermission(getBrowserNotificationPermission());
      setRegistrationStatus("registered");
      invalidateAdminNotificationCache(user);
      await refresh({ force: true });
      setRegistrationStatus("registered");
      setState({ status: "success", message: "이 브라우저에서 관리자 알림을 받습니다." });
      notifyAdminNotificationsChanged();
    } catch (error) {
      setPermission(getBrowserNotificationPermission());
      setRegistrationStatus("unregistered");
      setState({ status: "error", message: error?.message || "알림을 켜지 못했습니다." });
    } finally {
      setIsRegistering(false);
    }
  };

  const change = async (operation) => {
    try {
      const result = await operation;
      announceInboxChange(user, result.unreadCount);
    } catch (error) {
      announceInboxChange(user);
      throw error;
    }
  };

  return {
    nextCursor,
    markAll: id => change(markAllAdminNotificationsRead(user, id)),
    markRead: (id, recipient) => change(markAdminNotificationRead(user, id, recipient)),
    capability,
    foregroundNotice,
    isRegistering,
    notifications,
    permission,
    registrationStatus,
    refresh,
    register,
    state,
    unreadCount,
  };
}
