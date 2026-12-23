import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAdminNotifications } from "../hooks/useAdminNotifications.js";

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return new Intl.DateTimeFormat("ko-KR", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function notificationStatusText(unreadCount) {
  if (unreadCount === null) return "알림 확인 중";
  if (unreadCount > 0) return `새 알림 ${unreadCount}건`;
  return "새 알림 없음";
}

export function AdminNotificationBadge({ user, enabled }) {
  return enabled && user ? <Badge key={user.uid} user={user} /> : null;
}

function Badge({ user }) {
  const notifications = useAdminNotifications({ user, enabled: true });


  return notifications.unreadCount > 0 ? (
    <span className="ml-1 rounded-[7px] bg-[#B42318] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
      {notifications.unreadCount}
    </span>
  ) : null;
}

export default function AdminNotificationPanel(props) {
  return props.enabled && props.user ? <Panel key={props.user.uid} {...props} /> : null;
}

function Panel({ user, enabled, compact = false, maxItems = null }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState("active");
  const [pages, setPages] = useState([""]);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState("");
  const [error, setError] = useState("");
  const notifications = useAdminNotifications({ user, enabled, mode, cursor: pages.at(-1) });
  const select = value => {
    setMode(value);
    setPages([""]);
  };
  const markAll = async () => {
    if (busy || (!retry && !window.confirm("현재 미확인 알림을 모두 읽음 처리할까요? 기록과 승인 상태는 유지됩니다."))) return;
    const id = retry || crypto.randomUUID().replaceAll("-", "");
    setBusy(true);
    setError("");
    try {
      await notifications.markAll(id);
      setRetry("");
      select("active");
    } catch (err) {
      setError(err.message);
      setRetry(id);
    } finally {
      setBusy(false);
    }
  };

  const canRegister = notifications.capability.supported && notifications.permission !== "denied";
  const isRegistered = notifications.registrationStatus === "registered";
  const showRecent = !compact && notifications.notifications.length > 0;
  const registerButtonLabel = notifications.isRegistering || notifications.registrationStatus === "checking"
    ? "등록 중"
    : isRegistered
      ? "알림 켜짐 ✓"
      : "알림 받기";
  const firstUnreadNotification = notifications.notifications.find((notification) => !notification.read);
  const hasUnreadNotification = notifications.unreadCount > 0;
  const visibleNotifications = mode === "active" && Number.isInteger(maxItems) && maxItems > 0
    ? notifications.notifications.slice(0, maxItems)
    : notifications.notifications;

  const openNotification = async (notification) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!notification.read) await notifications.markRead(notification.id, notification.recipient);
    } catch (err) {
      setError(err.message);
      return;
    } finally {
      setBusy(false);
    }
    navigate(notification.destination || "/firebase-dashboard");
  };

  const openForegroundNotification = async () => {
    if (!notifications.foregroundNotice) return;
    await openNotification(notifications.foregroundNotice);
  };

  const openPrimaryNotificationAction = async () => {
    if (mode !== "active") return select("active");
    if (firstUnreadNotification) {
      await openNotification(firstUnreadNotification);
      return;
    }

    if (hasUnreadNotification) {
      await notifications.refresh({ force: true });
      return;
    }

    navigate("/firebase-admin/access-requests");
  };

  const views = {
    ...(mode === "active" ? {} : { active: "요약" }),
    unread: "미확인만 보기",
    all: "전체 알림 보기",
    read: "지난 알림 보기",
  };
  const controls = (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-semibold text-[#0D4EA6] [&_button]:min-h-9 [&_button]:rounded-lg [&_button]:border [&_button]:border-[#DDEAE7] [&_button]:px-2">
      {Object.entries(views).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={mode === key} className={mode === key ? "bg-[#EEF4FF]" : "bg-white"} onClick={() => select(key)}>{label}</button>
      )}
      {(hasUnreadNotification || retry) && <button type="button" disabled={busy} onClick={markAll}>{busy ? "처리 중" : retry ? "읽음 처리 재시도" : "모두 읽음"}</button>}
      {pages.length > 1 && <button type="button" onClick={() => setPages(pages.slice(0, -1))}>이전</button>}
      {mode !== "active" && notifications.nextCursor && <button type="button" onClick={() => setPages([...pages, notifications.nextCursor])}>다음</button>}
      <span className="text-[#627083]">브라우저 알림 · {notifications.permission === "denied" ? "차단됨" : isRegistered ? "사용 중" : canRegister ? "미등록" : "미지원"}</span>
      {error && <p role="alert" className="w-full text-[#B42318]">{error}</p>}
    </div>
  );

  if (compact) {
    return (
      <section className="text-[#102047]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#DDEAE7] pb-3">
          <p className="text-sm font-semibold text-[#102047]">관리자 알림</p>
          <span className="rounded-[8px] border border-[#DDEAE7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#627083]">
            {notificationStatusText(notifications.unreadCount)}
          </span>
          {hasUnreadNotification && mode === "active" ? (
            <button
              type="button"
              onClick={openPrimaryNotificationAction}
              className="ml-auto min-h-8 rounded-[8px] border border-[#DDEAE7] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#102047] transition hover:border-[#C8D8FF]"
            >
              알림 확인
            </button>
          ) : null}
          {canRegister ? (
            <button
              type="button"
              onClick={notifications.register}
              disabled={notifications.isRegistering || notifications.registrationStatus === "checking" || isRegistered}
              className={`min-h-8 rounded-[8px] border px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed ${
                isRegistered
                  ? "border-[#B8D8C9] bg-[#F3F8F6] text-[#08754B]"
                  : "border-[#C8D8FF] bg-white text-[#0D4EA6] hover:bg-[#FBFCFF] disabled:opacity-50"
              }`}
            >
              {registerButtonLabel}
            </button>
          ) : null}
        </div>

        {notifications.foregroundNotice && (
          <button
            type="button"
            onClick={openForegroundNotification}
            className="mt-2 block w-full rounded-[8px] border border-[#C8D8FF] bg-[#EEF4FF] px-2.5 py-1.5 text-left text-xs font-medium leading-5 text-[#3154A3]"
          >
            <span className="font-semibold">{notifications.foregroundNotice.title}</span>
            <span className="ml-1">{notifications.foregroundNotice.body}</span>
          </button>
        )}

        {notifications.state.status === "error" && (
          <p className="mt-2 rounded-[8px] border border-[#F6D8D8] bg-[#FFF7F7] px-2.5 py-1.5 text-xs font-semibold text-[#B42318]">
            {notifications.state.message}
          </p>
        )}

        {visibleNotifications.length > 0 && (
          <div className="divide-y divide-[#DDEAE7]">
            {visibleNotifications.map((notification) => (
              <button key={notification.id} type="button" onClick={() => openNotification(notification)}
                className="block w-full py-3 text-left transition hover:bg-[#FBFCFF] focus:outline-none focus:ring-4 focus:ring-[#0D4EA6]/15">
                <span className="flex items-start justify-between gap-2">
                  <span className="line-clamp-1 text-xs font-semibold text-[#102047]">{mode === "all" && !notification.read ? "● " : ""}{notification.title}</span>
                  <span className="shrink-0 text-[11px] font-medium text-[#8A96A8]">{formatDate(notification.createdAt)}</span>
                </span>
                <span className="mt-1 line-clamp-2 block text-xs font-medium leading-5 text-[#627083]">{notification.body}</span>
              </button>
            ))}
          </div>
        )}

        {notifications.state.status === "success" && visibleNotifications.length === 0 && (
          <p className="py-4 text-center text-xs font-medium text-[#627083]">최근 관리자 알림이 없습니다.</p>
        )}
        {controls}
      </section>
    );
  }

  return (
    <section className="rounded-[12px] border border-[#DDEAE7] bg-white p-3 text-[#102047]">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-[#102047]">관리자 알림</p>
            <span className="rounded-[8px] border border-[#DDEAE7] bg-[#F8FAFA] px-2 py-0.5 text-[11px] font-medium text-[#627083]">
              {notificationStatusText(notifications.unreadCount)}
            </span>
          </div>
          <p className="mt-1 text-xs font-normal leading-5 text-[#627083]">
            가입과 권한 신청을 이 브라우저에서 확인합니다.
          </p>
        </div>
        {canRegister ? (
          <button
            type="button"
            onClick={notifications.register}
            disabled={notifications.isRegistering || notifications.registrationStatus === "checking" || isRegistered}
            className={`min-h-9 rounded-[9px] border px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed ${
              isRegistered
                ? "border-[#B8D8C9] bg-[#F3F8F6] text-[#08754B]"
                : "border-[#C8D8FF] bg-white text-[#0D4EA6] hover:bg-[#FBFCFF] disabled:opacity-50"
            }`}
          >
            {registerButtonLabel}
          </button>
        ) : null}
      </div>

      {notifications.foregroundNotice && (
        <button
          type="button"
          onClick={openForegroundNotification}
          className="mt-3 block w-full rounded-[9px] border border-[#C8D8FF] bg-[#EEF4FF] px-3 py-2 text-left text-xs font-medium leading-5 text-[#3154A3]"
        >
          <span className="block font-semibold">{notifications.foregroundNotice.title}</span>
          <span className="block">{notifications.foregroundNotice.body}</span>
        </button>
      )}

      {notifications.state.status === "error" && (
        <p className="mt-3 rounded-[8px] border border-[#F6D8D8] bg-[#FFF7F7] px-3 py-2 text-xs font-semibold text-[#B42318]">
          {notifications.state.message}
        </p>
      )}

      {showRecent && (
        <div className="mt-3 divide-y divide-[#DDEAE7] border-t border-[#DDEAE7]">
          {visibleNotifications.map((notification) => (
            <button
              key={notification.id}
              type="button"
              onClick={() => openNotification(notification)}
              className="flex w-full flex-col gap-1 py-2.5 text-left transition hover:bg-[#FBFCFF] sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-[#102047]">{mode === "all" && !notification.read ? "● " : ""}{notification.title}</span>
                <span className="mt-0.5 line-clamp-2 block text-xs font-normal leading-5 text-[#627083]">
                  {notification.body}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-[11px] font-medium text-[#8A96A8]">
                {notification.read ? (
                  <span className="rounded-[7px] border border-[#DDEAE7] bg-white px-1.5 py-0.5 text-[#8A96A8]">
                    확인됨
                  </span>
                ) : (
                  <span className="rounded-[7px] bg-[#B42318] px-1.5 py-0.5 text-white">미확인</span>
                )}
                {formatDate(notification.createdAt)}
              </span>
            </button>
          ))}
        </div>
      )}

      {!compact && notifications.notifications.length === 0 && notifications.state.status === "success" && (
        <p className="mt-3 rounded-[9px] border border-[#DDEAE7] bg-[#F8FAFA] px-3 py-2 text-xs font-medium text-[#627083]">
          최근 관리자 알림이 없습니다.
        </p>
      )}

      {!compact && (
        <button
          type="button"
          onClick={openPrimaryNotificationAction}
          className="mt-3 inline-flex min-h-9 items-center rounded-[9px] border border-[#DDEAE7] bg-white px-3 py-1.5 text-xs font-semibold text-[#102047] transition hover:border-[#C8D8FF]"
        >
          {hasUnreadNotification ? "미확인 알림 확인" : "권한 신청 확인"}
        </button>
      )}

      {controls}
    </section>
  );
}
