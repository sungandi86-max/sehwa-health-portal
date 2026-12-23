import { useSeoulDay } from "./useSeoulDay.js";
import { useEffect, useState } from "react";
import { fetchPortalUploads } from "../lib/portalContent.js";

// Direct links use the same server-filtered list as the submission center.
export function useSubmissionCard(type, defaults) {
  const day = useSeoulDay();
  const [state, setState] = useState({ message: "접수 기간을 확인하고 있습니다." });
  useEffect(() => {
    const controller = new AbortController();
    fetchPortalUploads(controller.signal, { forceRefresh: true }).then(({ uploads }) => {
      const card = uploads.find((entry) => entry.canonicalType === type);
      if (controller.signal.aborted) return;
      setState(card ? { item: { ...defaults, status: card.status || "접수 중", deadlineLabel: card.deadline || "상시" } }
        : { message: "현재 접수 기간이 아닙니다." });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ message: "접수 기간을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." });
    });
    return () => controller.abort();
  }, [type, defaults, day]);
  return state;
}
