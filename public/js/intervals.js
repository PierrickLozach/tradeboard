// mirror of server/intervals.js for the page
export const DEFAULT_CHECK_SECONDS = 300;
export const POLLED_KINDS = ['x', 'telegram', 'rss', 'news', 'instagram'];
export const CHECK_CHOICES = [30, 60, 120, 300, 600, 900, 1800, 3600];
export const everyLabel = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`);
export const appDefault = (settings) => Number(settings?.checkEverySeconds) || DEFAULT_CHECK_SECONDS;
export function checkEvery(cfg, settings) {
  const own = Number(cfg.everySeconds);
  if (own > 0) return own;
  return POLLED_KINDS.includes(cfg.kind) ? appDefault(settings) : null;
}
// <option>s: "Default (5 min)" then the choices; the value is seconds, '' = the app default
export function everyOptions(cfg, settings, { withDefault = true, compact = false } = {}) {
  const own = Number(cfg.everySeconds) || 0;
  const list = [...new Set([...CHECK_CHOICES, ...(own ? [own] : [])])].sort((a, b) => a - b);
  const d = appDefault(settings);
  const def = compact ? everyLabel(d) : `Default (${everyLabel(d)})`;
  const shown = compact && withDefault ? list.filter((s) => s !== d || own === d) : list;
  return (withDefault ? `<option value="" ${own ? '' : 'selected'}>${def}</option>` : '') + shown.map((s) => `<option value="${s}" ${own === s ? 'selected' : ''}>${compact ? '' : 'Every '}${everyLabel(s)}</option>`).join('');
}
