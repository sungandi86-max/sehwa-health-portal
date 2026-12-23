import { CURRENT_SCHOOL_YEAR } from "../config/school.js";

const SEOUL_TIME_ZONE = "Asia/Seoul";

const DISABLED_VALUES = new Set([
  "FALSE",
  "N",
  "NO",
  "0",
  "미사용",
  "비활성",
  "비공개",
  "숨김",
]);

const VISIBILITY_KEYS = [
  "enabled",
  "visible",
  "active",
  "public",
  "isEnabled",
  "isVisible",
  "사용여부",
  "노출",
  "사용",
  "공개",
];

function getText(value) {
  return String(value ?? "").trim();
}

function getSeoulTodayParts(now) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SEOUL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function dateKey(year, month, day) {
  const normalized = new Date(Date.UTC(year, month - 1, day));
  if (
    normalized.getUTCFullYear() !== year ||
    normalized.getUTCMonth() !== month - 1 ||
    normalized.getUTCDate() !== day
  ) {
    return null;
  }

  return year * 10000 + month * 100 + day;
}

export function getPortalItemDateText(item) {
  return (
    getText(item?.schedule) ||
    getText(item?.period) ||
    getText(item?.date) ||
    getText(item?.deadline) ||
    getText(item?.dateLabel)
  );
}

export function getPortalItemDateRange(item) {
  const text = getPortalItemDateText(item);
  if (!text) return null;

  // Legacy schedule fields belong to the configured school year. Never roll
  // an old date forward just because it is more than six months in the past.
  const yearHint = Number(item.schoolYear) || Number(item.startAt?.slice?.(0, 4)) || CURRENT_SCHOOL_YEAR;
  const dates = [];
  const pattern = /(?:(\d{4})\s*(?:년|[./-])\s*)?(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})\s*일?(?:\s*(?:\([월화수목금토일]\))?\s*[~～–-]\s*(?:(\d{4})\s*(?:년|[./-])\s*)?(?:(\d{1,2})\s*(?:월|[./-])\s*)?(\d{1,2})\s*일?)?/g;
  for (const match of text.matchAll(pattern)) {
    const year = Number(match[1]) || yearHint;
    const month = Number(match[2]);
    const start = dateKey(year, month, Number(match[3]));
    if (!start) return null;
    dates.push(start);
    if (match[6]) {
      const endMonth = Number(match[5]) || month;
      const endYear = Number(match[4]) || (endMonth < month ? year + 1 : year);
      const end = dateKey(endYear, endMonth, Number(match[6]));
      if (!end || end < start) return null;
      dates.push(end);
    }
  }
  return dates.length ? { start: Math.min(...dates), end: Math.max(...dates) } : null;
}

export function needsDateReview(item) {
  const label = getPortalItemDateText(item);
  if (/^(상시|수시|연중|상시 운영|상시 접수)$/.test(label)) return false;
  if (!label) return !item.endAt;
  return !/\d{4}\s*(?:년|[./-])/.test(label) || !getPortalItemDateRange(item);
}

export function isPortalItemEnabled(item) {
  for (const key of VISIBILITY_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(item || {}, key)) continue;

    const normalized = getText(item[key]).toUpperCase();
    if (DISABLED_VALUES.has(normalized)) return false;
  }

  return true;
}

export function isCurrentPortalItem(item, now = new Date()) {
  if (!isPortalItemEnabled(item)) return false;

  if ([item.status, item.operatingStatus].some((status) =>
    /^(접수|운영|행사|신청|제출)?(종료|마감|취소)$/.test(getText(status).replace(/\s/g, "")))) return false;
  const range = getPortalItemDateRange(item);

  const today = getSeoulTodayParts(now);
  const todayKey = dateKey(Number(today.year), Number(today.month), Number(today.day));
  const iso = String(todayKey).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  if ((item.startAt && item.startAt > iso) || (item.endAt && item.endAt < iso)) return false;
  return !range || range.end >= todayKey;
}

export function filterCurrentPortalItems(items, now = new Date()) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => item?.title && isCurrentPortalItem(item, now));
}

export function buildHomeSchedules(groups, now = new Date(), limit = 6) {
  const seen = new Set();
  const today = getSeoulTodayParts(now);
  const todayKey = dateKey(Number(today.year), Number(today.month), Number(today.day));

  return groups
    .flat()
    .map((item, index) => ({
      item,
      index,
      dateText: getPortalItemDateText(item),
      range: getPortalItemDateRange(item),
    }))
    .filter(({ item, dateText }) => item?.title && dateText && isCurrentPortalItem(item, now))
    .filter(({ item, dateText }) => {
      const key = `${getText(item.title).replace(/\s+/g, " ").toLowerCase()}|${dateText.replace(/\s+/g, " ").toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => {
      if (a.range && b.range) {
        const aRelevantDate = Math.max(a.range.start, todayKey);
        const bRelevantDate = Math.max(b.range.start, todayKey);
        return aRelevantDate - bRelevantDate || a.range.end - b.range.end || a.index - b.index;
      }
      if (a.range) return -1;
      if (b.range) return 1;
      return a.index - b.index;
    })
    .slice(0, limit)
    .map(({ item }) => item);
}
