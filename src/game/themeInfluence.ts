import type { ActiveTheme } from '../domain/dailyRun'

export type ThemePickupKind = 'echo' | 'thread_shield'

/** Deterministic opening support plan. Wholesome adds two shields without changing lane or hazard rules. */
export function initialPickupKind(activeTheme: ActiveTheme, pickupId: number): ThemePickupKind {
  return pickupId === 7 || (activeTheme === 'bless_wholesome' && (pickupId === 3 || pickupId === 13))
    ? 'thread_shield'
    : 'echo'
}

/** Deterministic recycle cadence keeps the Wholesome benefit visible in longer runs. */
export function recycledPickupKind(activeTheme: ActiveTheme, pickupId: number): ThemePickupKind {
  const shieldCycle = activeTheme === 'bless_wholesome' ? 7 : 17
  const shieldSlot = activeTheme === 'bless_wholesome' ? 3 : 7
  return pickupId % shieldCycle === shieldSlot ? 'thread_shield' : 'echo'
}
