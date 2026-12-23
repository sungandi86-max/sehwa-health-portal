import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  PortalAction,
  PortalBadge,
  PortalInfoBox,
  PortalNoticeBox,
  PortalTaskCard,
} from "../components/PortalSubpageLayout.jsx";
import { getActiveCheckups, isStudentCheckup } from "../lib/checkups.js";
import { formatContentEndDate } from "../lib/contentVisibility.js";

function isExternalUrl(value) {
  return /^https?:\/\//i.test(String(value || "").trim());
}

function CheckupDisclosure({ title, children }) {
  return <details className="group rounded-lg border border-[#DDEAE7] bg-white">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-semibold">
      {title}<ChevronDown size={16} aria-hidden className="shrink-0 group-open:rotate-180" />
    </summary>
    <div className="border-t border-[#DDEAE7] p-3">{children}</div>
  </details>;
}

export function CheckupGuidance({ checkups, onNotice }) {
  const visible = checkups.filter((checkup) => !isStudentCheckup(checkup) && !isLiveCheckupNotice(checkup));
  if (!visible.length) return null;
  return <section className="grid gap-3">
    {visible.map((checkup) => /교직원/.test(`${checkup.title} ${checkup.target || ""}`) && /결핵검진/.test(checkup.title)
      ? <CheckupDisclosure key={checkup.id} title={checkup.title}>
          {renderCheckup(checkup, onNotice, true)}
        </CheckupDisclosure>
      : renderCheckup(checkup, onNotice))}
  </section>;
}

function isLiveCheckupNotice(checkup) {
  return /^별도검사\s*일정\s*·\s*진행\s*현황$/.test(checkup.title);
}

export function StaffTbGuidance() {
  const [checkups, setCheckups] = useState([]);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    let active = true;
    getActiveCheckups().then((items) => {
      if (active) setCheckups(items.filter(({ title, target }) =>
        /교직원/.test(`${title} ${target || ""}`) && /결핵검진/.test(title)));
    }).catch(() => setNotice({ title: "교직원 결핵검진 안내를 불러오지 못했습니다." }));
    return () => { active = false; };
  }, []);
  return <>
    <CheckupGuidance checkups={checkups} onNotice={setNotice} />
    {notice && <p role="status" className="whitespace-pre-line text-sm">{notice.title} {notice.message}</p>}
  </>;
}

function renderCheckup(checkup, setNotice, compact = false) {
  const badges = (
                    <>
                      <PortalBadge tone="audience">{checkup.target || "전체"}</PortalBadge>
                      <PortalBadge tone="period">{formatContentEndDate(checkup)}</PortalBadge>
                      <PortalBadge tone="status">{checkup.scheduleStatus || checkup.status}</PortalBadge>
                    </>
  );
  const actions = (
                    <div className="grid gap-2">
                      {isExternalUrl(checkup.linkUrl) && (
                        <PortalAction href={checkup.linkUrl} external>
                          {checkup.linkLabel || `${checkup.title || "검진·검사"} 안내 보기`}
                        </PortalAction>
                      )}
                      {checkup.displayMode === "image" && isExternalUrl(checkup.imageUrl) && (
                        <PortalAction href={checkup.imageUrl} external variant={isExternalUrl(checkup.linkUrl) ? "secondary" : "primary"}>
                          운영표 보기
                        </PortalAction>
                      )}
                      {isExternalUrl(checkup.downloadUrl) && (
                        <PortalAction href={checkup.downloadUrl} external variant={isExternalUrl(checkup.linkUrl) || isExternalUrl(checkup.imageUrl) ? "secondary" : "primary"}>
                          원본 보기
                        </PortalAction>
                      )}
                      {checkup.displayMode === "link" && checkup.linkLabel && !isExternalUrl(checkup.linkUrl) && (
                        <PortalAction disabled>
                          링크 준비 중
                        </PortalAction>
                      )}
                      {checkup.secondaryButtonLabel && checkup.secondaryAction === "notice" && (
                        <PortalAction
                          onClick={() => setNotice({ title: checkup.secondaryButtonLabel, message: checkup.copyText || checkup.updateNotice })}
                          variant={isExternalUrl(checkup.linkUrl) || isExternalUrl(checkup.imageUrl) || isExternalUrl(checkup.downloadUrl) ? "secondary" : "primary"}
                        >
                          {checkup.secondaryButtonLabel}
                        </PortalAction>
                      )}
                      {!isExternalUrl(checkup.linkUrl) &&
                        !(checkup.displayMode === "image" && isExternalUrl(checkup.imageUrl)) &&
                        !isExternalUrl(checkup.downloadUrl) &&
                        !(checkup.secondaryButtonLabel && checkup.secondaryAction === "notice") &&
                        !(checkup.displayMode === "link" && checkup.linkLabel && !isExternalUrl(checkup.linkUrl)) && (
                          <PortalAction disabled>링크 준비 중</PortalAction>
                        )}
                    </div>
  );
  const details = <>
                  {checkup.details.length > 0 && (
                    <PortalInfoBox>
                      <ul className="space-y-1.5">
                        {checkup.details.slice(0, 4).map((detail) => (
                          <li key={detail}>• {detail}</li>
                        ))}
                      </ul>
                    </PortalInfoBox>
                  )}
                  {checkup.updateNotice && (
                    <PortalNoticeBox>{checkup.updateNotice}</PortalNoticeBox>
                  )}
  </>;
  if (compact) return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">{badges}</div>
    {checkup.description && <p className="text-sm text-[#627083]">{checkup.description}</p>}
    {details}
    {actions}
  </div>;
  return <PortalTaskCard key={checkup.id} title={checkup.title || "제목 없는 검진 안내"}
    description={checkup.description} badges={badges} action={actions}>{details}</PortalTaskCard>;
}
