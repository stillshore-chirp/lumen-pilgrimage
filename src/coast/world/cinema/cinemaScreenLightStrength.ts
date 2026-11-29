/** Relative room illumination from the screen, independent of projector calibration. */
export const CINEMA_SCREEN_LIGHT_STRENGTH_DEFAULT = 1;
export const CINEMA_SCREEN_LIGHT_STRENGTH_MIN = 0;
export const CINEMA_SCREEN_LIGHT_STRENGTH_MAX = 5;
export const CINEMA_SCREEN_LIGHT_STRENGTH_STEP = 0.05;
export const CINEMA_SCREEN_LIGHT_STRENGTH_STORAGE_KEY = 'lumen-pilgrimage:cinema-screen-light-strength';

export function normalizeCinemaScreenLightStrength(
  value: unknown, current = CINEMA_SCREEN_LIGHT_STRENGTH_DEFAULT,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return current;
  const clamped = Math.max(CINEMA_SCREEN_LIGHT_STRENGTH_MIN, Math.min(CINEMA_SCREEN_LIGHT_STRENGTH_MAX, value));
  // Match the native range's grid without multiplying by an inexact decimal step.
  const stepsPerUnit = 1 / CINEMA_SCREEN_LIGHT_STRENGTH_STEP;
  return Math.round(clamped * stepsPerUnit) / stepsPerUnit;
}

export function readCinemaScreenLightStrength(): number {
  try {
    const stored = globalThis.localStorage.getItem(CINEMA_SCREEN_LIGHT_STRENGTH_STORAGE_KEY);
    return normalizeCinemaScreenLightStrength(JSON.parse(stored ?? 'null'));
  } catch {
    return CINEMA_SCREEN_LIGHT_STRENGTH_DEFAULT;
  }
}

export function saveCinemaScreenLightStrength(value: number): void {
  if (!Number.isFinite(value)) return;
  try {
    globalThis.localStorage.setItem(CINEMA_SCREEN_LIGHT_STRENGTH_STORAGE_KEY,
      String(normalizeCinemaScreenLightStrength(value)));
  } catch {
    // The active scene retains the preference when storage is unavailable.
  }
}
