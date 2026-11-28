/** Whether her page draws its decorations: the sky, the drifting light, the breathing orb, the sheen. */
import { useCallback, useSyncExternalStore } from 'react'

/**
 * Off by default. The sky is four large blurred layers drifting behind a stack of blurred glass, and
 * that is the page's heaviest paint on a weak GPU; the switch is kept for whoever wants it back.
 */
const KEY = 'kin.decor'

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

let on = stored()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Another tab of her page is the same choice.
  const mirror = (event: StorageEvent) => {
    if (event.key !== null && event.key !== KEY) return
    on = stored()
    listener()
  }
  window.addEventListener('storage', mirror)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', mirror)
  }
}

/** The choice, and a way to change it (the settings page's switch). */
export function useDecor(): [boolean, (next: boolean) => void] {
  const decor = useSyncExternalStore(subscribe, () => on, () => false)
  const set = useCallback((next: boolean) => {
    on = next
    try {
      localStorage.setItem(KEY, next ? 'on' : 'off')
    } catch {
      // A private window that keeps nothing still shows the choice for this visit.
    }
    for (const listener of listeners) listener()
  }, [])
  return [decor, set]
}
