import { useSeoulDay } from "./useSeoulDay.js";
import { useEffect, useState } from "react";
import { nhisCalendarYear, requestNhis } from "../lib/nhisCheckups.js";

export function useNhisSelf(uid, year = nhisCalendarYear(), request = requestNhis, version = 0) {
  const day = useSeoulDay();
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!uid) return;
    const controller = new AbortController();
    request({ calendarYear: year }, undefined, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ uid, year, data, version });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ uid, year, failed: true, version });
    });
    return () => controller.abort();
  }, [request, uid, year, version, day]);
  return uid && result?.uid === uid && result.year === year ? result : null;
}
