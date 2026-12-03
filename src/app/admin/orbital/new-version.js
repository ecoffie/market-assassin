/**
 * Orbital is a long-lived board: it polls data every 30 s but never reloads its own code, so a tab opened before a
 * release keeps the old scene. The state route reports the build serving it; once that differs from the build this
 * tab started with, the board offers "New version of Orbital · Reload". It never reloads on its own (Eric may be
 * mid-drawer). An unknown build (null) never triggers it.
 */
export function versionCheck(loaded, current) {
  const cur = typeof current === 'string' && current ? current : null;
  const base = loaded || cur;
  return { loaded: base, stale: !!(base && cur && cur !== base) };
}
export const NEW_VERSION_TEXT = 'New version of Orbital · Reload';
