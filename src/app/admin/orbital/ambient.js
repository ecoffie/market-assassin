/**
 * Orbital ambient life (Eric, part 2): subtle, status-linked motion on top of the existing bob, nav blink, plumes,
 * cargo and takeoff (none of which change here). Pure, so the per-status levels and the off switches are tested.
 *   working  visibly alive: hover sway, engine-glow pulse, a running-light sweep around the pad, a soft field pulse
 *   waiting  restrained: a slow, faint sweep and a gentle glow pulse
 *   idle     (standby) minimal: a barely-there sway only
 *   blocked  still: no ambient motion (the existing red beacon is the indicator)
 *   unknown  quiet neutral: nothing
 * Off entirely under Reduce motion or reduced Effects: every value returns to its resting level.
 */
export const AMBIENT = {
  working: { sway: 1, pulse: 0.28, sweep: 1, sweepSpeed: 1.1, field: 0.5 },
  waiting: { sway: 0.45, pulse: 0.12, sweep: 0.45, sweepSpeed: 0.45, field: 0.15 },
  idle: { sway: 0.2, pulse: 0, sweep: 0, sweepSpeed: 0, field: 0 },
  blocked: { sway: 0, pulse: 0, sweep: 0, sweepSpeed: 0, field: 0 },
  unknown: { sway: 0, pulse: 0, sweep: 0, sweepSpeed: 0, field: 0 },
};
const REST = AMBIENT.unknown;

/**
 * One frame of ambient values for a station. t = seconds, phase = the station's random offset, enabled = motion allowed
 * (not Reduce motion, not reduced Effects). Returns multipliers the scene applies to its resting values:
 *   sway     radians of roll for the hovering craft (resting 0)
 *   engK     engine-glow multiplier (resting 1)
 *   sweepAt  angle (radians) of the running-light highlight around the pad, or null when there is none
 *   sweepK   highlight strength 0..1
 *   fieldK   docking-field opacity multiplier (resting 1)
 */
export function ambientFrame(state, t, phase, enabled) {
  const a = enabled ? AMBIENT[state] || REST : REST;
  return {
    sway: a.sway ? Math.sin(t * 0.7 + phase) * 0.035 * a.sway : 0,
    engK: a.pulse ? 1 + a.pulse * Math.sin(t * 2.6 + phase) : 1,
    sweepAt: a.sweep ? (t * a.sweepSpeed + phase) % (Math.PI * 2) : null,
    sweepK: a.sweep,
    fieldK: a.field ? 1 + a.field * (0.5 + 0.5 * Math.sin(t * 1.3 + phase)) : 1,
  };
}

/** Brightness of a running light at `angle` given the sweep position: a soft, narrow highlight that chases round the pad. */
export function sweepLevel(angle, sweepAt, sweepK) {
  if (sweepAt == null || !sweepK) return 0;
  const d = Math.cos(angle - sweepAt);
  return d > 0 ? sweepK * Math.pow(d, 10) : 0;
}
