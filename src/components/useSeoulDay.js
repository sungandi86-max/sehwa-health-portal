import { useEffect, useState } from "react";

const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" });
const today = () => formatter.format(new Date());

export function useSeoulDay() {
  const [day, setDay] = useState(today);
  useEffect(() => {
    const refresh = () => setDay(today());
    const midnight = Date.parse(day + "T00:00:00+09:00") + 86400000;
    const timer = setTimeout(refresh, Math.max(0, midnight - Date.now()) + 100);
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [day]);
  return day;
}
