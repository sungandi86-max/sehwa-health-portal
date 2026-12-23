export const NHIS_TRANSITION_YEAR = 2026;
export const hasNhisEarlySurvey = (year) => Number(year) > NHIS_TRANSITION_YEAR;
export const canDirectlyRegisterNhisDeferral = (year, seoulToday) =>
  Number(year) === NHIS_TRANSITION_YEAR && seoulToday.startsWith(`${NHIS_TRANSITION_YEAR}-`);
