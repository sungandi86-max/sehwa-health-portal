import { firebaseRuntimePolicy } from "./firebaseEnvironment.js";

export function nhisReleaseEnvironment(context = {}) {
  const { environment } = firebaseRuntimePolicy(context);
  if (environment === "qa" && context.NHIS_CHECKUP_QA_ENABLED === "true") return "qa";
  if (environment === "production" && context.VERCEL_ENV === "production" &&
      context.NHIS_CHECKUP_PRODUCTION_ENABLED === "true" &&
      context.NHIS_CHECKUP_PRODUCTION_APPROVAL === "release-v1") return "production";
  return null;
}
