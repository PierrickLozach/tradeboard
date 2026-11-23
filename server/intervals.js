// How often posts and news are checked. One default for the app (Settings), every signal can override it.
export const DEFAULT_CHECK_SECONDS = 300;
export const POLLED_KINDS = ['x', 'telegram', 'rss', 'news', 'instagram'];
export const CHECK_CHOICES = [30, 60, 120, 300, 600, 900, 1800, 3600];
export const MIN_CHECK_SECONDS = { x: 15, telegram: 15, instagram: 120 };
export const everyLabel = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`);
// the interval a signal really uses
export function checkEvery(cfg, settings = {}) {
  const own = Number(cfg.everySeconds);
  if (own > 0) return own;
  if (POLLED_KINDS.includes(cfg.kind)) return Math.max(MIN_CHECK_SECONDS[cfg.kind] || 30, Number(settings.checkEverySeconds) || DEFAULT_CHECK_SECONDS);
  return null;
}
